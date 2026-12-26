import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import { erc20Abi, formatUnits, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { payments, profiles } from "@/db/schema";
import { BaseConfirmationPending } from "@/lib/base-confirmation";
import { explorerTxUrl } from "@/lib/cctp";
import { encodeErc20Approve, encodeErc20Transfer, getBaseMainnetClient, getOrCreateCdpSmartAccount, isCdpConfigured, sendCdpSponsoredCalls, sponsorSmartAccountGasFromRelayer } from "@/lib/cdp";
import { checkRwaGeoCompliance } from "@/lib/geo-compliance";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded } from "@/lib/http";
import { fetchLifiBaseExecutableSwap, LifiQuoteError } from "@/lib/lifi";
import { verifyTwoFactorStepUp } from "@/lib/mfa";
import { networkModeFromRequest, parseNetworkMode } from "@/lib/network-mode";
import { notifySafe } from "@/lib/notifications";
import { syncBaseUsdcWatermarkSilent } from "@/lib/incoming-deposit";
import { parseUsdc } from "@/lib/chain";
import { fetchOdosBaseSwap } from "@/lib/odos";
import { authorizeAndReserveSpend, releaseReservedSpend, spendFailureResponse } from "@/lib/outbound-spend";
import { limitRequest } from "@/lib/rate-limit";
import { publicErrorMessage } from "@/lib/safe-error";
import { log } from "@/lib/log";
import { computeLiveGasPreflight, reportGasEstimateDrift, isPaymasterSponsorshipLive } from "@/lib/gas-preflight";
import { envelopeUnitPriceUsd, PriceUnavailableError } from "@/lib/spend-pricing";
import { stepUpRp } from "@/lib/step-up";
import { assertSwapVenueAllowed } from "@/lib/swap-allowlist";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { invalidateBaseBalanceCache } from "@/lib/base-balances";
import { requireUser } from "@/lib/session";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { BASE_USDC_ADDRESS, computeSwapLossPct, minAcceptableBuyUnits, splitSwapPlatformFee, SWAP_HARD_BLOCK_LOSS_PCT, toZeroXTokenAddress } from "@/lib/swap";
import { resolveLiveSwapReferencePrices, swapAssetMeta } from "@/lib/swap-asset-server";
import type { ApiErrorCode } from "@/lib/api/contract";
import { claimSwapQuoteJti, isSwapQuoteJtiUsed, pruneExpiredSwapQuoteJtis, verifySwapQuoteToken } from "@/lib/swap-quote-token";
import { swapErrorCleanup, swapGateDecision } from "@/lib/swap-gate";
import { mockMode } from "@/lib/api/mocks";
import {
  creditMockBalance,
  creditMockEth,
  creditMockTokenizedStock,
  debitMockBalance,
  debitMockEth,
  debitMockTokenizedStock,
  findMockPayment,
  mockTxHash,
  recordMockSwap,
} from "@/mocks/ledger";

export const maxDuration = 60;

const ZEROX_ALLOWANCE_HOLDER = "0x0000000000001ff3684f28c67538d4d072c22734" as Address;

// Per-call gas overrides: uniform across the batch so cdp.ts never strips them, and sized so
// an aggregator call (LI.FI CL pools can need ~700k+ alone) never reverts with Error("IG").
const ERC20_CALL_GAS_LIMIT = 100_000n;
const MIN_SWAP_CALL_GAS_LIMIT = 1_100_000n;
const MAX_SWAP_CALL_GAS_LIMIT = 2_500_000n;

function resolveSwapCallGasLimit(quotedGas?: bigint): bigint {
  if (quotedGas && quotedGas > MIN_SWAP_CALL_GAS_LIMIT) {
    return quotedGas > MAX_SWAP_CALL_GAS_LIMIT ? MAX_SWAP_CALL_GAS_LIMIT : quotedGas;
  }
  return MIN_SWAP_CALL_GAS_LIMIT;
}

type LiveGasRoute = "PAYMASTER_TOKEN_DEDUCT" | "USER_NATIVE_ETH";
type SponsoredCall = { to: Address; data?: Hex; value?: bigint; overrideGasLimit?: bigint };

/**
 * A hard safety refusal thrown before any on-chain call is built: the venue's live answer is
 * untradeable, so the response must surface the exact 422 code rather than a generic failure.
 */
class SwapSafetyError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: ApiErrorCode,
  ) {
    super(message);
    this.name = "SwapSafetyError";
  }
}

class ZeroXQuoteError extends Error {
  constructor(
    message: string,
    readonly upstreamStatus: number,
    readonly detail: string | null = null,
  ) {
    super(message);
    this.name = "ZeroXQuoteError";
  }
}

function quoteFailureResponse(error: ZeroXQuoteError | LifiQuoteError): Response {
  const isNoRoute =
    error instanceof LifiQuoteError
      ? error.code === "NO_ROUTE"
      : error.upstreamStatus >= 400 && error.upstreamStatus < 500;
  const detail = publicErrorMessage(error.detail, "");
  if (isNoRoute) {
    return apiError(
      422,
      "NO_ROUTE",
      detail ? `No swap route available for this trade (${detail}).` : "No swap route available for this trade. Try a different amount or pair.",
    );
  }
  return apiError(502, "UPSTREAM", publicErrorMessage(error, "The swap quote failed upstream."));
}

function isQuoteRouteError(error: unknown): error is ZeroXQuoteError | LifiQuoteError {
  return error instanceof ZeroXQuoteError || error instanceof LifiQuoteError;
}

function swapExecutionFailureResponse(error: unknown): Response {
  if (error instanceof SwapSafetyError) {
    return apiError(error.status, error.code, error.message);
  }
  const message = publicErrorMessage(error, "The swap transaction failed to execute.");
  log.error("swap/execute cdp failed", { error: message.slice(0, 300) });
  const lowered = message.toLowerCase();
  if (
    lowered.includes("insufficient funds") ||
    lowered.includes("insufficient balance") ||
    lowered.includes("sender balance and deposit") ||
    lowered.includes("aa21") ||
    lowered.includes("prefund")
  ) {
    return apiError(
      422,
      "INSUFFICIENT_BALANCE",
      "Not enough ETH on Base for network gas (~$0.02). Add a small amount of ETH or enable Paymaster sponsorship.",
    );
  }
  const revertReason = /\(revert:\s*([^)]+)\)/i.exec(message)?.[1]?.trim() ?? null;
  if (revertReason && revertReason.toLowerCase() === "ig") {
    return apiError(
      422,
      "CONFLICT",
      "Swap ran out of execution gas on-chain (IG). Tap Confirm Swap to retry with a fresh quote.",
    );
  }
  if (lowered.includes("slippage") || lowered.includes("insufficientamountout")) {
    return apiError(
      422,
      "CONFLICT",
      "Swap reverted on-chain (price moved beyond slippage). Tap Confirm Swap to retry with a fresh quote.",
    );
  }
  if (revertReason) {
    return apiError(
      422,
      "CONFLICT",
      `Swap reverted on-chain (${revertReason}). Tap Confirm Swap to retry with a fresh quote.`,
    );
  }
  if (lowered.includes("did not complete: status failed") || lowered.includes("reverted")) {
    return apiError(
      422,
      "CONFLICT",
      "Swap could not be completed on-chain. Tap Confirm Swap to retry with a fresh quote.",
    );
  }
  return apiError(502, "UPSTREAM", message);
}

function swapPendingConfirmationResponse(err: BaseConfirmationPending, message?: string): Response {
  log.warn("swap/execute confirmation pending", { userOpHash: err.userOpHash });
  return Response.json(
    {
      ok: true,
      pending: true,
      status: "pending",
      userOpHash: err.userOpHash,
      message:
        message ??
        "Your swap was submitted on Base and is still confirming on-chain. Check Activity before retrying.",
    },
    { status: 202 },
  );
}

type ExecutableSwapVenue = {
  to: Address;
  data: Hex;
  value: bigint;
  buyAmount: string;
  allowanceSpender: Address;
  provider: "lifi" | "0x" | "odos";
  routeDisplay?: string;
  tool?: string;
  gas?: bigint;
};

function bigintFromVenueValue(value: unknown): bigint {
  try {
    if (typeof value === "bigint") return value;
    if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
    if (typeof value === "string" && value.length > 0) return BigInt(value);
  } catch {
    return 0n;
  }
  return 0n;
}


async function fetchZeroXExecutableSwap(params: {
  smartAccountAddress: Address;
  sellAddress: Address;
  buyAddress: Address;
  sellUnits: bigint;
  slippageBps: number;
}): Promise<ExecutableSwapVenue> {
  const zeroXUrl = new URL("https://api.0x.org/swap/allowance-holder/quote");
  zeroXUrl.searchParams.set("chainId", "8453");
  zeroXUrl.searchParams.set("sellToken", toZeroXTokenAddress(params.sellAddress));
  zeroXUrl.searchParams.set("buyToken", toZeroXTokenAddress(params.buyAddress));
  zeroXUrl.searchParams.set("sellAmount", params.sellUnits.toString());
  zeroXUrl.searchParams.set("taker", params.smartAccountAddress);
  zeroXUrl.searchParams.set("slippageBps", String(params.slippageBps));
  const zeroXRes = await fetch(zeroXUrl, {
    headers: { "0x-api-key": process.env.ZEROX_API_KEY ?? "", "0x-version": "v2" },
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  });
  if (!zeroXRes.ok) {
    const errBody = (await zeroXRes.json().catch(() => null)) as { message?: string; reason?: string; name?: string } | null;
    const detail = errBody?.message ?? errBody?.reason ?? errBody?.name ?? null;
    log.warn("swap/execute 0x quote failed", { status: zeroXRes.status, detail });
    throw new ZeroXQuoteError(
      zeroXRes.status >= 400 && zeroXRes.status < 500
        ? "No swap route available for this trade."
        : "The swap venue could not quote this trade. Try again.",
      zeroXRes.status,
      detail,
    );
  }
  const zeroX = (await zeroXRes.json()) as {
    buyAmount?: string;
    transaction?: { to?: string; data?: string; value?: string; gas?: string | number; gasLimit?: string | number };
    issues?: { allowance?: { spender?: string | null } | null };
  };
  const txTo = zeroX.transaction?.to as Address | undefined;
  const txData = zeroX.transaction?.data as Hex | undefined;
  if (!txTo || !txData) {
    throw new ZeroXQuoteError("The swap venue returned an incomplete executable quote.", 0);
  }
  const quotedGas = bigintFromVenueValue(zeroX.transaction?.gas ?? zeroX.transaction?.gasLimit);
  return {
    to: txTo,
    data: txData,
    value: bigintFromVenueValue(zeroX.transaction?.value),
    buyAmount: zeroX.buyAmount ?? "0",
    allowanceSpender: (zeroX.issues?.allowance?.spender ?? ZEROX_ALLOWANCE_HOLDER) as Address,
    provider: "0x",
    ...(quotedGas > 0n ? { gas: quotedGas } : {}),
  };
}

async function fetchBestExecutableSwap(params: {
  smartAccountAddress: Address;
  sellAddress: Address;
  buyAddress: Address;
  sellSymbol: string;
  buySymbol: string;
  sellUnits: bigint;
  slippageBps: number;
  denyExchanges?: string[];
}): Promise<ExecutableSwapVenue> {
  const attempts: Array<Promise<ExecutableSwapVenue>> = [
    fetchLifiBaseExecutableSwap({
      sellToken: params.sellAddress,
      buyToken: params.buyAddress,
      sellSymbol: params.sellSymbol,
      buySymbol: params.buySymbol,
      sellUnits: params.sellUnits,
      fromAddress: params.smartAccountAddress,
      slippageBps: params.slippageBps,
      denyExchanges: params.denyExchanges,
    }),
  ];
  if (process.env.ZEROX_API_KEY) attempts.push(fetchZeroXExecutableSwap(params));
  const settled = await Promise.allSettled(attempts);
  const venues = settled
    .filter((r): r is PromiseFulfilledResult<ExecutableSwapVenue> => r.status === "fulfilled")
    .map((r) => r.value);
  if (venues.length > 0) {
    venues.sort((a, b) => {
      const av = bigintFromVenueValue(a.buyAmount);
      const bv = bigintFromVenueValue(b.buyAmount);
      if (av !== bv) return bv > av ? 1 : -1;
      return a.provider === "lifi" ? -1 : 1;
    });
    return venues[0];
  }

  const failures = settled
    .filter((r): r is PromiseRejectedResult => r.status === "rejected")
    .map((r) => r.reason);
  const odos = await fetchOdosBaseSwap({
    sellToken: params.sellAddress,
    buyToken: params.buyAddress,
    sellUnits: params.sellUnits,
    taker: params.smartAccountAddress,
    slippageBps: params.slippageBps,
  });
  if (odos) {
    log.warn("swap/execute using Odos fallback", {
      reason: failures[0] instanceof Error ? failures[0].message.slice(0, 160) : String(failures[0]).slice(0, 160),
    });
    return {
      to: odos.to,
      data: odos.data,
      value: odos.value,
      buyAmount: odos.buyAmount,
      allowanceSpender: odos.routerAddress,
      provider: "odos",
      routeDisplay: `${params.sellSymbol} → ${params.buySymbol} via Odos`,
      ...(odos.gas ? { gas: odos.gas } : {}),
    };
  }

  // Prefer surfacing a no-route quote failure (422) over a generic upstream one (502).
  const noRouteFailure = failures.find(
    (error) =>
      (error instanceof LifiQuoteError && error.code === "NO_ROUTE") ||
      (error instanceof ZeroXQuoteError && error.upstreamStatus >= 400 && error.upstreamStatus < 500),
  );
  if (noRouteFailure) throw noRouteFailure;
  throw failures[0] ?? new LifiQuoteError("Jumper / LI.FI routing is temporarily unavailable.", 502, "UPSTREAM");
}

function swapFeeCallUnits(feeCall: SponsoredCall): bigint {
  try {
    const data = typeof feeCall.data === "string" ? feeCall.data : "";
    if (!data.startsWith("0xa9059cbb") || data.length < 10 + 64 + 64) return 0n;
    return BigInt(`0x${data.slice(10 + 64, 10 + 64 + 64)}`);
  } catch {
    return 0n;
  }
}

async function executeSingleHopSwap(params: {
  userId: string;
  smartAccountAddress: Address;
  sellAddress: Address;
  buyAddress: Address;
  sellSymbol: string;
  buySymbol: string;
  sellUnits: bigint;
  slippageBps: number;
  /** The user-signed quote's buy output in base units; gates the live venue answer when set. */
  quotedBuyUnits?: bigint;
  /** The slippage tolerance the user signed, for the quoted-output floor. */
  originalSlippageBps?: number;
  gasRoute: LiveGasRoute;
  feeTransferCall: SponsoredCall | null;
  /** Optional Fazer 0.05% platform fee transfer when separate from `feeTransferCall`. */
  platformFeeCall?: SponsoredCall | null;
  /** Exact gas-reimbursement units for relayer top-up accounting (excludes platform fee). */
  reimbursementUnits?: bigint;
  /** Invoked immediately after `sendUserOperation` returns a `userOpHash`, before waiting for confirmation. */
  onUserOpHash?: (userOpHash: Hex) => Promise<void> | void;
}): Promise<{ txHash: Hex; buyAmount: string; provider: string; routeDisplay?: string }> {
  const client = getBaseMainnetClient();
  let lastVenueTool: string | undefined;

  const prepareAndExecute = async (slippageBps: number, denyExchanges?: string[]) => {
    let venue: ExecutableSwapVenue;
    try {
      venue = await fetchBestExecutableSwap({ ...params, slippageBps, denyExchanges });
    } catch (quoteError) {
      // A deny-listed retry can itself run out of routes; fall back to the open venue set.
      if (denyExchanges && isQuoteRouteError(quoteError)) {
        venue = await fetchBestExecutableSwap({ ...params, slippageBps });
      } else {
        throw quoteError;
      }
    }
    lastVenueTool = venue.tool;
    // Venue gate before any call is built: the call target and allowance spender must be on the
    // exact router allowlist, and venue.value is only allowed when selling native ETH.
    assertSwapVenueAllowed(venue, params.sellAddress, params.sellUnits);

    // Signed-output floor: a live venue answer below the minimum the user's signed quote
    // promised (slippage-adjusted) never executes - the Odos fallback can no longer degrade a
    // fill silently below what the user reviewed.
    const liveBuyUnits = bigintFromVenueValue(venue.buyAmount);
    if (params.quotedBuyUnits !== undefined && params.quotedBuyUnits > 0n) {
      const minExpected = minAcceptableBuyUnits(params.quotedBuyUnits, params.originalSlippageBps ?? params.slippageBps);
      if (liveBuyUnits < minExpected) {
        throw new SwapSafetyError(
          "Live swap output dropped below your minimum received amount. Refresh and try again.",
          422,
          "SLIPPAGE_EXCEEDED",
        );
      }
    }
    // Catastrophic-loss guard: reference-priced loss at or above the hard block, or a venue
    // returning no output at all, refuses before a single call is built.
    if (liveBuyUnits <= 0n) {
      throw new SwapSafetyError("No executable output amount for this swap.", 422, "PRICE_IMPACT_TOO_HIGH");
    }
    const refPrices = await resolveLiveSwapReferencePrices([params.sellSymbol, params.buySymbol]);
    const sellDecimals = swapAssetMeta(params.sellSymbol)?.decimals ?? 18;
    const buyDecimals = swapAssetMeta(params.buySymbol)?.decimals ?? 18;
    const loss = computeSwapLossPct({
      sellAmount: Number(formatUnits(params.sellUnits, sellDecimals)),
      buyAmount: Number(formatUnits(liveBuyUnits, buyDecimals)),
      sellRefPrice: refPrices.get(params.sellSymbol.trim().toUpperCase()) ?? null,
      buyRefPrice: refPrices.get(params.buySymbol.trim().toUpperCase()) ?? null,
    });
    if (loss.lossPct !== null && loss.lossPct >= SWAP_HARD_BLOCK_LOSS_PCT) {
      throw new SwapSafetyError(
        loss.blockedReason ?? "Swap blocked because price impact exceeds 20%.",
        422,
        "PRICE_IMPACT_TOO_HIGH",
      );
    }
    const sellingNative = params.sellAddress.toLowerCase() === zeroAddress;
    const currentAllowance = sellingNative
      ? params.sellUnits
      : await client
          .readContract({
            address: params.sellAddress,
            abi: erc20Abi,
            functionName: "allowance",
            args: [params.smartAccountAddress, venue.allowanceSpender],
          })
          .catch(() => 0n);
    // Every call carries an overrideGasLimit so the batch stays uniform and CDP honors each
    // limit - a partially-overridden batch falls back to bundler estimation and under-gasses
    // the aggregator call.
    const calls: SponsoredCall[] = [];
    // Simulate the aggregator call from the smart account whenever the allowance already covers
    // the sell (a pending approve in the same batch would make eth_call revert spuriously).
    if (sellingNative || currentAllowance >= params.sellUnits) {
      await client
        .call({ account: params.smartAccountAddress, to: venue.to, data: venue.data, value: venue.value })
        .then(() => undefined)
        .catch(() => {
          throw new ZeroXQuoteError("The swap venue call failed simulation. No swap was executed.", 0);
        });
    }
    if (!sellingNative && currentAllowance < params.sellUnits) {
      calls.push({
        to: params.sellAddress,
        data: encodeErc20Approve(venue.allowanceSpender, params.sellUnits),
        overrideGasLimit: ERC20_CALL_GAS_LIMIT,
      });
    }
    calls.push({
      to: venue.to,
      data: venue.data,
      value: venue.value,
      overrideGasLimit: resolveSwapCallGasLimit(venue.gas),
    });
    if (params.feeTransferCall) calls.push({ ...params.feeTransferCall, overrideGasLimit: ERC20_CALL_GAS_LIMIT });
    if (params.platformFeeCall) calls.push({ ...params.platformFeeCall, overrideGasLimit: ERC20_CALL_GAS_LIMIT });
    const gasReimbursementUnits =
      params.reimbursementUnits !== undefined
        ? params.reimbursementUnits
        : params.feeTransferCall
          ? swapFeeCallUnits(params.feeTransferCall)
          : 0n;
    const executed = await sendCdpSponsoredCalls({
      userId: params.userId,
      calls,
      gasRoute: params.gasRoute,
      reimbursementUnits: gasReimbursementUnits,
      trackAssetConfirmation: true,
      onUserOpHash: params.onUserOpHash,
    });
    return { txHash: executed.txHash, buyAmount: venue.buyAmount, provider: venue.provider, routeDisplay: venue.routeDisplay };
  };

  try {
    return await prepareAndExecute(params.slippageBps);
  } catch (firstError) {
    if (firstError instanceof BaseConfirmationPending) throw firstError;
    const message = firstError instanceof Error ? firstError.message.toLowerCase() : String(firstError).toLowerCase();
    if (!message.includes("did not complete: status failed") && !message.includes("base operation failed")) {
      throw firstError;
    }
    const retrySlippageBps = Math.min(300, params.slippageBps + 100);
    log.warn("swap/execute first user operation reverted; retrying once with a fresh quote", {
      slippageBps: retrySlippageBps,
      deniedExchange: lastVenueTool ?? null,
    });
    // Top up gas before the retry quote is minted so it does not age during the transfer.
    if (params.gasRoute === "PAYMASTER_TOKEN_DEDUCT" && !(await isPaymasterSponsorshipLive().catch(() => false))) {
      const retryReimbursementUnits =
        params.reimbursementUnits !== undefined
          ? params.reimbursementUnits
          : params.feeTransferCall
            ? swapFeeCallUnits(params.feeTransferCall)
            : 0n;
      await sponsorSmartAccountGasFromRelayer({
        userId: params.userId,
        smartAccountAddress: params.smartAccountAddress,
        reimbursementUnits: retryReimbursementUnits,
      });
    }
    return prepareAndExecute(retrySlippageBps, lastVenueTool ? [lastVenueTool] : undefined);
  }
}


const bodySchema = z.object({
  quoteToken: z.string().min(1),
  idempotencyKey: z.string().min(1).optional(),
  stepUpToken: z.string().min(1).optional(),
  passkeyAssertion: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
  onAnotherSite: z.boolean().optional(),
  gasRoute: z.enum(["PAYMASTER_TOKEN_DEDUCT", "USER_NATIVE_ETH"]).optional(),
});

/** Mock mode has no Postgres, so its single-use replay set stays in-process. */
const mockUsedQuoteJtis = new Set<string>();

export async function POST(request: Request) {
  return guarded("swap/execute", async () => {
    await connection();
    const geoBlock = checkRwaGeoCompliance(request);
    if (geoBlock) return geoBlock;
    const user = await requireUser();
    if (user instanceof Response) return user;
    if (!mockMode()) {
      const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
      if (lockBlock) return lockBlock;
    }
    const limited = await limitRequest(`swap-execute:${user.id}`, 20);
    if (limited) return limited;
    const raw = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);
    const quote = verifySwapQuoteToken(parsed.data.quoteToken);
    if (!quote) {
      // Unsigned or tampered quote tokens never execute: before server-side HMAC signing the
      // payload was plain base64 JSON anyone could forge or rewrite (pair, amount, slippage).
      return apiError(409, "CONFLICT", "This swap quote is invalid. Refresh and try again.");
    }
    if (quote.exp < Date.now()) {
      return apiError(409, "CONFLICT", "This swap quote expired. Refresh and try again.");
    }
    // The quote is bound to the account it was minted for: a token lifted from another user's
    // session (or minted pre-binding) can never move this user's funds.
    if (quote.userId !== user.id) {
      return apiError(409, "CONFLICT", "This swap quote is invalid. Refresh and try again.");
    }
    // Single-use: a quote that already executed - or is executing right now - is rejected no
    // matter which idempotency key the replay carries. Mock mode has no Postgres, so it keeps a
    // tiny in-process Set; live mode goes through `used_swap_quote_jtis`.
    const jtiAlreadyUsed = mockMode()
      ? mockUsedQuoteJtis.has(quote.jti)
      : await isSwapQuoteJtiUsed(db(), quote.jti);
    if (jtiAlreadyUsed) {
      return apiError(409, "CONFLICT", "This swap quote was already used. Refresh and try again.");
    }
    const id = `swap_${parsed.data.idempotencyKey ?? randomUUID()}`;
    const mode = networkModeFromRequest(request);
    if (mode !== "mainnet") {
      // Every swap below settles real funds on Base mainnet regardless of headers. Booking it
      // against the (separate, usually empty) testnet daily-limit envelope bypassed the mainnet
      // daily limit entirely, so the mode is rejected rather than relabeled.
      return apiError(400, "BAD_REQUEST", "Swaps are only available on mainnet.");
    }

    if (mockMode()) {
      const existing = findMockPayment(id);
      if (existing?.route === "swap" && existing.txHash) {
        return Response.json({
          payment: existing,
          txHash: existing.txHash,
          explorerUrl: explorerTxUrl("base", existing.txHash, parseNetworkMode(mode)),
          sellToken: existing.token,
          buyToken: existing.buyToken,
          sellAmount: existing.amount,
          buyAmount: existing.buyAmount,
        });
      }
      const sellIsUsdc = quote.sellToken === "USDC";
      const sellIsEth = quote.sellToken === "ETH";
      const buyIsUsdc = quote.buyToken === "USDC";
      const buyIsEth = quote.buyToken === "ETH";
      const debited = sellIsUsdc
        ? debitMockBalance(quote.sellAmount).ok
        : sellIsEth
          ? debitMockEth(quote.sellAmount)
          : debitMockTokenizedStock(quote.sellToken, quote.sellAmount);
      if (!debited) return apiError(422, "INSUFFICIENT_BALANCE", `You don't have enough ${quote.sellToken} to swap`);
      const credited = buyIsUsdc
        ? (creditMockBalance(quote.buyAmount), true)
        : buyIsEth
          ? creditMockEth(quote.buyAmount)
          : creditMockTokenizedStock(quote.buyToken, quote.buyAmount);
      if (!credited) return apiError(400, "BAD_REQUEST", "Unsupported swap asset");
      const txHash = mockTxHash();
      const payment = recordMockSwap({
        id,
        sellToken: quote.sellToken,
        buyToken: quote.buyToken,
        sellAmount: quote.sellAmount,
        buyAmount: quote.buyAmount,
        txHash,
      });
      mockUsedQuoteJtis.add(quote.jti);
      return Response.json({
        payment,
        txHash,
        explorerUrl: explorerTxUrl("base", txHash, parseNetworkMode(mode)),
        sellToken: quote.sellToken,
        buyToken: quote.buyToken,
        sellAmount: quote.sellAmount,
        buyAmount: quote.buyAmount,
      });
    }

    const mfa = await verifyTwoFactorStepUp(request, {
      userId: user.id,
      actionScope: "swap",
      bodyStepUpToken: parsed.data.stepUpToken,
    });
    if (!mfa.ok) return mfa.response;

    if (!isCdpConfigured()) {
      return apiError(503, "SERVICE_UNAVAILABLE", "Live swaps are not configured on this deployment yet.");
    }

    // Fresh approval on every execution, whether or not the user enabled 2FA: a passkey bound to
    // this exact action, or the Payment PIN/password (a consumed step-up token counts through
    // verifiedMfaMethod). Missing or invalid approval answers 403 APPROVAL_REQUIRED and nothing is
    // quoted, simulated or sent.
    // The approval binds what the user reviewed: the sell amount in the sell asset's own units.
    // The spend envelope below is only the USDC-denominated daily-limit accounting - mixing the two
    // is what made every non-USDC sell answer "passkey approval didn't match" after a correct sign.
    const sellMetaForAction = swapAssetMeta(quote.sellToken);
    const actionSellUnits = sellMetaForAction ? parseUnits(quote.sellAmount, sellMetaForAction.decimals) : null;
    let spendEnvelopeUnits: bigint;
    if (quote.sellToken === "USDC") {
      spendEnvelopeUnits = parseUnits(quote.sellAmount, 6);
    } else {
      let unitPriceUsd: number;
      try {
        unitPriceUsd = await envelopeUnitPriceUsd(quote.sellToken);
      } catch (err) {
        if (err instanceof PriceUnavailableError) {
          return apiError(503, "SERVICE_UNAVAILABLE", "Price unavailable, try again");
        }
        throw err;
      }
      spendEnvelopeUnits = parseUnits((Number(quote.sellAmount) * unitPriceUsd).toFixed(6), 6);
      if (spendEnvelopeUnits <= 0n) spendEnvelopeUnits = 1n;
    }
    const spend = await authorizeAndReserveSpend(db(), {
      userId: user.id,
      networkMode: parseNetworkMode(mode),
      scope: "internal",
      kind: "swap",
      chain: "base",
      recipient: `swap:${quote.sellToken}->${quote.buyToken}`,
      amountUnits: spendEnvelopeUnits,
      ...(actionSellUnits !== null ? { actionAmountUnits: actionSellUnits } : {}),
      actionToken: quote.sellToken,
      idempotencyKey: parsed.data.idempotencyKey ?? randomUUID(),
      approval: {
        passkeyAssertion: parsed.data.passkeyAssertion,
        password: parsed.data.password,
        verifiedMfaMethod: mfa.method,
      },
      requireApproval: true,
      alwaysPasskey: Boolean(parsed.data.onAnotherSite),
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });
    if (!spend.ok) return spendFailureResponse(spend);

    // The approval passed: atomically claim the quote's single-use jti before any on-chain
    // work. A failed claim means a concurrent execution of the same token already owns it.
    if (!(await claimSwapQuoteJti(db(), quote.jti, new Date(quote.exp)))) {
      if (spend.reserved) {
        await releaseReservedSpend(db(), user.id, spendEnvelopeUnits, spend.dayUtc, parseNetworkMode(mode)).catch(() => {});
      }
      return apiError(409, "CONFLICT", "This swap quote was already used. Refresh and try again.");
    }
    void pruneExpiredSwapQuoteJtis(db()).catch(() => {});

    // Execution gate: the first writer of this idempotency key owns the execution. A retried
    // request with the same key (a timed-out confirm the user repeats with a fresh passkey
    // approval) used to swap a second time because the receipt row was only written after the
    // money moved; now the row goes in before any on-chain work and the unique index decides.
    const uuidKey =
      parsed.data.idempotencyKey && /^[0-9a-fA-F-]{36}$/.test(parsed.data.idempotencyKey)
        ? parsed.data.idempotencyKey
        : null;
    let gateRowId: string | null = null;
    if (uuidKey) {
      const gateFingerprint = `swap:${quote.sellToken}:${quote.buyToken}:${quote.sellAmount}`;
      const sellMetaGate = swapAssetMeta(quote.sellToken);
      // A sell token without a contract address (a stock not yet deployed) can never execute
      // on-chain, and the empty string would violate the payments token-address format check.
      if (!sellMetaGate?.address) {
        if (spend.reserved) {
          await releaseReservedSpend(db(), user.id, spendEnvelopeUnits, spend.dayUtc, parseNetworkMode(mode)).catch(() => {});
        }
        return apiError(400, "BAD_REQUEST", `${quote.sellToken} cannot be swapped yet`);
      }
      // A genuine unique conflict means this key already ran; anything else (a constraint
      // violation, a dropped connection) is a bug or an infrastructure fault - log the real
      // Postgres error and answer 500 instead of misreporting it as an idempotency conflict.
      const inserted = await db()
        .insert(payments)
        .values({
          senderUserId: user.id,
          networkMode: "mainnet",
          idempotencyKey: uuidKey,
          requestFingerprint: `${gateFingerprint}:gate`,
          recipientPlatform: "x",
          recipientAccountId: user.id,
          recipientHandle: "self",
          recipientUserId: user.id,
          route: "direct",
          status: "pending",
          tokenAddress: sellMetaGate.address.toLowerCase(),
          tokenSymbol: quote.sellToken,
          tokenDecimals: sellMetaGate.decimals,
          buyToken: quote.buyToken,
          amountUnits: actionSellUnits ?? 0n,
        })
        .onConflictDoNothing()
        .returning({ id: payments.id })
        .catch((err: unknown) => {
          console.error("swap execution gate insert failed", err);
          return null;
        });
      if (inserted === null) {
        if (spend.reserved) {
          await releaseReservedSpend(db(), user.id, spendEnvelopeUnits, spend.dayUtc, parseNetworkMode(mode)).catch(() => {});
        }
        return apiError(500, "INTERNAL", "Swap could not be started. Please try again.");
      }
      if (inserted.length === 0) {
        const [existing] = await db()
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.senderUserId, user.id),
              eq(payments.networkMode, "mainnet"),
              eq(payments.idempotencyKey, uuidKey),
            ),
          )
          .limit(1)
          .catch(() => []);
        const decision = swapGateDecision(existing, `${gateFingerprint}:gate`);
        if (decision.kind === "conflict_different_params") {
          return apiError(409, "CONFLICT", "Idempotency key already used with different swap parameters");
        }
        if (decision.kind === "idempotent_success") {
          return Response.json({
            txHash: decision.txHash,
            explorerUrl: `https://basescan.org/tx/${decision.txHash}`,
            sellToken: quote.sellToken,
            buyToken: quote.buyToken,
            sellAmount: quote.sellAmount,
            buyAmount: decision.buyAmount ?? quote.buyAmount,
          });
        }
        if (decision.kind === "in_progress") {
          return apiError(409, "CONFLICT", "This swap is already executing");
        }
        return apiError(409, "CONFLICT", "This swap did not go through. Start a new one.");
      }
      gateRowId = inserted[0]?.id ?? null;
    }

    // True once any leg of the swap actually executed on-chain: a failed response after that
    // point must neither release the daily-limit envelope (the money really left) nor free the
    // idempotency gate (a retry would sell again).
    let fundsMoved = false;
    const releaseSpend = async (res: Response): Promise<Response> => {
      if (!res.ok) {
        const cleanup = swapErrorCleanup(fundsMoved);
        if (gateRowId) {
          if (cleanup.gateAction === "mark_failed") {
            await db().update(payments).set({ status: "failed" }).where(eq(payments.id, gateRowId)).catch(() => {});
          } else {
            await db().delete(payments).where(eq(payments.id, gateRowId)).catch(() => {});
          }
        }
        if (cleanup.releaseEnvelope && spend.reserved) {
          await releaseReservedSpend(db(), user.id, spendEnvelopeUnits, spend.dayUtc, parseNetworkMode(mode)).catch(() => {});
        }
      }
      return res;
    };

    const sell = swapAssetMeta(quote.sellToken);
    const buy = swapAssetMeta(quote.buyToken);
    if (!sell?.address || !buy?.address) {
      return releaseSpend(apiError(400, "BAD_REQUEST", "This asset has no live Base contract to swap yet."));
    }
    const sellUnits = parseUnits(quote.sellAmount, sell.decimals);

    const { smartAccountAddress } = await getOrCreateCdpSmartAccount(user.id);

    const sellingNativeEth = sell.address.toLowerCase() === zeroAddress;
    let onChainSellBalance: bigint;
    try {
      if (sellingNativeEth) {
        onChainSellBalance = await getBaseMainnetClient().getBalance({ address: smartAccountAddress });
      } else {
        onChainSellBalance = await getBaseMainnetClient().readContract({
          address: sell.address as Address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [smartAccountAddress],
        });
      }
    } catch (error) {
      log.error("swap/execute sell-token balance read failed", {
        error: error instanceof Error ? error.message.slice(0, 200) : String(error),
      });
      return releaseSpend(apiError(502, "UPSTREAM", "Could not verify your balance on-chain. No swap was executed; refresh and try again."));
    }
    if (sellUnits > onChainSellBalance) {
      return releaseSpend(apiError(422, "INSUFFICIENT_BALANCE", `Insufficient ${quote.sellToken} balance for this swap.`));
    }

    // Deterministic pre-flight re-validation comes before any quote or approval work: the
    // review screen already rendered this answer, and the server computes it again against live
    // balances before spending gas.
    const preflight = await computeLiveGasPreflight({
      actionType: "swap",
      spentTokenSymbol: quote.sellToken,
      amount: quote.sellAmount,
      walletAddress: smartAccountAddress,
    });
    if (preflight.route === "INSUFFICIENT_GAS") {
      return releaseSpend(apiError(422, "INSUFFICIENT_BALANCE", preflight.message ?? "Not enough ETH on Base for network gas."));
    }

    let feeUnits =
      preflight.route === "PAYMASTER_TOKEN_DEDUCT" && preflight.gasFeeTokenUnits && BigInt(preflight.gasFeeTokenUnits) > 0n
        ? BigInt(preflight.gasFeeTokenUnits)
        : 0n;
    if (preflight.route === "PAYMASTER_TOKEN_DEDUCT" && preflight.gasFeeTokenSymbol === quote.sellToken) {
      const headroom = onChainSellBalance > sellUnits ? onChainSellBalance - sellUnits : 0n;
      feeUnits = feeUnits > headroom ? headroom : feeUnits;
    }

    // Step 1 - pre-quote gas sponsorship. When the managed paymaster is unavailable the relayer
    // top-up is a separate transaction whose confirmation takes seconds, so it must complete
    // before the 0x quote is minted; otherwise the quote is already aged before execution starts.
    // The top-up only happens against the exact reimbursement leg this batch carries.
    if (preflight.route === "PAYMASTER_TOKEN_DEDUCT" && !(await isPaymasterSponsorshipLive().catch(() => false))) {
      await sponsorSmartAccountGasFromRelayer({ userId: user.id, smartAccountAddress, reimbursementUnits: feeUnits });
    }
    const feeTokenAddress = (preflight.gasFeeTokenSymbol === "USDC" ? BASE_USDC_ADDRESS : sell.address) as Address;
    const buildFeeTransferCall = (tokenAddress: Address, units: bigint): SponsoredCall | null =>
      preflight.route === "PAYMASTER_TOKEN_DEDUCT" &&
      preflight.treasuryAddress &&
      units > 0n &&
      tokenAddress.toLowerCase() !== zeroAddress
        ? { to: tokenAddress, data: encodeErc20Transfer(preflight.treasuryAddress, units) }
        : null;

    // Collect Fazer's 0.05% (5 bps) swap platform fee atomically in the same UserOp batch.
    // Deducted from gross `sellUnits` before routing so MAX (100% balance) swaps never revert.
    const treasuryAddress = preflight.treasuryAddress;
    const { netSellUnits: swapSellUnits, platformFeeUnits } = treasuryAddress
      ? splitSwapPlatformFee(sellUnits)
      : { netSellUnits: sellUnits, platformFeeUnits: 0n };
    const sellIsNativeEth = sell.address.toLowerCase() === zeroAddress;
    const gasFeeSameAsSellErc20 =
      !sellIsNativeEth &&
      preflight.route === "PAYMASTER_TOKEN_DEDUCT" &&
      feeUnits > 0n &&
      feeTokenAddress.toLowerCase() === (sell.address as Address).toLowerCase();
    const buildTreasuryTransfer = (includeGas: boolean): SponsoredCall | null => {
      if (!treasuryAddress) return null;
      const gasPart = includeGas ? feeUnits : 0n;
      if (gasFeeSameAsSellErc20) {
        const total = gasPart + platformFeeUnits;
        return total > 0n ? { to: sell.address as Address, data: encodeErc20Transfer(treasuryAddress, total) } : null;
      }
      return buildFeeTransferCall(feeTokenAddress, gasPart);
    };
    const separatePlatformFeeCall: SponsoredCall | null =
      treasuryAddress && platformFeeUnits > 0n && !gasFeeSameAsSellErc20
        ? sellIsNativeEth
          ? { to: treasuryAddress, value: platformFeeUnits }
          : { to: sell.address as Address, data: encodeErc20Transfer(treasuryAddress, platformFeeUnits) }
        : null;

    // Every non-returning branch assigns this before the receipt insert below; the initial
    // value only satisfies TS definite-assignment across the nested try/catch legs.
    let executedTxHash: Hex = "0x0";
    let settledBuyAmount = quote.buyAmount;
    let settledProvider: string | undefined;
    let settledRouteDisplay: string | undefined;
    const isStockToStock = quote.sellToken !== "USDC" && quote.buyToken !== "USDC";

    // Jumper / LI.FI often routes stock-to-stock atomically in one userOp, so attempt the
    // direct single-hop first and only fall back to the 2-leg sell -> USDC -> buy path when
    // every venue reports the pair unroutable (a quote error, before any on-chain spend).
    let directStockToStockSettled = false;
    if (isStockToStock) {
      try {
        const direct = await executeSingleHopSwap({
          userId: user.id,
          smartAccountAddress,
          sellAddress: sell.address as Address,
          buyAddress: buy.address as Address,
          sellSymbol: quote.sellToken,
          buySymbol: quote.buyToken,
          sellUnits: swapSellUnits,
          slippageBps: quote.slippageBps,
          quotedBuyUnits: parseUnits(quote.buyAmount, buy.decimals),
          originalSlippageBps: quote.slippageBps,
          gasRoute: preflight.route,
          feeTransferCall: buildTreasuryTransfer(true),
          platformFeeCall: separatePlatformFeeCall,
          reimbursementUnits: feeUnits,
          onUserOpHash: async (userOpHash) => {
            if (!gateRowId) return;
            await db().update(payments).set({ txHash: userOpHash }).where(eq(payments.id, gateRowId));
          },
        });
        executedTxHash = direct.txHash;
        fundsMoved = true;
        settledBuyAmount = formatUnits(BigInt(direct.buyAmount || "0"), buy.decimals);
        settledProvider = direct.provider;
        settledRouteDisplay = direct.routeDisplay;
        directStockToStockSettled = true;
      } catch (directError) {
        if (directError instanceof BaseConfirmationPending) return swapPendingConfirmationResponse(directError);
        if (!isQuoteRouteError(directError)) return releaseSpend(swapExecutionFailureResponse(directError));
        log.warn("swap/execute direct stock-to-stock route unavailable; falling back to two legs", {
          reason: directError.message.slice(0, 160),
        });
      }
    }

    if (isStockToStock && !directStockToStockSettled) {
      const readUsdcBalance = async (): Promise<bigint> =>
        getBaseMainnetClient().readContract({
          address: BASE_USDC_ADDRESS as Address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [smartAccountAddress],
        });

      let usdcBefore: bigint;
      try {
        usdcBefore = await readUsdcBalance();
      } catch (error) {
        log.error("swap/execute usdc pre-balance read failed", {
          error: error instanceof Error ? error.message.slice(0, 200) : String(error),
        });
        return releaseSpend(apiError(502, "UPSTREAM", "Could not measure your USDC balance on-chain. No swap was executed; refresh and try again."));
      }
      let leg1: { txHash: Hex; buyAmount: string; provider: string; routeDisplay?: string };
      try {
        leg1 = await executeSingleHopSwap({
          userId: user.id,
          smartAccountAddress,
          sellAddress: sell.address as Address,
          buyAddress: BASE_USDC_ADDRESS as Address,
          sellSymbol: quote.sellToken,
          buySymbol: "USDC",
          sellUnits: swapSellUnits,
          slippageBps: quote.slippageBps,
          gasRoute: preflight.route,
          feeTransferCall: buildTreasuryTransfer(preflight.gasFeeTokenSymbol !== "USDC"),
          onUserOpHash: async (userOpHash) => {
            if (!gateRowId) return;
            await db().update(payments).set({ txHash: userOpHash }).where(eq(payments.id, gateRowId));
          },
          platformFeeCall: separatePlatformFeeCall,
          reimbursementUnits: preflight.gasFeeTokenSymbol === "USDC" ? 0n : feeUnits,
        });
      } catch (error) {
        if (error instanceof BaseConfirmationPending) return swapPendingConfirmationResponse(error);
        if (isQuoteRouteError(error)) return releaseSpend(quoteFailureResponse(error));
        return releaseSpend(swapExecutionFailureResponse(error));
      }
      fundsMoved = true;

      let usdcAfter: bigint;
      try {
        usdcAfter = await readUsdcBalance();
      } catch (error) {
        log.error("swap/execute usdc post-balance read failed", {
          error: error instanceof Error ? error.message.slice(0, 200) : String(error),
        });
        return releaseSpend(apiError(
          422,
          "CONFLICT",
          `Step 1 completed: your ${quote.sellToken} was converted to USDC and is safely in your wallet. The exact USDC amount could not be measured, so the second leg to ${quote.buyToken} was not attempted.`,
        ));
      }
      let leg2UsdcUnits = usdcAfter > usdcBefore ? usdcAfter - usdcBefore : BigInt(leg1.buyAmount || "0");
      if (leg2UsdcUnits <= 0n) {
        return releaseSpend(apiError(
          422,
          "CONFLICT",
          "Step 1 completed, but no measurable USDC delta was detected on-chain. Your funds remain in your wallet; refresh and try again.",
        ));
      }

      let leg2FeeTransferCall: SponsoredCall | null = null;
      if (feeUnits > 0n) {
        if (preflight.gasFeeTokenSymbol === "USDC") {
          if (leg2UsdcUnits > feeUnits) {
            if (usdcAfter < leg2UsdcUnits + feeUnits) {
              leg2UsdcUnits -= feeUnits;
            }
            leg2FeeTransferCall = buildFeeTransferCall(BASE_USDC_ADDRESS as Address, feeUnits);
          }
        }
      }

      if (preflight.route === "PAYMASTER_TOKEN_DEDUCT" && !(await isPaymasterSponsorshipLive().catch(() => false))) {
        await sponsorSmartAccountGasFromRelayer({
          userId: user.id,
          smartAccountAddress,
          reimbursementUnits: leg2FeeTransferCall ? feeUnits : 0n,
        });
      }

      try {
        const leg2 = await executeSingleHopSwap({
          userId: user.id,
          smartAccountAddress,
          sellAddress: BASE_USDC_ADDRESS as Address,
          buyAddress: buy.address as Address,
          sellSymbol: "USDC",
          buySymbol: quote.buyToken,
          sellUnits: leg2UsdcUnits,
          slippageBps: quote.slippageBps,
          quotedBuyUnits: parseUnits(quote.buyAmount, buy.decimals),
          originalSlippageBps: quote.slippageBps,
          gasRoute: preflight.route,
          feeTransferCall: leg2FeeTransferCall,
          onUserOpHash: async (userOpHash) => {
            if (!gateRowId) return;
            await db().update(payments).set({ txHash: userOpHash }).where(eq(payments.id, gateRowId));
          },
        });
        executedTxHash = leg2.txHash;
        fundsMoved = true;
        settledBuyAmount = formatUnits(BigInt(leg2.buyAmount || "0"), buy.decimals);
        settledProvider = leg2.provider;
        settledRouteDisplay = leg2.routeDisplay;
      } catch (error) {
        if (error instanceof BaseConfirmationPending) {
          return swapPendingConfirmationResponse(
            error,
            `Step 1 completed and step 2 to ${quote.buyToken} was submitted on Base and is still confirming on-chain. Check Activity before retrying.`,
          );
        }
        const message = error instanceof Error ? error.message : "The second swap leg failed.";
        log.error("swap/execute second leg failed", { error: message.slice(0, 300) });
        return releaseSpend(apiError(
          422,
          "CONFLICT",
          `Step 1 completed: your ${quote.sellToken} was converted to ${formatUnits(leg2UsdcUnits, 6)} USDC and is safely in your wallet. The second leg to ${quote.buyToken} could not complete - you can swap your USDC to ${quote.buyToken} directly.`,
        ));
      }
    } else if (!isStockToStock) {
      try {
        const executed = await executeSingleHopSwap({
          userId: user.id,
          smartAccountAddress,
          sellAddress: sell.address as Address,
          buyAddress: buy.address as Address,
          sellSymbol: quote.sellToken,
          buySymbol: quote.buyToken,
          sellUnits: swapSellUnits,
          slippageBps: quote.slippageBps,
          quotedBuyUnits: parseUnits(quote.buyAmount, buy.decimals),
          originalSlippageBps: quote.slippageBps,
          gasRoute: preflight.route,
          feeTransferCall: buildTreasuryTransfer(true),
          platformFeeCall: separatePlatformFeeCall,
          reimbursementUnits: feeUnits,
          onUserOpHash: async (userOpHash) => {
            if (!gateRowId) return;
            await db().update(payments).set({ txHash: userOpHash }).where(eq(payments.id, gateRowId));
          },
        });
        executedTxHash = executed.txHash;
        fundsMoved = true;
        settledBuyAmount = formatUnits(BigInt(executed.buyAmount || "0"), buy.decimals);
        settledProvider = executed.provider;
        settledRouteDisplay = executed.routeDisplay;
      } catch (error) {
        if (error instanceof BaseConfirmationPending) return swapPendingConfirmationResponse(error);
        if (isQuoteRouteError(error)) return releaseSpend(quoteFailureResponse(error));
        return releaseSpend(swapExecutionFailureResponse(error));
      }
    }

    // The swap just settled: drop this wallet's cached balanceOf reads so the very next
    // back-to-back swap sees the fresh on-chain balance instead of a 15s-stale snapshot.
    if (fundsMoved) invalidateBaseBalanceCache(smartAccountAddress);

    const database = db();
    if (database) {
      const [account] = await database
        .select({ username: profiles.username })
        .from(profiles)
        .where(eq(profiles.userId, user.id))
        .limit(1)
        .catch(() => [] as Array<{ username: string | null }>);
      if (gateRowId) {
        await database
          .update(payments)
          .set({
            status: "completed",
            recipientHandle: account?.username ?? "self",
            tokenAddress: sell.address.toLowerCase(),
            buyAmount: settledBuyAmount,
            amountUnits: sellUnits,
            txHash: executedTxHash,
          })
          .where(eq(payments.id, gateRowId))
          .catch((err: unknown) => {
            // The money already moved on-chain; the receipt row is best-effort bookkeeping.
            console.error("swap gate receipt update failed", err);
          });
      } else {
        await database
          .insert(payments)
          .values({
            senderUserId: user.id,
            networkMode: parseNetworkMode(mode),
            idempotencyKey: randomUUID(),
            requestFingerprint: `swap:${quote.sellToken}:${quote.buyToken}:${quote.sellAmount}:${randomBytes(8).toString("hex")}`,
            recipientPlatform: "x",
            recipientAccountId: user.id,
            recipientHandle: account?.username ?? "self",
            recipientUserId: user.id,
            route: "direct",
            status: "completed",
            tokenAddress: sell.address.toLowerCase(),
            tokenSymbol: quote.sellToken,
            tokenDecimals: sell.decimals,
            buyToken: quote.buyToken,
            buyAmount: settledBuyAmount,
            amountUnits: sellUnits,
            txHash: executedTxHash,
          })
          .catch((err: unknown) => {
            // The money already moved on-chain; the receipt row is best-effort bookkeeping.
            console.error("swap receipt insert failed", err);
          });
      }
      if (fundsMoved && (quote.buyToken === "USDC" || quote.sellToken === "USDC")) {
        let expectedDeltaUnits = 0n;
        if (quote.buyToken === "USDC") {
          try {
            expectedDeltaUnits = parseUsdc(settledBuyAmount);
          } catch {
            expectedDeltaUnits = 0n;
          }
        } else {
          expectedDeltaUnits = -sellUnits;
        }
        await syncBaseUsdcWatermarkSilent(database, {
          userId: user.id,
          walletAddress: smartAccountAddress,
          expectedDeltaUnits,
        });
      }
      emitWalletBalanceEvent(user.id);
      await notifySafe(database, {
        userId: user.id,
        networkMode: parseNetworkMode(mode),
        type: "payment",
        title: "Swap Completed",
        body: `${quote.sellAmount} ${quote.sellToken} -> ${settledBuyAmount} ${quote.buyToken} on Base`,
        dedupeKey: `swap:${executedTxHash}`,
        metadata: {
          category: "payment",
          actionUrl: "/activity",
          actionLabel: "View Activity",
          chain: "Base",
          status: "Completed",
          fromSymbol: quote.sellToken,
          toSymbol: quote.buyToken,
        },
      });
    }

    // Post-execution drift check: the reimbursement was sized from the preflight estimate, and a
    // systematic gap between it and what the chain actually charged is exactly the mis-pricing
    // the treasury can bleed through - so divergence past the alert threshold pages.
    const driftEstimate = Number(preflight.estimatedGasEth);
    if (executedTxHash !== "0x0" && Number.isFinite(driftEstimate) && driftEstimate > 0) {
      reportGasEstimateDrift({ actionType: "swap", estimatedGasEth: driftEstimate, txHash: executedTxHash });
    }

    return Response.json({
      txHash: executedTxHash,
      explorerUrl: `https://basescan.org/tx/${executedTxHash}`,
      sellToken: quote.sellToken,
      buyToken: quote.buyToken,
      sellAmount: quote.sellAmount,
      buyAmount: settledBuyAmount,
      provider: settledProvider,
      routeDisplay: settledRouteDisplay,
    });
  });
}
