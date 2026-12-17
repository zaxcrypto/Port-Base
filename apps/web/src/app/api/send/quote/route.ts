import { connection } from "next/server";
import { formatFeeUnitsExact } from "@/lib/fee-display";
import { fazerSendFeeBps, splitSendAmount } from "@/lib/fees";
import { z } from "zod";
import { db } from "@/db/client";
import { formatUnits, parseUnits, type Address } from "viem";
import { readBaseCatalogStockBalances, readBaseEthBalance, resolveUserBaseAddress } from "@/lib/base-balances";
import { parseUsdc, primaryChainIdForMode } from "@/lib/chain";
import {
  cctpChainsForMode,
  circleBlockchainForCctp,
  type CctpChainId,
} from "@/lib/cctp";
import { circleWalletProvider, ensureCircleChainWallet } from "@/lib/circle";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { getPublicProfileByUsername, resolveUserChainWallet } from "@/lib/profiles";
import { sendAmountOk } from "@/lib/send-amount";
import { evaluateSendQuote, sendQuoteResponse } from "@/lib/send-quote";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { catalogSeedShape, liveTransferPausedEntry } from "@/lib/tokenized-stock-catalog-server";
import { ensureWallet } from "@/lib/wallets";
import { limitRequest } from "@/lib/rate-limit";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const querySchema = z.object({
  mode: z.enum(["crypto", "fazer", "social"]).default("crypto"),
  chain: z.enum(chainIds).default("arc"),
  amount: z.string().regex(/^\d+(\.\d{1,18})?$/, "expected an amount like 12.5").optional(),
  to: z.string().trim().optional(),
  recipientUsername: z.string().trim().optional(),
  token: z.string().trim().optional(),
}).superRefine((v, ctx) => {
  // The 6-decimal cap applies to USDC quotes only; a stock (8) or ETH (18) amount needs the room.
  if (v.amount !== undefined && !sendAmountOk(v.amount, v.token)) {
    ctx.addIssue({ code: "custom", path: ["amount"], message: "Invalid request" });
  }
});

/**
 * Base Mainnet quote for a non-USDC asset (native ETH or a live B20 tokenized stock): the Fazer
 * send fee (fazerSendFeeBps) in the asset's own units, added on top or deducted on a full-balance
 * send, gas covered by Paymaster sponsorship or the account's own ETH (decided by the gas
 * pre-flight at review), and balance validation from the shared Multicall3 portfolio batch.
 */
async function baseAssetQuote(params: { userId: string; mode: string; amount?: string; symbol: string; decimals: number; readBalance: (address: `0x${string}`) => Promise<number>; gasBuffer?: string }) {
  const inputUnits = params.amount ? parseUnits(params.amount, params.decimals) : 0n;
  const senderAddress = await resolveUserBaseAddress(params.userId).catch(() => null);
  let balanceUnits = 0n;
  if (senderAddress) {
    const human = await params.readBalance(senderAddress).catch(() => 0);
    balanceUnits = parseUnits(human.toFixed(params.decimals), params.decimals);
  }
  const formattedBalance = formatUnits(balanceUnits, params.decimals);
  const inputAmountHuman = formatUnits(inputUnits, params.decimals);
  // Native ETH keeps a small gas buffer so Max never strands the account unable to pay fallback gas.
  const bufferUnits = params.gasBuffer ? parseUnits(params.gasBuffer, params.decimals) : 0n;
  const maxSpendableUnits = balanceUnits > bufferUnits ? balanceUnits - bufferUnits : 0n;
  const canExecute = inputUnits > 0n && inputUnits <= balanceUnits;
  const split = inputUnits > 0n ? splitSendAmount(inputUnits, balanceUnits, "mainnet", "base") : null;
  const feeUnits = split?.feeUnits ?? 0n;
  const debitUnits = split?.totalUnits ?? inputUnits;
  const receiveUnits = split?.recipientUnits ?? inputUnits;
  const fmt = (u: bigint) => formatFeeUnitsExact(u, params.decimals);
  const tokenPayload = `${params.mode}:base:${params.symbol}:${inputUnits}:${Date.now()}`;
  return {
    chain: "base",
    mode: params.mode,
    feeMode: split?.feeMode ?? "added_on_top",
    arcSponsoredFree: false,
    arcQuota: { used: 0, limit: 50, remaining: 50, isFreeAvailable: true },
    walletBalanceUnits: balanceUnits.toString(),
    walletBalanceUsdc: formattedBalance,
    inputAmountUnits: inputUnits.toString(),
    inputAmountUsdc: inputAmountHuman,
    walletDebitUnits: debitUnits.toString(),
    walletDebitUsdc: fmt(debitUnits),
    recipientReceiveUnits: receiveUnits.toString(),
    recipientReceiveUsdc: fmt(receiveUnits),
    sourceGasFeeUnits: "0",
    sourceGasFeeUsdc: "0",
    platformFeeBps: Number(fazerSendFeeBps("mainnet", "base")),
    platformFeeUnits: feeUnits.toString(),
    platformFeeUsdc: fmt(feeUnits),
    totalFeeUnits: feeUnits.toString(),
    totalFeeUsdc: fmt(feeUnits),
    maxInputAmountUnits: maxSpendableUnits.toString(),
    maxInputAmountUsdc: formatUnits(maxSpendableUnits, params.decimals),
    estimatedRelayerGasWei: "0",
    needsSolanaRecipientAta: false,
    relayerHealthy: true,
    treasuryAddress: null,
    canExecute,
    ...(canExecute
      ? {}
      : {
          blockCode: inputUnits <= 0n ? "BAD_REQUEST" : "INSUFFICIENT_BALANCE",
          blockMessage: inputUnits <= 0n ? "Enter an amount" : `Insufficient ${params.symbol} balance`,
        }),
    quoteToken: Buffer.from(tokenPayload).toString("base64url"),
  };
}

async function handleGet(request: Request) {
  await connection();
  const networkMode = networkModeFromRequest(request);
  const user = await requireUser();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    mode: url.searchParams.get("mode") ?? undefined,
    chain: url.searchParams.get("chain") ?? undefined,
    amount: url.searchParams.get("amount") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    recipientUsername: url.searchParams.get("recipientUsername") ?? undefined,
    token: url.searchParams.get("token") ?? undefined,
  });
  if (!parsed.success) return badRequest(parsed.error);

  const requestedToken = (parsed.data.token ?? "USDC").toUpperCase();
  if (requestedToken !== "USDC") {
    // ETH and B20 tokenized stocks exist only on the Base Mainnet rail; testnet stays USDC-only.
    if (networkMode !== "mainnet") return apiError(400, "BAD_REQUEST", "Only USDC is supported on Testnet");
    const rateLimitedAsset = await limitRequest(`quote-send:${user.id}`, 30);
    if (rateLimitedAsset) return rateLimitedAsset;
    if (requestedToken === "ETH") {
      return Response.json(
        await baseAssetQuote({ userId: user.id, mode: parsed.data.mode, amount: parsed.data.amount, symbol: "ETH", decimals: 18, readBalance: readBaseEthBalance, gasBuffer: "0.00005" }),
      );
    }
    // Catalog-driven resolution: all 246 live positive-supply B20 stocks are quotable, with the
    // issuer pause check enforced per-token and the balance read scoped to exactly this contract.
    const shape = catalogSeedShape(requestedToken);
    if (!shape) return apiError(400, "BAD_REQUEST", "Unsupported asset");
    const pausedEntry = await liveTransferPausedEntry(shape.apiSymbol);
    if (pausedEntry) {
      return apiError(409, "TRANSFER_PAUSED", `${pausedEntry.name} transfers are currently paused by the issuer. Try again later.`);
    }
    return Response.json(
      await baseAssetQuote({
        userId: user.id,
        mode: parsed.data.mode,
        amount: parsed.data.amount,
        symbol: shape.symbol,
        decimals: shape.decimals,
        readBalance: async (address) =>
          (await readBaseCatalogStockBalances(address, [{ symbol: shape.symbol, contractAddress: shape.contractAddress as Address, decimals: shape.decimals }]))[shape.symbol] ?? 0,
      }),
    );
  }

  const primaryChain = primaryChainIdForMode(networkMode);
  const chain: CctpChainId = parsed.data.mode === "social" ? primaryChain : parsed.data.chain;
  const amountUnits = parsed.data.amount ? parseUsdc(parsed.data.amount) : 0n;

  const rateLimitedUser = await limitRequest(`quote-send:${user.id}`, 30);
  if (rateLimitedUser) return rateLimitedUser;
  const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode });
  const senderWallet =
    chain === primaryChain
      ? { id: wallet.circleWalletId, address: wallet.address }
      : await ensureCircleChainWallet(user.id, wallet.address, circleBlockchainForCctp(chain, networkMode), networkMode);
  if (!senderWallet) {
    return apiError(400, "BAD_REQUEST", "That chain is not available on this network");
  }

  let recipientAddress = parsed.data.to ?? null;
  if (parsed.data.mode === "fazer" && parsed.data.recipientUsername) {
    const recipientProfile = await getPublicProfileByUsername(db(), parsed.data.recipientUsername).catch(
      () => null,
    );
    if (recipientProfile) {
      const destW = await resolveUserChainWallet(db(), recipientProfile.userId, chain, networkMode).catch(() => null);
      recipientAddress = destW?.address ?? null;
    }
  }

  const quote = await evaluateSendQuote({
    userId: user.id,
    networkMode,
    mode: parsed.data.mode,
    chain,
    senderAddress: senderWallet.address,
    recipientAddress,
    inputAmountUnits: amountUnits,
  });

  return Response.json(sendQuoteResponse(quote));
}

export async function GET(request: Request) {
  return guarded("send/quote", () => handleGet(request));
}
