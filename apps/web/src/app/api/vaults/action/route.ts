import { acquireVaultGate } from "@/lib/vault-gate";
import { pendingSubmission, pendingFingerprint } from "@/lib/submission";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, erc20Abi, keccak256, parseUnits, type Address, type Hex } from "viem";
import { BaseConfirmationPending } from "@/lib/base-confirmation";
import { encodeErc20Approve, encodeErc20Transfer, getBaseMainnetClient, getOrCreateCdpSmartAccount, isCdpConfigured, sendCdpSponsoredCalls, sponsorSmartAccountGasFromRelayer } from "@/lib/cdp";
import { log } from "@/lib/log";
import { decimalString } from "@/lib/decimal-string";
import { computeLiveGasPreflight, isPaymasterSponsorshipLive, reportGasEstimateDrift } from "@/lib/gas-preflight";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { BASE_USDC_ADDRESS } from "@/lib/swap";
import { db } from "@/db/client";
import { payments } from "@/db/schema";
import { verifyTwoFactorStepUp } from "@/lib/mfa";
import { canonicalTokenizedMarket, isListedBaseUsdcVault } from "@/lib/morpho-base";
import { authorizeAndReserveSpend, releaseReservedSpend, spendFailureResponse } from "@/lib/outbound-spend";
import { getActiveOutboundCooldown } from "@/lib/approval-password";
import { publicErrorMessage } from "@/lib/safe-error";
import { stepUpRp } from "@/lib/step-up";
import { authEnv } from "@/lib/auth";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { mockMode } from "@/lib/api/mocks";
import { notifySafe } from "@/lib/notifications";
import { syncBaseUsdcWatermarkSilent } from "@/lib/incoming-deposit";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { catalogSeedShape, liveTransferPausedEntry } from "@/lib/tokenized-stock-catalog-server";
import { invalidateVaultStateCache } from "@/lib/vault-state-cache";
import {
  bufferedVaultCallGasLimit,
  capSameTokenGasFeeUnits,
  ERC20_TRANSFER_OVERRIDE_GAS_LIMIT,
  resolveWithdrawalExecution,
} from "@/lib/vault-withdraw";
import {
  getMockVaultState,
  mockVaultBorrow,
  mockVaultClaimAllRewards,
  mockVaultClaimReward,
  mockVaultDeposit,
  mockVaultRepay,
  mockVaultWithdraw,
  resetMockVaultState,
} from "@/mocks/vaults";

export const maxDuration = 60;

const marketSchema = z.object({
  id: z.string().min(1),
  symbol: z.string().min(1),
  name: z.string().min(1),
  icon: z.string(),
  network: z.literal("Base"),
  priceUsd: z.number().positive().nullable(),
  lltv: z.number().positive().max(1),
  borrowApy: z.number().min(0),
  utilization: z.number().min(0),
  liquidityUsd: z.number().min(0),
  live: z.boolean(),
});

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("deposit"),
    vaultId: z.string().min(1),
    vaultName: z.string().min(1),
    apy: z.number().min(0),
    amount: z.number().positive(),
    gasRoute: z.enum(["PAYMASTER_TOKEN_DEDUCT", "USER_NATIVE_ETH"]).optional(),
    idempotencyKey: z.uuid().optional(),
    passkeyAssertion: z.string().min(1).optional(),
    password: z.string().min(1).optional(),
    onAnotherSite: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("withdraw"),
    vaultId: z.string().min(1),
    amount: z.number().positive().optional(),
    isFull: z.boolean().optional(),
    gasRoute: z.enum(["PAYMASTER_TOKEN_DEDUCT", "USER_NATIVE_ETH"]).optional(),
    idempotencyKey: z.uuid().optional(),
    passkeyAssertion: z.string().min(1).optional(),
    password: z.string().min(1).optional(),
    onAnotherSite: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("borrow"),
    market: marketSchema,
    collateralShares: z.number().positive(),
    borrowUsdc: z.number().positive(),
    gasRoute: z.enum(["PAYMASTER_TOKEN_DEDUCT", "USER_NATIVE_ETH"]).optional(),
    idempotencyKey: z.uuid().optional(),
    passkeyAssertion: z.string().min(1).optional(),
    password: z.string().min(1).optional(),
    onAnotherSite: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("repay"),
    positionId: z.string().min(1),
    repayUsdc: z.number().nonnegative().optional(),
    isFull: z.boolean().optional(),
    gasRoute: z.enum(["PAYMASTER_TOKEN_DEDUCT", "USER_NATIVE_ETH"]).optional(),
    idempotencyKey: z.uuid().optional(),
    passkeyAssertion: z.string().min(1).optional(),
    password: z.string().min(1).optional(),
    onAnotherSite: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("claimReward"),
    rewardId: z.string().min(1),
  }),
  z.object({
    action: z.literal("claimAllRewards"),
  }),
  z.object({
    action: z.literal("reset"),
  }),
]);

export async function POST(request: Request) {
  return guarded("vaults/action", async () => {
    await connection();
    const raw = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    if (!mockMode()) {
      const mode = networkModeFromRequest(request);
      if (mode !== "mainnet") {
        return apiError(400, "BAD_REQUEST", "Vaults are only available on mainnet.");
      }
      const user = await requireUser();
      if (user instanceof Response) return user;
      const limited = await limitRequest(`vault-action:${user.id}`, 20);
      if (limited) return limited;
      const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
      if (lockBlock) return lockBlock;
      // Vault deposits/withdrawals move real funds on-chain: fresh Passkey/PIN step-up is
      // mandatory for every action regardless of amount, exactly like sends and swaps.
      const stepUp = await verifyTwoFactorStepUp(request, { userId: user.id, actionScope: "vault", database: db() });
      if (!stepUp.ok) return stepUp.response;
      return liveVaultAction(user.id, parsed.data, stepUp.method);
    }

    const demoRef = `vault-${randomUUID()}`;
    let result: { ok: true } | { ok: false; error: string } = { ok: true };
    const data = parsed.data;
    switch (data.action) {
      case "deposit":
        result = mockVaultDeposit({ vaultId: data.vaultId, vaultName: data.vaultName, apy: data.apy, amount: data.amount });
        break;
      case "withdraw":
        result = mockVaultWithdraw({ vaultId: data.vaultId, amount: data.amount, isFull: data.isFull });
        break;
      case "borrow":
        result = mockVaultBorrow({ market: data.market, collateralShares: data.collateralShares, borrowUsdc: data.borrowUsdc });
        break;
      case "repay":
        result = mockVaultRepay({ positionId: data.positionId, repayUsdc: data.repayUsdc, isFull: data.isFull });
        break;
      case "claimReward":
        result = mockVaultClaimReward(data.rewardId);
        break;
      case "claimAllRewards":
        result = mockVaultClaimAllRewards();
        break;
      case "reset":
        resetMockVaultState();
        break;
    }
    if (!result.ok) {
      return apiError(400, "BAD_REQUEST", result.error);
    }
    return Response.json({ ok: true, demoRef, state: getMockVaultState() });
  });
}

const erc4626WriteAbi = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "redeem",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "maxDeposit",
    stateMutability: "view",
    inputs: [{ name: "receiver", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "maxWithdraw",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "asset",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

/**
 * float amounts like `1e-7` stringify exponentially and crash `parseUnits` - this expands
 * them to plain decimal digits floored at the token's precision, so execution amounts can
 * never round up past the user's balance.
 */

const MORPHO_BLUE_ADDRESS = "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb" as Address;

const morphoMarketParamsComponents = [
  { name: "loanToken", type: "address" },
  { name: "collateralToken", type: "address" },
  { name: "oracle", type: "address" },
  { name: "irm", type: "address" },
  { name: "lltv", type: "uint256" },
] as const;

const morphoBlueAbi = [
  {
    type: "function",
    name: "supplyCollateral",
    stateMutability: "nonpayable",
    inputs: [
      { name: "marketParams", type: "tuple", components: morphoMarketParamsComponents },
      { name: "assets", type: "uint256" },
      { name: "onBehalf", type: "address" },
      { name: "data", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "borrow",
    stateMutability: "nonpayable",
    inputs: [
      { name: "marketParams", type: "tuple", components: morphoMarketParamsComponents },
      { name: "assets", type: "uint256" },
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "onBehalf", type: "address" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "repay",
    stateMutability: "nonpayable",
    inputs: [
      { name: "marketParams", type: "tuple", components: morphoMarketParamsComponents },
      { name: "assets", type: "uint256" },
      { name: "shares", type: "uint256" },
      { name: "onBehalf", type: "address" },
      { name: "data", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdrawCollateral",
    stateMutability: "nonpayable",
    inputs: [
      { name: "marketParams", type: "tuple", components: morphoMarketParamsComponents },
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "onBehalf", type: "address" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "position",
    stateMutability: "view",
    inputs: [
      { name: "id", type: "bytes32" },
      { name: "user", type: "address" },
    ],
    outputs: [
      { name: "supplyShares", type: "uint256" },
      { name: "borrowShares", type: "uint256" },
      { name: "collateral", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "idToMarketParams",
    stateMutability: "view",
    inputs: [{ name: "id", type: "bytes32" }],
    outputs: [
      { name: "loanToken", type: "address" },
      { name: "collateralToken", type: "address" },
      { name: "oracle", type: "address" },
      { name: "irm", type: "address" },
      { name: "lltv", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "market",
    stateMutability: "view",
    inputs: [{ name: "id", type: "bytes32" }],
    outputs: [
      { name: "totalSupplyAssets", type: "uint128" },
      { name: "totalSupplyShares", type: "uint128" },
      { name: "totalBorrowAssets", type: "uint128" },
      { name: "totalBorrowShares", type: "uint128" },
      { name: "lastUpdate", type: "uint128" },
      { name: "fee", type: "uint128" },
    ],
  },
] as const;

interface MorphoMarketParams {
  loanToken: Address;
  collateralToken: Address;
  oracle: Address;
  irm: Address;
  lltv: bigint;
}

const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address;
const MARKET_ID_PATTERN = /^0x[0-9a-fA-F]{64}$/;

type VerifiedMorphoMarket =
  | { ok: true; params: MorphoMarketParams; liquidityUnits: bigint }
  | { ok: false; reason: "unavailable" | "mismatch" };

/**
 * Reads the exact market params Morpho Blue itself recorded for `marketId` (`idToMarketParams`)
 * plus the market's live totals in one multicall, and proves they are the market the user approved:
 * the params hash back to `marketId`, the loan token is Base USDC, and the collateral is the seed's
 * own contract. The Morpho API is never consulted for execution: market selection by free liquidity
 * let anyone who created a market with a hostile oracle capture the next borrower's collateral, so
 * execution params come only from the chain, for a server-side curated market ID.
 */
async function readVerifiedMorphoMarket(marketId: Hex, expectedCollateral: Address): Promise<VerifiedMorphoMarket> {
  const client = getBaseMainnetClient();
  let paramsResult: readonly [Address, Address, Address, Address, bigint];
  let marketResult: readonly [bigint, bigint, bigint, bigint, bigint, bigint];
  try {
    const [paramsRead, marketStateRead] = await client.multicall({
      multicallAddress: MULTICALL3_ADDRESS,
      contracts: [
        { address: MORPHO_BLUE_ADDRESS, abi: morphoBlueAbi, functionName: "idToMarketParams", args: [marketId] },
        { address: MORPHO_BLUE_ADDRESS, abi: morphoBlueAbi, functionName: "market", args: [marketId] },
      ],
      allowFailure: false,
    });
    paramsResult = paramsRead as unknown as readonly [Address, Address, Address, Address, bigint];
    marketResult = marketStateRead as unknown as readonly [bigint, bigint, bigint, bigint, bigint, bigint];
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  const params: MorphoMarketParams = {
    loanToken: paramsResult[0],
    collateralToken: paramsResult[1],
    oracle: paramsResult[2],
    irm: paramsResult[3],
    lltv: paramsResult[4],
  };
  if (
    params.loanToken.toLowerCase() !== BASE_USDC_ADDRESS.toLowerCase() ||
    params.collateralToken.toLowerCase() !== expectedCollateral.toLowerCase() ||
    morphoMarketId(params).toLowerCase() !== marketId.toLowerCase()
  ) {
    return { ok: false, reason: "mismatch" };
  }

  const totalSupplyAssets = marketResult[0];
  const totalBorrowAssets = marketResult[2];
  const liquidityUnits = totalSupplyAssets > totalBorrowAssets ? totalSupplyAssets - totalBorrowAssets : 0n;
  return { ok: true, params, liquidityUnits };
}

function morphoMarketId(params: MorphoMarketParams): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "tuple", components: morphoMarketParamsComponents }],
      [params],
    ),
  );
}

type SponsoredGasRoute = "PAYMASTER_TOKEN_DEDUCT" | "USER_NATIVE_ETH";
type LiveGasPreflight = Awaited<ReturnType<typeof computeLiveGasPreflight>>;
type VaultCall = { to: Address; data?: Hex; value?: bigint; overrideGasLimit?: bigint };

async function preTopUpGasIfNeeded(params: {
  userId: string;
  smartAccountAddress: Address;
  route: SponsoredGasRoute;
  preflight: LiveGasPreflight;
}): Promise<void> {
  if (params.route !== "PAYMASTER_TOKEN_DEDUCT") return;
  if (await isPaymasterSponsorshipLive().catch(() => false)) return;
  // The top-up is only ever signed against the batch's own treasury reimbursement leg.
  const reimbursementUnits = params.preflight.gasFeeTokenUnits ? BigInt(params.preflight.gasFeeTokenUnits) : 0n;
  await sponsorSmartAccountGasFromRelayer({
    userId: params.userId,
    smartAccountAddress: params.smartAccountAddress,
    reimbursementUnits,
  });
}

function gasFeeTransferCalls(preflight: LiveGasPreflight, fallbackToken: Address, maxSameTokenUnits?: bigint): VaultCall[] {
  if (
    preflight.route !== "PAYMASTER_TOKEN_DEDUCT" ||
    !preflight.treasuryAddress ||
    !preflight.gasFeeTokenUnits ||
    BigInt(preflight.gasFeeTokenUnits) <= 0n
  ) return [];
  const token = preflight.gasFeeTokenSymbol === "USDC" ? (BASE_USDC_ADDRESS as Address) : fallbackToken;
  let units = BigInt(preflight.gasFeeTokenUnits);
  if (maxSameTokenUnits !== undefined && token.toLowerCase() === fallbackToken.toLowerCase() && units > maxSameTokenUnits) {
    units = maxSameTokenUnits;
  }
  if (units <= 0n) return [];
  return [{ to: token, data: encodeErc20Transfer(preflight.treasuryAddress, units) }];
}

/**
 * Pre-flight simulation for single-call ERC-4626 operations. MetaMorpho deposits and
 * withdrawals iterate the vault's supply/withdraw queue across many underlying Morpho Blue
 * markets, so any fixed per-call gas cap either strands the transaction out-of-gas (the old
 * hard-coded 350k limit reverted real deposits that measure 525k-3M on Base Mainnet) or
 * violates the bundler's all-or-none override rule when mixed with uncapped calls in the
 * same batch. The estimate is returned so the caller can pin a buffered overrideGasLimit on
 * the call: the bundler's own estimate has repeatedly landed a few thousand gas short on
 * MetaMorpho ops between estimation and inclusion.
 */
async function simulateErc4626Call(params: {
  vaultAddress: Address;
  functionName: "deposit" | "withdraw" | "redeem";
  args: readonly [bigint, Address] | readonly [bigint, Address, Address];
  account: Address;
}): Promise<bigint> {
  const client = getBaseMainnetClient();
  return client.estimateContractGas({
    address: params.vaultAddress,
    abi: erc4626WriteAbi,
    functionName: params.functionName,
    args: params.args,
    account: params.account,
  } as never);
}

/** Extracts the most specific human-readable reason from a viem/RPC error chain. */
function describeOnChainRevert(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const base = err as { shortMessage?: string; details?: string; message?: string; cause?: unknown };
  const raw = base.shortMessage ?? base.details ?? base.message ?? "";
  const text = String(raw);
  const lower = text.toLowerCase();
  if (lower.includes("insufficient") && (lower.includes("balance") || lower.includes("allowance"))) {
    return "the smart account balance or allowance cannot cover this amount";
  }
  if (lower.includes("exceed") && lower.includes("balance")) return "the amount exceeds the available on-chain balance";
  if (lower.includes("exceed") && lower.includes("allowance")) return "the vault's USDC allowance cannot cover this amount yet";
  if (lower.includes("deposit cap") || lower.includes("supply cap") || lower.includes("cap reached")) {
    return "the vault's deposit cap is currently reached";
  }
  if (lower.includes("zero shares") || lower.includes("zero assets")) return "the amount is too small for this vault";
  if (lower.includes("paused")) return "the vault is currently paused";
  const custom = /reverted with (?:custom error|reason string)[:\s]+([^\n.]+)/i.exec(text);
  if (custom) return `the vault contract rejected it (${custom[1].slice(0, 120)})`;
  const reverted = /execution reverted[:\s]*([^\n]*)/i.exec(text);
  if (reverted?.[1]?.trim()) return `the vault contract reverted (${reverted[1].trim().slice(0, 120)})`;
  if (lower.includes("execution reverted")) return "the vault contract rejected this exact transaction";
  return null;
}

const vaultAssetCache = new Map<string, { at: number; asset: Address | null }>();

/** Verifies a target really is an ERC-4626 vault over Base Mainnet USDC before sending value. */
async function assertUsdcVault(vaultAddress: Address): Promise<Response | null> {
  const key = vaultAddress.toLowerCase();
  const cached = vaultAssetCache.get(key);
  let asset: Address | null;
  if (cached && Date.now() - cached.at < 300_000) {
    asset = cached.asset;
  } else {
    try {
      asset = await getBaseMainnetClient().readContract({
        address: vaultAddress,
        abi: erc4626WriteAbi,
        functionName: "asset",
        args: [],
      });
    } catch {
      asset = null;
    }
    vaultAssetCache.set(key, { at: Date.now(), asset });
  }
  if (!asset) {
    return apiError(422, "NO_ROUTE", "This vault contract is not reachable on Base Mainnet. No transaction was sent.");
  }
  if (asset.toLowerCase() !== BASE_USDC_ADDRESS.toLowerCase()) {
    return apiError(422, "NO_ROUTE", "This vault does not accept Base USDC deposits. No transaction was sent.");
  }
  return null;
}

function vaultActionError(err: unknown, action: string): Response {
  if (err instanceof BaseConfirmationPending) {
    log.warn("vaults/action confirmation pending", { action, userOpHash: err.userOpHash });
    return Response.json(
      {
        ok: true,
        ...pendingSubmission(err.userOpHash),
        message: `Your vault ${action} was submitted on Base and is still confirming on-chain. Refresh Vaults before retrying.`,
      },
      { status: 202 },
    );
  }
  // Upstream errors (viem/RPC) can carry endpoint URLs and API keys, so every client-facing
  // fragment - the message and the decoded revert reason alike - is sanitized.
  const message = publicErrorMessage(err, `The vault ${action} failed to execute.`);
  const decodedRaw = describeOnChainRevert(err);
  const decoded = decodedRaw ? publicErrorMessage(decodedRaw, "") : null;
  const lower = message.toLowerCase();
  if (lower.includes("insufficient gas") || lower.includes("not enough eth")) {
    return apiError(422, "INSUFFICIENT_BALANCE", message);
  }
  if (decoded) {
    return apiError(422, "CONFLICT", `Vault ${action} cannot be completed on-chain: ${decoded}. No funds were moved.`);
  }
  if (lower.includes("did not complete: status failed") || lower.includes("reverted") || lower.includes("slippage")) {
    return apiError(
      422,
      "CONFLICT",
      `Vault ${action} could not be confirmed on Base Mainnet and no funds were moved. Please retry in a few seconds.`,
    );
  }
  return apiError(502, "UPSTREAM", message);
}

/**
 * Catalog-driven collateral resolution (Phase 3): any live positive-supply B20 stock resolves
 * here by bare or canonical ticker, but the borrow path still hard-gates on the 8 canonical
 * curated markets below - resolution existing is what lets a repay unwind a position whose
 * market later leaves the curated list.
 */
function stockSeedForSymbol(symbol: string) {
  return catalogSeedShape(symbol);
}

type VaultActionBody = import("zod").infer<typeof bodySchema>;

async function emitVaultActionNotification(
  userId: string,
  action: "deposit" | "withdraw" | "borrow" | "repay",
  txHash: string,
  body: string,
  vaultMeta?: { vaultId?: string; vaultName?: string; amount?: number },
) {
  const database = db();
  if (!database) return;
  const title =
    action === "deposit" ? "Vault Deposit" :
    action === "withdraw" ? "Vault Withdrawal" :
    action === "borrow" ? "Borrow Completed" :
    "Repay Completed";
  await notifySafe(database, {
    userId,
    networkMode: "mainnet",
    type: "payment",
    title,
    body,
    dedupeKey: `vault:${action}:${txHash}`,
    metadata: {
      category: "payment",
      actionUrl: "/vaults",
      actionLabel: "View Vaults",
      chain: "Base",
      status: "Completed",
      assetSymbol: "USDC",
      ...(vaultMeta?.vaultId ? { vaultId: vaultMeta.vaultId } : {}),
      ...(vaultMeta?.vaultName ? { vaultName: vaultMeta.vaultName } : {}),
      ...(typeof vaultMeta?.amount === "number" ? { amount: vaultMeta.amount } : {}),
      ...(typeof vaultMeta?.amount === "number" && vaultMeta.amount > 0 ? { amountUsdc: decimalString(vaultMeta.amount, 6) } : {}),
    },
  });
}

type RecordOperation = (hash: Hex, approvalOnly?: boolean) => Promise<void>;

async function liveVaultAction(
  userId: string,
  data: VaultActionBody,
  verifiedMfaMethod?: "passkey" | "totp" | "pin" | "password",
): Promise<Response> {
  if (data.action === "reset") {
    return apiError(400, "BAD_REQUEST", "Reset is a mock-mode only action");
  }
  if (data.action === "claimReward" || data.action === "claimAllRewards") {
    return apiError(400, "BAD_REQUEST", "Live reward claims are not wired yet");
  }
  if (!isCdpConfigured()) {
    return apiError(503, "SERVICE_UNAVAILABLE", "Live vault actions are not configured on this deployment yet.");
  }

  // Only Morpho-listed Base USDC vaults may receive a deposit or return a withdrawal - a
  // free-form vaultId can never steer value to an arbitrary contract. Fails closed when the
  // listed-vault directory cannot be read at all.
  if (data.action === "deposit" || data.action === "withdraw") {
    const listing = await isListedBaseUsdcVault(data.vaultId);
    if (listing === "unavailable") {
      return apiError(503, "SERVICE_UNAVAILABLE", "The live Morpho vault directory is unavailable right now. No transaction was sent; please retry in a few seconds.");
    }
    if (listing !== "listed") {
      return apiError(422, "NO_ROUTE", "This vault is not a listed Morpho USDC vault on Base Mainnet. No transaction was sent.");
    }
  }

  // A borrow may only target a server-side curated Morpho Blue market, and a repay must carry its
  // exact market in the position ID. Rejected before any approval, gas or spend work: the approval
  // the user gives binds this identifier, and execution re-proves the market's params on-chain, so
  // an attacker-created market can never be selected no matter how much liquidity it offers.
  if (data.action === "borrow" && (!MARKET_ID_PATTERN.test(data.market.id) || !canonicalTokenizedMarket(data.market.id))) {
    return apiError(422, "MARKET_NOT_ALLOWED", "This borrow market is not one of Fazer's curated Morpho Blue markets. No transaction was sent.");
  }
  if (data.action === "repay" && !MARKET_ID_PATTERN.test(data.positionId.split(":")[0] ?? "")) {
    return apiError(400, "BAD_REQUEST", "This borrow position does not carry a valid Morpho Blue market id.");
  }

  // The 24h PIN-reset outbound cooldown blocks value leaving the account into a protocol
  // (deposit/borrow); self-directed moves back out of one (withdraw/repay) stay unblocked,
  // consistent with the other Tier 1 self-moves.
  if (data.action === "deposit" || data.action === "borrow") {
    const cooldownUntil = await getActiveOutboundCooldown(db(), userId);
    if (cooldownUntil) return spendFailureResponse({ ok: false, reason: "outbound_cooldown", cooldownUntil });
  }

  const { smartAccountAddress } = await getOrCreateCdpSmartAccount(userId);

  // Fresh approval on every action, whether or not the user enabled 2FA: a passkey bound to
  // this exact action, or the Payment PIN/password (a consumed step-up token counts through
  // verifiedMfaMethod). Scope stays "internal" - the same self-directed treatment the gateway
  // deposit gets - and the reservation releases whenever the action answers an error, so a
  // failed vault call never eats the daily limit.
  const amountUnits =
    data.action === "deposit" ? parseUnits(decimalString(data.amount, 6), 6) :
    data.action === "borrow" ? parseUnits(decimalString(data.borrowUsdc, 6), 6) :
    data.action === "withdraw" && data.amount !== undefined ? parseUnits(decimalString(data.amount, 6), 6) :
    data.action === "repay" && data.repayUsdc !== undefined ? parseUnits(decimalString(data.repayUsdc, 6), 6) :
    1n;
  // The approval recipient must be the identifier the user reviewed and the client bound: the
  // market for a borrow, the position for a repay, the vault itself otherwise. Binding the on-chain
  // Morpho contract instead made every borrow/repay answer "passkey approval didn't match" after a
  // correct sign - the contract target is already enforced by the execution path, not the hash.
  const recipient =
    data.action === "borrow" ? data.market.id :
    data.action === "repay" ? data.positionId :
    (data.vaultId as Address);
  const opIdempotencyKey = data.idempotencyKey ?? randomUUID();
  const spend = await authorizeAndReserveSpend(db(), {
    userId,
    networkMode: "mainnet",
    scope: "internal",
    kind: "vault",
    chain: "base",
    recipient,
    amountUnits,
    idempotencyKey: opIdempotencyKey,
    approval: {
      passkeyAssertion: data.passkeyAssertion,
      password: data.password,
      verifiedMfaMethod,
    },
    requireApproval: true,
    alwaysPasskey: Boolean(data.onAnotherSite),
    rp: stepUpRp(authEnv().BETTER_AUTH_URL),
  });
  if (!spend.ok) return spendFailureResponse(spend);

  // Server-side Postgres unique idempotency gate (senderUserId, networkMode, idempotencyKey):
  // prevents a retried PIN-approved vault request from submitting a duplicate on-chain UserOp.
  const fingerprint = `vault:${data.action}:${recipient}:${amountUnits}`;
  const gateRowId = await acquireVaultGate(
    opIdempotencyKey,
    (idempotencyKey) => db()
      .insert(payments)
      .values({
        senderUserId: userId,
        networkMode: "mainnet",
        idempotencyKey,
        requestFingerprint: fingerprint,
        recipientPlatform: "x",
        recipientAccountId: userId,
        recipientHandle: "vault",
        recipientUserId: userId,
        route: "direct",
        status: "pending",
        amountUnits: amountUnits > 0n ? amountUnits : 1n,
        feeUnits: 0n,
        tokenAddress: BASE_USDC_ADDRESS.toLowerCase(),
        tokenSymbol: "USDC",
        tokenDecimals: 6,
      })
      .onConflictDoNothing({
        target: [payments.senderUserId, payments.networkMode, payments.idempotencyKey],
      })
      .returning({ id: payments.id }),
    async () => {
      if (spend.reserved) await releaseReservedSpend(db(), userId, amountUnits, spend.dayUtc, "mainnet");
    },
  );
  if (gateRowId instanceof Response) return gateRowId;

  let approvalOnly = false;
  const onUserOpHash: RecordOperation = async (hash, approval = false) => {
    approvalOnly = approval;
    await db().update(payments).set({ txHash: hash }).where(eq(payments.id, gateRowId));
  };

  const releaseSpend = async (res: Response): Promise<Response> => {
    if (!res.ok) {
      if (spend.reserved) {
        await releaseReservedSpend(db(), userId, amountUnits, spend.dayUtc, "mainnet").catch(() => {});
      }
      if (gateRowId) {
        await db().update(payments).set({ status: "failed" }).where(eq(payments.id, gateRowId)).catch(() => {});
      }
    } else {
      const body = await res.clone().json();
      const update = res.status === 202
        ? { txHash: body.userOpHash, requestFingerprint: pendingFingerprint(fingerprint, approvalOnly ? "approval" : "vault", spend, amountUnits) }
        : { status: "completed" as const, txHash: body.txHash };
      await db().update(payments).set(update).where(eq(payments.id, gateRowId))
        .catch(() => log.error("vault gate settlement write failed", { gateRowId }));
    }
    return res;
  };

  if (data.action === "borrow") {
    return releaseSpend(await executeLiveMorphoBorrow(userId, smartAccountAddress, data, onUserOpHash));
  }
  if (data.action === "repay") {
    return releaseSpend(await executeLiveMorphoRepay(userId, smartAccountAddress, data, onUserOpHash));
  }

  const vaultAddress = data.vaultId as Address;

  // Deterministic pre-flight re-validation: deposits and withdrawals both move value, so the
  // server recomputes the gas route against live balances before building any operation.
  const preflight = await computeLiveGasPreflight({
    actionType: "vault",
    spentTokenSymbol: "USDC",
    amount: data.action === "deposit" ? decimalString(data.amount, 6) : decimalString(data.amount ?? 0, 6),
    walletAddress: smartAccountAddress,
  });
  if (preflight.route === "INSUFFICIENT_GAS") {
    return releaseSpend(apiError(422, "INSUFFICIENT_BALANCE", preflight.message ?? "Not enough ETH on Base for network gas."));
  }
  const gasFeeCalls =
    preflight.route === "PAYMASTER_TOKEN_DEDUCT" &&
    preflight.treasuryAddress &&
    preflight.gasFeeTokenUnits &&
    BigInt(preflight.gasFeeTokenUnits) > 0n
      ? [{
          to: BASE_USDC_ADDRESS as Address,
          data: encodeErc20Transfer(preflight.treasuryAddress, BigInt(preflight.gasFeeTokenUnits)),
        }]
      : [];

  try {
    await preTopUpGasIfNeeded({ userId, smartAccountAddress, route: preflight.route, preflight });
  } catch (err) {
    return releaseSpend(vaultActionError(err, "gas pre-funding"));
  }

  let calls: VaultCall[];
  if (data.action === "deposit") {
    return releaseSpend(await executeSequentialVaultDeposit(userId, vaultAddress, amountUnits, smartAccountAddress, decimalString(data.amount, 6), onUserOpHash, { gasRoute: preflight.route, gasFeeCalls }));
  }

  const invalidVault = await assertUsdcVault(vaultAddress);
  if (invalidVault) return releaseSpend(invalidVault);

  const client = getBaseMainnetClient();
  // One parallel read: shares decides redeem-vs-withdraw, maxWithdraw is the chain-true
  // withdrawable assets (previewWithdraw rounding makes a typed "max" amount revert, so
  // near-full amounts are upgraded to redeem), and the wallet balance caps the same-token
  // gas fee riding inside the batch. maxWithdraw may fail on odd vaults; only a full exit
  // can safely ignore it, since redeem(shares) needs no asset figure.
  const requestedUnits = data.amount !== undefined ? parseUnits(decimalString(data.amount, 6), 6) : null;
  const [shares, maxWithdrawUnits, walletUsdcBalance] = await Promise.all([
    client.readContract({
      address: vaultAddress,
      abi: erc4626WriteAbi,
      functionName: "balanceOf",
      args: [smartAccountAddress],
    }),
    client
      .readContract({
        address: vaultAddress,
        abi: erc4626WriteAbi,
        functionName: "maxWithdraw",
        args: [smartAccountAddress],
      })
      .catch(() => (data.isFull || data.amount === undefined ? 0n : -1n)),
    client
      .readContract({
        address: BASE_USDC_ADDRESS as Address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [smartAccountAddress],
      })
      .catch(() => 0n),
  ]);
  if (maxWithdrawUnits < 0n) {
    return releaseSpend(apiError(502, "UPSTREAM", "Could not verify your vault balance on-chain. No withdrawal was sent; refresh and try again."));
  }
  const plan = resolveWithdrawalExecution({
    requestedUnits,
    isFull: data.isFull === true,
    shares,
    maxWithdrawUnits,
  });
  if (plan.kind === "empty") {
    return releaseSpend(apiError(400, "BAD_REQUEST", "No vault position to withdraw"));
  }
  if (plan.kind === "invalid") {
    return releaseSpend(apiError(400, "BAD_REQUEST", "Enter an amount above zero"));
  }
  if (plan.kind === "exceeds_position") {
    return releaseSpend(apiError(422, "INSUFFICIENT_BALANCE", "Requested withdrawal exceeds your current vault balance. Refresh and try again."));
  }

  // The primary vault call gets a buffered gas ceiling so the bundler's estimate can never
  // strand a MetaMorpho multi-market op out-of-gas; every fee transfer is pinned to the
  // fixed ERC-20 limit so the batch still satisfies the all-or-none override rule.
  try {
    const functionName = plan.kind === "redeem" ? "redeem" : "withdraw";
    const args =
      plan.kind === "redeem"
        ? ([plan.shares, smartAccountAddress, smartAccountAddress] as const)
        : ([plan.assetsUnits, smartAccountAddress, smartAccountAddress] as const);
    const estimatedGas = await simulateErc4626Call({ vaultAddress, functionName, args, account: smartAccountAddress });
    calls = [
      {
        to: vaultAddress,
        data: encodeFunctionData({ abi: erc4626WriteAbi, functionName, args }),
        overrideGasLimit: bufferedVaultCallGasLimit(estimatedGas),
      },
    ];
  } catch (err) {
    return releaseSpend(vaultActionError(err, "withdrawal"));
  }

  // The same-token gas fee must fit inside what the account holds once the withdrawal's own
  // USDC lands - like the deposit headroom cap, but credited with the expected assets.
  const cappedGasFeeCalls = gasFeeCalls.flatMap((call) => {
    if (call.to.toLowerCase() !== BASE_USDC_ADDRESS.toLowerCase() || !call.data) return [call];
    try {
      const decoded = decodeFunctionData({ abi: erc20Abi, data: call.data });
      if (decoded.functionName !== "transfer") return [call];
      const [to, amount] = decoded.args as [Address, bigint];
      const capped = capSameTokenGasFeeUnits(amount, walletUsdcBalance + plan.expectedAssetsUnits);
      if (capped <= 0n) return [];
      return [{ ...call, data: encodeErc20Transfer(to, capped), overrideGasLimit: ERC20_TRANSFER_OVERRIDE_GAS_LIMIT }];
    } catch {
      return [call];
    }
  });

  try {
    const vaultReimbursementUnits = preflight.gasFeeTokenUnits ? BigInt(preflight.gasFeeTokenUnits) : 0n;
    const executed = await sendCdpSponsoredCalls({
      onUserOpHash,
      userId,
      calls: [...calls, ...cappedGasFeeCalls],
      gasRoute: preflight.route,
      reimbursementUnits: vaultReimbursementUnits,
      trackAssetConfirmation: true,
    });
    const vaultDriftEstimate = Number(preflight.estimatedGasEth);
    if (Number.isFinite(vaultDriftEstimate) && vaultDriftEstimate > 0) {
      reportGasEstimateDrift({ actionType: "vault", estimatedGasEth: vaultDriftEstimate, txHash: executed.txHash });
    }
    const withdrawnAmount = data.amount !== undefined ? data.amount : Number(plan.expectedAssetsUnits) / 1e6;
    const withdrawnLabel = withdrawnAmount > 0 ? `${decimalString(withdrawnAmount, 6)} USDC` : "Vault balance";
    invalidateVaultStateCache(userId);
    const database = db();
    if (database) {
      await syncBaseUsdcWatermarkSilent(database, {
        userId,
        walletAddress: smartAccountAddress,
        expectedDeltaUnits: plan.expectedAssetsUnits,
      });
    }
    emitWalletBalanceEvent(userId);
    await emitVaultActionNotification(userId, "withdraw", executed.txHash, `${withdrawnLabel} withdrawn on Base`, { vaultId: vaultAddress, amount: withdrawnAmount });
    return releaseSpend(Response.json({ ok: true, txHash: executed.txHash, explorerUrl: `https://basescan.org/tx/${executed.txHash}` }));
  } catch (err) {
    return releaseSpend(vaultActionError(err, "withdrawal"));
  }
}

async function executeSequentialVaultDeposit(
  userId: string,
  vaultAddress: Address,
  amountUnits: bigint,
  smartAccountAddress: Address,
  amountLabel: string,
  onUserOpHash: RecordOperation,
  gasCtx?: { gasRoute: "PAYMASTER_TOKEN_DEDUCT" | "USER_NATIVE_ETH"; gasFeeCalls: VaultCall[] },
): Promise<Response> {
  const client = getBaseMainnetClient();

  const invalidVault = await assertUsdcVault(vaultAddress);
  if (invalidVault) return invalidVault;

  // Balance truth comes from the chain, never the client's cached number: depositing more
  // USDC than the smart account holds must fail here, before any gas is spent.
  let usdcBalance: bigint;
  try {
    usdcBalance = await client.readContract({
      address: BASE_USDC_ADDRESS as Address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [smartAccountAddress],
    });
  } catch {
    return apiError(502, "UPSTREAM", "Could not verify your USDC balance on-chain. No deposit was sent; refresh and try again.");
  }
  if (amountUnits > usdcBalance) {
    return apiError(422, "INSUFFICIENT_BALANCE", "Insufficient USDC balance for this deposit.");
  }

  // MetaMorpho supply caps are a hard on-chain constraint: when every underlying market in
  // the vault's supply queue is full, maxDeposit drops to zero and any deposit reverts no
  // matter how the call is shaped. Detect it here - before a single wei of approval gas is
  // spent - so the user gets the real reason instantly instead of a doomed user operation.
  let maxDepositUnits = 0n;
  try {
    maxDepositUnits = await client.readContract({
      address: vaultAddress,
      abi: erc4626WriteAbi,
      functionName: "maxDeposit",
      args: [smartAccountAddress],
    });
  } catch {
    // A vault that cannot answer maxDeposit is not trusted here, but the pre-flight
    // simulation below remains the final authority either way - treat as uncapped.
    maxDepositUnits = amountUnits;
  }
  if (maxDepositUnits === 0n) {
    return apiError(
      422,
      "CONFLICT",
      "This vault is not accepting deposits right now - its deposit cap is full on-chain. Pick another vault or check back soon; no funds were moved.",
    );
  }
  if (amountUnits > maxDepositUnits) {
    const capLabel = decimalString(Number(maxDepositUnits) / 1e6, 6);
    return apiError(
      422,
      "CONFLICT",
      `This vault can only accept up to ${capLabel} USDC right now - its remaining deposit capacity is limited on-chain. Lower the amount or pick another vault; no funds were moved.`,
    );
  }
  // The same-token gas reimbursement rides inside the deposit batch, so it can never push
  // the batch past the real balance: the fee transfer amount is capped at whatever headroom
  // remains after the deposit itself pulls its USDC.
  const headroom = usdcBalance - amountUnits;
  const cappedFeeCalls = (gasCtx?.gasFeeCalls ?? []).flatMap((call) => {
    if (call.to.toLowerCase() !== BASE_USDC_ADDRESS.toLowerCase() || !call.data) return [call];
    try {
      const decoded = decodeFunctionData({ abi: erc20Abi, data: call.data });
      if (decoded.functionName !== "transfer") return [call];
      const [to, amount] = decoded.args as [Address, bigint];
      const capped = amount > headroom ? headroom : amount;
      if (capped <= 0n) return [];
      return [{ ...call, data: encodeErc20Transfer(to, capped) }];
    } catch {
      return [call];
    }
  });

  const allowance = await client
    .readContract({
      address: BASE_USDC_ADDRESS as Address,
      abi: erc20Abi,
      functionName: "allowance",
      args: [smartAccountAddress, vaultAddress],
    })
    .catch(() => 0n);

  try {
    if (allowance < amountUnits) {
      // MetaMorpho deposits are heavy enough that a batched approve+deposit user op can fail
      // estimation or execution, so the approve lands as its own confirmed op first.
      await sendCdpSponsoredCalls({
        onUserOpHash: (hash) => onUserOpHash(hash, true),
        userId,
        calls: [{ to: BASE_USDC_ADDRESS as Address, data: encodeErc20Approve(vaultAddress, amountUnits) }],
        ...(gasCtx ? { gasRoute: gasCtx.gasRoute } : {}),
        trackAssetConfirmation: true,
      });
    }

    // Pre-flight simulation against live state: the approval (when needed) is confirmed by
    // now, so this estimate decodes the exact revert reason before any gas is spent and
    // sizes the call for the vault's real multi-market allocation cost. MetaMorpho deposits
    // get the same buffered ceiling as withdrawals - the bundler's raw estimate has already
    // stranded one mainnet op a few thousand gas short.
    let depositGasLimit: bigint;
    try {
      const estimatedGas = await simulateErc4626Call({
        vaultAddress,
        functionName: "deposit",
        args: [amountUnits, smartAccountAddress],
        account: smartAccountAddress,
      });
      depositGasLimit = bufferedVaultCallGasLimit(estimatedGas);
    } catch (err) {
      return vaultActionError(err, "deposit");
    }

    const executed = await sendCdpSponsoredCalls({
      onUserOpHash,
      userId,
      calls: [
        {
          to: vaultAddress,
          data: encodeFunctionData({
            abi: erc4626WriteAbi,
            functionName: "deposit",
            args: [amountUnits, smartAccountAddress],
          }),
          overrideGasLimit: depositGasLimit,
        },
        // Every call in the batch needs an overrideGasLimit or the bundler strips them all.
        ...cappedFeeCalls.map((call) => ({ ...call, overrideGasLimit: ERC20_TRANSFER_OVERRIDE_GAS_LIMIT })),
      ],
      ...(gasCtx ? { gasRoute: gasCtx.gasRoute } : {}),
      reimbursementUnits: cappedFeeCalls.reduce((sum, call) => {
        if (!call.data) return sum;
        try {
          const decoded = decodeFunctionData({ abi: erc20Abi, data: call.data });
          if (decoded.functionName !== "transfer") return sum;
          return sum + (decoded.args as [Address, bigint])[1];
        } catch {
          return sum;
        }
      }, 0n),
      trackAssetConfirmation: true,
    });
    invalidateVaultStateCache(userId);
    const database = db();
    if (database) {
      await syncBaseUsdcWatermarkSilent(database, {
        userId,
        walletAddress: smartAccountAddress,
        expectedDeltaUnits: -amountUnits,
      });
    }
    emitWalletBalanceEvent(userId);
    await emitVaultActionNotification(userId, "deposit", executed.txHash, `${amountLabel} USDC deposited on Base`, { vaultId: vaultAddress, amount: Number(amountUnits) / 1e6 });
    return Response.json({ ok: true, txHash: executed.txHash, explorerUrl: `https://basescan.org/tx/${executed.txHash}` });
  } catch (err) {
    return vaultActionError(err, "deposit");
  }
}

async function executeLiveMorphoBorrow(
  userId: string,
  smartAccountAddress: Address,
  data: Extract<VaultActionBody, { action: "borrow" }>,
  onUserOpHash: RecordOperation,
): Promise<Response> {
  const seed = stockSeedForSymbol(data.market.symbol);
  if (!seed?.contractAddress) {
    return apiError(422, "NO_ROUTE", `No live Morpho Blue collateral contract is available for ${data.market.symbol} yet.`);
  }
  const collateralToken = seed.contractAddress as Address;
  // Execution uses only the curated market the user approved, with the exact params Morpho Blue
  // itself recorded on-chain - never a liquidity-ranked API pick, which an attacker-created market
  // with a hostile oracle would win simply by out-funding the curated one.
  const marketId = data.market.id.toLowerCase() as Hex;
  const canonical = canonicalTokenizedMarket(marketId);
  // Canonical entries are keyed by the catalog canonical ticker (SPCXc); the resolved shape's
  // apiSymbol is exactly that form, so this comparison is contract-true, not display-label-true.
  if (!canonical || canonical.symbol !== seed.apiSymbol) {
    return apiError(422, "MARKET_NOT_ALLOWED", "This borrow market is not one of Fazer's curated Morpho Blue markets. No transaction was sent.");
  }
  // Issuer transfer-pause enforcement: supplyCollateral pulls the collateral token, so a paused
  // asset would revert onchain - refused here with a clean answer instead.
  const pausedCollateral = await liveTransferPausedEntry(seed.apiSymbol).catch(() => null);
  if (pausedCollateral) {
    return apiError(409, "TRANSFER_PAUSED", `${pausedCollateral.name} transfers are currently paused by the issuer, so it cannot be supplied as collateral right now. No transaction was sent.`);
  }
  const verified = await readVerifiedMorphoMarket(marketId, collateralToken);
  if (!verified.ok) {
    if (verified.reason === "unavailable") {
      return apiError(503, "UPSTREAM", "Could not verify the Morpho Blue market on-chain. No borrow was executed; refresh and try again.");
    }
    return apiError(422, "MARKET_NOT_ALLOWED", "The approved market does not match its curated params on-chain. No transaction was sent.");
  }
  const preflight = await computeLiveGasPreflight({
    actionType: "vault",
    spentTokenSymbol: seed.symbol,
    amount: String(data.collateralShares),
    walletAddress: smartAccountAddress,
  });
  if (preflight.route === "INSUFFICIENT_GAS") {
    return apiError(422, "INSUFFICIENT_BALANCE", preflight.message ?? "Not enough ETH on Base for network gas.");
  }

  const client = getBaseMainnetClient();
  const collateralUnits = parseUnits(decimalString(data.collateralShares, seed.decimals), seed.decimals);
  const borrowUnits = parseUnits(decimalString(data.borrowUsdc, 6), 6);
  if (verified.liquidityUnits < borrowUnits) {
    return apiError(
      422,
      "NO_ROUTE",
      `Not enough live Morpho Blue USDC liquidity is available for ${seed.symbol} collateral right now. Try a smaller amount.`,
    );
  }
  let collateralBalance: bigint;
  try {
    collateralBalance = await client.readContract({
      address: collateralToken,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [smartAccountAddress],
    });
  } catch {
    return apiError(502, "UPSTREAM", "Could not verify your collateral balance on-chain. No borrow was executed; refresh and try again.");
  }
  if (collateralUnits > collateralBalance) {
    return apiError(422, "INSUFFICIENT_BALANCE", `Insufficient ${seed.symbol} balance for this collateral.`);
  }
  const sameTokenGasHeadroom = collateralBalance > collateralUnits ? collateralBalance - collateralUnits : 0n;
  const gasFeeCalls = gasFeeTransferCalls(preflight, collateralToken, sameTokenGasHeadroom);
  try {
    await preTopUpGasIfNeeded({ userId, smartAccountAddress, route: preflight.route, preflight });
    const allowance = await client.readContract({
      address: collateralToken,
      abi: erc20Abi,
      functionName: "allowance",
      args: [smartAccountAddress, MORPHO_BLUE_ADDRESS],
    }).catch(() => 0n);
    if (allowance < collateralUnits) {
      await sendCdpSponsoredCalls({
        onUserOpHash: (hash) => onUserOpHash(hash, true),
        userId,
        calls: [{ to: collateralToken, data: encodeErc20Approve(MORPHO_BLUE_ADDRESS, collateralUnits) }],
        gasRoute: preflight.route,
        trackAssetConfirmation: true,
      });
    }
    const executed = await sendCdpSponsoredCalls({
      onUserOpHash,
      userId,
      gasRoute: preflight.route,
      trackAssetConfirmation: true,
      calls: [
        {
          to: MORPHO_BLUE_ADDRESS,
          data: encodeFunctionData({
            abi: morphoBlueAbi,
            functionName: "supplyCollateral",
            args: [verified.params, collateralUnits, smartAccountAddress, "0x"],
          }),
        },
        {
          to: MORPHO_BLUE_ADDRESS,
          data: encodeFunctionData({
            abi: morphoBlueAbi,
            functionName: "borrow",
            args: [verified.params, borrowUnits, 0n, smartAccountAddress, smartAccountAddress],
          }),
        },
        ...gasFeeCalls,
      ],
    });
    invalidateVaultStateCache(userId);
    const database = db();
    if (database) {
      await syncBaseUsdcWatermarkSilent(database, {
        userId,
        walletAddress: smartAccountAddress,
        expectedDeltaUnits: borrowUnits,
      });
    }
    emitWalletBalanceEvent(userId);
    const borrowedLabel = decimalString(data.borrowUsdc, 6);
    await emitVaultActionNotification(userId, "borrow", executed.txHash, `${borrowedLabel} USDC borrowed on Base`, { vaultName: `${seed.symbol} Collateral`, amount: data.borrowUsdc });
    return Response.json({ ok: true, txHash: executed.txHash, explorerUrl: `https://basescan.org/tx/${executed.txHash}` });
  } catch (err) {
    return vaultActionError(err, "borrow");
  }
}

/**
 * The exact market a repay targets comes from the position ID itself (`<marketId>:<symbol>`, as
 * `readMorphoBlueBorrowPositions` writes it), never from a liquidity-ranked lookup: repaying is how
 * a borrower unwinds debt, so it must reach the precise market the borrow opened in. Repays are
 * allowed even for markets outside the curated allowlist, since the worst a repay can do is return
 * the user's own collateral - it is the rescue path for any position opened before the allowlist.
 */
function parseRepayPosition(positionId: string) {
  const [idPart, symbolPart] = positionId.split(":");
  if (!idPart || !MARKET_ID_PATTERN.test(idPart) || !symbolPart) return null;
  const seed = stockSeedForSymbol(symbolPart);
  if (!seed?.contractAddress) return null;
  return { marketId: idPart.toLowerCase() as Hex, seed };
}

async function executeLiveMorphoRepay(
  userId: string,
  smartAccountAddress: Address,
  data: Extract<VaultActionBody, { action: "repay" }>,
  onUserOpHash: RecordOperation,
): Promise<Response> {
  const parsedPosition = parseRepayPosition(data.positionId);
  if (!parsedPosition) {
    return apiError(400, "BAD_REQUEST", "Borrow position collateral could not be resolved.");
  }
  const { marketId, seed } = parsedPosition;
  const collateralToken = seed.contractAddress as Address;
  const verified = await readVerifiedMorphoMarket(marketId, collateralToken);
  if (!verified.ok) {
    if (verified.reason === "unavailable") {
      return apiError(503, "UPSTREAM", "Could not verify the Morpho Blue market on-chain. No repay was executed; refresh and try again.");
    }
    return apiError(422, "MARKET_NOT_ALLOWED", "The position's market does not match its params on-chain. No transaction was sent.");
  }
  const preflight = await computeLiveGasPreflight({
    actionType: "vault",
    spentTokenSymbol: "USDC",
    amount: String(data.repayUsdc ?? 0),
    walletAddress: smartAccountAddress,
  });
  if (preflight.route === "INSUFFICIENT_GAS") {
    return apiError(422, "INSUFFICIENT_BALANCE", preflight.message ?? "Not enough ETH on Base for network gas.");
  }

  const client = getBaseMainnetClient();
  try {
    const position = await client.readContract({
      address: MORPHO_BLUE_ADDRESS,
      abi: morphoBlueAbi,
      functionName: "position",
      args: [marketId, smartAccountAddress],
    });
    const borrowShares = position[1];
    const collateralUnitsOnChain = position[2];
    if (borrowShares <= 0n && collateralUnitsOnChain <= 0n) {
      return apiError(400, "BAD_REQUEST", "No live borrow position was found for this collateral.");
    }
    const collateralOnlyWithdraw = borrowShares <= 0n && collateralUnitsOnChain > 0n;
    const repayUnits =
      collateralOnlyWithdraw || data.isFull || data.repayUsdc === undefined
        ? 0n
        : parseUnits(decimalString(data.repayUsdc, 6), 6);
    const repayShares = collateralOnlyWithdraw ? 0n : data.isFull || data.repayUsdc === undefined ? borrowShares : 0n;
    if (!collateralOnlyWithdraw && repayUnits <= 0n && repayShares <= 0n) {
      return apiError(400, "BAD_REQUEST", "Enter an amount above zero");
    }

    // A full repay (or collateral-only withdrawal) withdraws collateral in the same batch, and a
    // paused collateral token reverts that transfer. Refuse up front before spending gas.
    if ((repayShares > 0n || collateralOnlyWithdraw) && collateralUnitsOnChain > 0n) {
      const pausedCollateral = await liveTransferPausedEntry(seed.apiSymbol).catch(() => null);
      if (pausedCollateral) {
        return apiError(409, "TRANSFER_PAUSED", `${pausedCollateral.name} transfers are currently paused by the issuer, so the collateral cannot be withdrawn right now. Repay partially instead, or retry once transfers resume. No transaction was sent.`);
      }
    }

    await preTopUpGasIfNeeded({ userId, smartAccountAddress, route: preflight.route, preflight });
    if (collateralOnlyWithdraw) {
      const withdrawCalls: VaultCall[] = [
        {
          to: MORPHO_BLUE_ADDRESS,
          data: encodeFunctionData({
            abi: morphoBlueAbi,
            functionName: "withdrawCollateral",
            args: [verified.params, collateralUnitsOnChain, smartAccountAddress, smartAccountAddress],
          }),
        },
        ...gasFeeTransferCalls(preflight, collateralToken),
      ];
      const executed = await sendCdpSponsoredCalls({
        onUserOpHash,
        userId,
        calls: withdrawCalls,
        gasRoute: preflight.route,
        trackAssetConfirmation: true,
      });
      invalidateVaultStateCache(userId);
      emitWalletBalanceEvent(userId);
      await notifySafe(db(), {
        userId,
        networkMode: "mainnet",
        type: "payment",
        title: "Collateral Withdrawn",
        body: `Withdrew ${seed.symbol} collateral on Base`,
        dedupeKey: `vault:withdraw-collateral:${executed.txHash}`,
        metadata: { category: "payment", actionUrl: "/vaults", actionLabel: "View Vaults", chain: "Base", status: "Completed" },
      }).catch(() => {});
      return Response.json({
        ok: true,
        txHash: executed.txHash,
        explorerUrl: `https://basescan.org/tx/${executed.txHash}`,
        repaidAmount: 0,
      });
    }
    const [allowance, walletUsdcUnits] = await Promise.all([
      client.readContract({
        address: BASE_USDC_ADDRESS as Address,
        abi: erc20Abi,
        functionName: "allowance",
        args: [smartAccountAddress, MORPHO_BLUE_ADDRESS],
      }).catch(() => 0n),
      client.readContract({
        address: BASE_USDC_ADDRESS as Address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [smartAccountAddress],
      }).catch(() => null),
    ]);
    // For a shares (full) repay the pull amount is decided on-chain, so it is priced here:
    // assets = ceil(shares * totalBorrowAssets / totalBorrowShares), rounding up like the contract.
    let exactDebtUnits = repayUnits;
    if (repayShares > 0n) {
      const marketState = await client.readContract({
        address: MORPHO_BLUE_ADDRESS,
        abi: morphoBlueAbi,
        functionName: "market",
        args: [marketId],
      });
      const totalBorrowAssets = marketState[2];
      const totalBorrowShares = marketState[3];
      exactDebtUnits =
        totalBorrowShares > 0n
          ? (repayShares * totalBorrowAssets + totalBorrowShares - 1n) / totalBorrowShares + 1n
          : 0n;
    }
    // Debt grows with interest every second while the UI shows 2 decimals, so a wallet that
    // displays exactly the debt is usually a few micro-USDC short. Failing here with exact
    // figures beats a reverted user operation whose only signal is "could not be confirmed".
    // The same batch also moves the USDC gas fee to treasury on the token-deduct route, so the
    // balance has to cover repay plus fee, not the repay alone. A failed balanceOf read skips
    // the check entirely - blocking every repay behind one flaky RPC call would be worse.
    const gasFeeUsdcUnits =
      preflight.route === "PAYMASTER_TOKEN_DEDUCT" && preflight.gasFeeTokenSymbol === "USDC" && preflight.gasFeeTokenUnits
        ? BigInt(preflight.gasFeeTokenUnits)
        : 0n;
    const totalUsdcNeeded = exactDebtUnits + gasFeeUsdcUnits;
    if (exactDebtUnits > 0n && walletUsdcUnits !== null && walletUsdcUnits < totalUsdcNeeded) {
      const fmt = (units: bigint) => (Number(units) / 1e6).toFixed(6);
      const shortfall = totalUsdcNeeded - walletUsdcUnits;
      return apiError(
        422,
        "INSUFFICIENT_BALANCE",
        `Your debt is ${fmt(exactDebtUnits)} USDC (it grows with interest) but this wallet holds ${fmt(walletUsdcUnits)} USDC. Add about ${fmt(shortfall + 2n)} USDC on Base, then repay again.`,
      );
    }
    let repayApprovalUnits = repayUnits;
    if (repayShares > 0n) {
      // MorphoBlue.repay(0, borrowShares) accrues interest on-chain since `lastUpdate` and only
      // pulls the exact accrued debt. Approve +max(0.5%, $0.05) headroom (capped at wallet USDC)
      // so elapsed unaccrued interest never triggers ERC20InsufficientAllowance.
      const bpsHeadroom = (exactDebtUnits * 50n) / 10_000n;
      const interestHeadroom = bpsHeadroom > 50_000n ? bpsHeadroom : 50_000n;
      const desiredApproval = exactDebtUnits + interestHeadroom;
      repayApprovalUnits =
        walletUsdcUnits !== null && walletUsdcUnits > exactDebtUnits
          ? (desiredApproval < walletUsdcUnits ? desiredApproval : walletUsdcUnits)
          : desiredApproval;
    }
    if (repayApprovalUnits > 0n && allowance < repayApprovalUnits) {
      await sendCdpSponsoredCalls({
        onUserOpHash: (hash) => onUserOpHash(hash, true),
        userId,
        calls: [{ to: BASE_USDC_ADDRESS as Address, data: encodeErc20Approve(MORPHO_BLUE_ADDRESS, repayApprovalUnits) }],
        gasRoute: preflight.route,
        trackAssetConfirmation: true,
      });
    }

    const calls: VaultCall[] = [
      {
        to: MORPHO_BLUE_ADDRESS,
        data: encodeFunctionData({
          abi: morphoBlueAbi,
          functionName: "repay",
          args: [verified.params, repayUnits, repayShares, smartAccountAddress, "0x"],
        }),
      },
    ];
    if (repayShares > 0n && collateralUnitsOnChain > 0n) {
      calls.push({
        to: MORPHO_BLUE_ADDRESS,
        data: encodeFunctionData({
          abi: morphoBlueAbi,
          functionName: "withdrawCollateral",
          args: [verified.params, collateralUnitsOnChain, smartAccountAddress, smartAccountAddress],
        }),
      });
    }
    calls.push(...gasFeeTransferCalls(preflight, collateralToken));
    const executed = await sendCdpSponsoredCalls({ onUserOpHash, userId, calls, gasRoute: preflight.route, trackAssetConfirmation: true });
    const repaidAmount = data.repayUsdc !== undefined ? data.repayUsdc : Number(exactDebtUnits) / 1e6;
    const repaidLabel = data.repayUsdc !== undefined ? `${decimalString(data.repayUsdc, 6)} USDC repaid on Base` : "Full borrow position repaid on Base";
    invalidateVaultStateCache(userId);
    const database = db();
    if (database) {
      await syncBaseUsdcWatermarkSilent(database, {
        userId,
        walletAddress: smartAccountAddress,
        expectedDeltaUnits: -exactDebtUnits,
      });
    }
    emitWalletBalanceEvent(userId);
    await emitVaultActionNotification(userId, "repay", executed.txHash, repaidLabel, { vaultName: `${seed.symbol} Collateral`, amount: repaidAmount });
    return Response.json({ ok: true, txHash: executed.txHash, explorerUrl: `https://basescan.org/tx/${executed.txHash}` });
  } catch (err) {
    return vaultActionError(err, "repay");
  }
}
