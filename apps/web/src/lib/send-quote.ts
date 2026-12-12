import { formatUnits, type Address } from "viem";
import { db } from "@/db/client";
import type { SendFeeMode } from "@/db/schema";
import { getArcDailyQuota } from "./arc-quota";
import { getBridgePolicySnapshot, resolveBridgeTreasuryAddress } from "./bridge-policy";
import {
  cctpChainsForMode,
  getBridgeRelayerAccount,
  readChainBalances,
  type CctpChainId,
} from "./cctp";
import {
  computeActionFeePolicy,
  estimateEvmActionGas,
  estimateSolanaActionGas,
  formatFeeUsdcExact,
  signActionQuoteToken,
} from "./gas-oracle";
import { isCdpSponsoredSend } from "./cdp-sponsored-send";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { checkRelayerHealth, type RelayerHealthStatus } from "./relayer-engine";
import { buildDummyGaslessSendCalldata } from "./usdc-auth";

/**
 * The quote shape a client receives: `relayerHealthStatus` carries raw bigint fields for
 * server-side preflight, so it stays server-side; JSON.stringify would throw on it. Reservation
 * always re-checks health inside its database critical section rather than trusting this snapshot.
 */
export function sendQuoteResponse(quote: SendQuoteResult): Omit<SendQuoteResult, "relayerHealthStatus"> {
  const rest = { ...quote };
  delete rest.relayerHealthStatus;
  return rest;
}

/** What users see when sending is blocked for infrastructure reasons: never names infra. */
export const SENDING_UNAVAILABLE_MESSAGE = "Sending is temporarily unavailable, try again shortly";

const loggedBlocks = new Map<string, number>();
function logRelayerBlockOnce(chain: string, reason: string | undefined) {
  const key = `${chain}:${reason ?? ""}`;
  const now = Date.now();
  if (now - (loggedBlocks.get(key) ?? 0) < 5 * 60_000) return;
  loggedBlocks.set(key, now);
  console.error("[send-quote] send blocked, relayer unavailable", { chain, reason });
}

export interface SendQuoteResult {
  chain: CctpChainId;
  mode: "crypto" | "fazer" | "social";
  feeMode: SendFeeMode;
  arcSponsoredFree: boolean;
  arcQuota: {
    used: number;
    limit: number;
    remaining: number;
    isFreeAvailable: boolean;
  };
  walletBalanceUnits: string;
  walletBalanceUsdc: string;
  inputAmountUnits: string;
  inputAmountUsdc: string;
  walletDebitUnits: string;
  walletDebitUsdc: string;
  recipientReceiveUnits: string;
  recipientReceiveUsdc: string;
  sourceGasFeeUnits: string;
  sourceGasFeeUsdc: string;
  platformFeeBps: number;
  platformFeeUnits: string;
  platformFeeUsdc: string;
  totalFeeUnits: string;
  totalFeeUsdc: string;
  maxInputAmountUnits: string;
  maxInputAmountUsdc: string;
  estimatedRelayerGasWei: string;
  needsSolanaRecipientAta: boolean;
  relayerHealthy: boolean;
  relayerHealthStatus?: RelayerHealthStatus;
  treasuryAddress: string | null;
  canExecute: boolean;
  blockCode?: string;
  blockMessage?: string;
  quoteToken?: string;
}

/**
 * Evaluates live pre-flight quote for P2P Sends (`crypto`, `fazer`, and `social` on Arc):
 * - Arc (`used < 50`): 100% Fazer-sponsored ($0 gas + 0% Fazer fee).
 * - Arc (`used >= 50`): 0% Fazer fee + exact Arc gas (~$0.004 USDC) dynamically added or deducted.
 * - Non-Arc (all 8 other chains): exact L2+L1 gas or Solana tx+ATA rent in USDC + 0.05% Fazer fee,
 *   dynamically added on top when balance allows, or deducted from amount when sending full balance.
 */
export async function evaluateSendQuote(params: {
  userId: string;
  mode: "crypto" | "fazer" | "social";
  chain: CctpChainId;
  senderAddress: string;
  recipientAddress?: string | null;
  inputAmountUnits: bigint;
  overrideArcFreeAvailable?: boolean;
  networkMode?: NetworkMode;
}): Promise<SendQuoteResult> {
  const networkMode = parseNetworkMode(params.networkMode);
  const cfg = cctpChainsForMode(networkMode)[params.chain];
  const actionKind = params.mode === "social" ? "escrow_send" : "send";

  const [liveBal, arcQuota, policySnapshot] = await Promise.all([
    readChainBalances(params.chain, params.senderAddress, networkMode),
    getArcDailyQuota(db(), params.userId, undefined, undefined, networkMode),
    getBridgePolicySnapshot(undefined, networkMode),
  ]);

  const arcFreeAvailable =
    params.overrideArcFreeAvailable !== undefined
      ? params.overrideArcFreeAvailable
      : arcQuota.isFreeAvailable;

  let sourceGasUsdcUnits = 0n;
  let estimatedRelayerGasWei = 0n;
  let needsSolanaRecipientAta = false;

  if (cfg.isSolana) {
    const solGas = await estimateSolanaActionGas({
      kind: "send",
      recipientAddress: params.recipientAddress,
      bufferPct: policySnapshot.settings.gasBufferPct,
      networkMode,
    });
    sourceGasUsdcUnits = solGas.usdcFeeUnits;
    estimatedRelayerGasWei = solGas.totalBufferedLamports;
    needsSolanaRecipientAta = solGas.needsRecipientAta;
  } else {
    const dummyFrom = (params.senderAddress ||
      getBridgeRelayerAccount(networkMode)?.address ||
      "0x0000000000000000000000000000000000000001") as Address;
    const dummyTo = (params.recipientAddress && params.recipientAddress.startsWith("0x")
      ? params.recipientAddress
      : "0x000000000000000000000000000000000000dEaD") as Address;
    const routerTarget = (cfg.gaslessRouter ?? cfg.usdcAddress) as Address;
    const calldata = buildDummyGaslessSendCalldata(
      dummyFrom,
      dummyTo,
      params.inputAmountUnits > 0n ? params.inputAmountUnits : 1_000_000n,
      5_000n,
    );
    const evmGas = await estimateEvmActionGas({
      chainId: params.chain,
      to: routerTarget,
      data: calldata,
      fallbackGasLimit: params.mode === "social" ? 260_000n : 210_000n,
      bufferPct: policySnapshot.settings.gasBufferPct,
      networkMode,
    });
    sourceGasUsdcUnits = evmGas.usdcFeeUnits;
    estimatedRelayerGasWei = evmGas.totalBufferedWei;
  }

  // Payment-link (social) sends never touch the bridge relayer: mainnet deposits go through the
  // sender's CDP smart account with paymaster-sponsored gas, testnet through Circle wallets. Only
  // the gasless-router sends (crypto, fazer) and bridge/gateway use executeEvmRelayerTx.
  // Mainnet payment-link gas is sponsored by Fazer's paymaster and is not recoverable on-chain
  // (the deposit fee is capped at 1% of the amount), so the quote charges only the platform fee.
  const mainnetSocialSponsored = params.mode === "social" && networkMode === "mainnet";
  // Base Mainnet crypto/fazer sends execute through the CDP smart account with a paymaster, so
  // they need neither the bridge relayer wallet nor a gasless router.
  const cdpSponsored = params.mode !== "social" && isCdpSponsoredSend(networkMode, params.chain);

  const relayerHealth =
    params.mode === "social" || cdpSponsored
      ? { healthy: true, reason: undefined }
      : await checkRelayerHealth(params.chain, estimatedRelayerGasWei, db(), networkMode);

  const policy = computeActionFeePolicy({
    action: actionKind,
    sourceChain: params.chain,
    inputAmountUnits: params.inputAmountUnits,
    walletBalanceUnits: liveBal.usdcUnits,
    sourceGasUsdcUnits: mainnetSocialSponsored ? 0n : sourceGasUsdcUnits,
    arcFreeSlotAvailable: arcFreeAvailable,
    networkMode,
  });

  const treasuryAddress = resolveBridgeTreasuryAddress(params.chain, policySnapshot.settings, networkMode);
  const treasuryMissing = policy.fazerTotalFeeUnits > 0n && cfg.isSolana && !treasuryAddress;
  const routerMissing = !cfg.isSolana && params.mode !== "social" && !cdpSponsored && !cfg.gaslessRouter;

  let canExecute = policy.canExecute && relayerHealth.healthy && !treasuryMissing && !routerMissing;
  let blockCode: string | undefined = policy.blockCode;
  let blockMessage: string | undefined = policy.blockMessage;

  if (!relayerHealth.healthy) {
    canExecute = false;
    blockCode = "SPONSOR_UNAVAILABLE";
    blockMessage = SENDING_UNAVAILABLE_MESSAGE;
    logRelayerBlockOnce(params.chain, relayerHealth.reason);
  } else if (treasuryMissing || routerMissing) {
    canExecute = false;
    blockCode = "SERVICE_UNAVAILABLE";
    blockMessage = SENDING_UNAVAILABLE_MESSAGE;
    logRelayerBlockOnce(params.chain, "router_not_configured");
  }

  let quoteToken: string | undefined;
  if (params.inputAmountUnits > 0n) {
    try {
      quoteToken = signActionQuoteToken({
        userId: params.userId,
        networkMode,
        action: actionKind,
        sourceChain: params.chain,
        destChain: params.chain,
        inputAmountUnits: policy.inputAmountUnits.toString(),
        walletDebitUnits: policy.walletDebitUnits.toString(),
        recipientReceiveUnits: policy.recipientReceiveUnits.toString(),
        fazerTotalFeeUnits: policy.fazerTotalFeeUnits.toString(),
        sourceGasFeeUnits: policy.sourceGasFeeUnits.toString(),
        destGasFeeUnits: "0",
        platformFeeUnits: policy.platformFeeUnits.toString(),
        feeMode: policy.feeMode,
      });
    } catch {
      quoteToken = undefined;
    }
  }

  return {
    chain: params.chain,
    mode: params.mode,
    feeMode: policy.feeMode,
    arcSponsoredFree: policy.arcSponsoredFree,
    arcQuota: {
      used: arcQuota.used,
      limit: arcQuota.limit,
      remaining: arcQuota.remaining,
      isFreeAvailable: arcFreeAvailable,
    },
    walletBalanceUnits: liveBal.usdcUnits.toString(),
    walletBalanceUsdc: formatUnits(liveBal.usdcUnits, 6),
    inputAmountUnits: policy.inputAmountUnits.toString(),
    inputAmountUsdc: formatUnits(policy.inputAmountUnits, 6),
    walletDebitUnits: policy.walletDebitUnits.toString(),
    walletDebitUsdc: formatUnits(policy.walletDebitUnits, 6),
    recipientReceiveUnits: policy.recipientReceiveUnits.toString(),
    recipientReceiveUsdc: formatUnits(policy.recipientReceiveUnits, 6),
    sourceGasFeeUnits: policy.sourceGasFeeUnits.toString(),
    sourceGasFeeUsdc: formatFeeUsdcExact(policy.sourceGasFeeUnits),
    platformFeeBps: policy.platformFeeBps,
    platformFeeUnits: policy.platformFeeUnits.toString(),
    platformFeeUsdc: formatFeeUsdcExact(policy.platformFeeUnits),
    totalFeeUnits: policy.fazerTotalFeeUnits.toString(),
    totalFeeUsdc: formatFeeUsdcExact(policy.fazerTotalFeeUnits),
    maxInputAmountUnits: policy.maxInputAmountUnits.toString(),
    maxInputAmountUsdc: formatUnits(policy.maxInputAmountUnits, 6),
    estimatedRelayerGasWei: estimatedRelayerGasWei.toString(),
    needsSolanaRecipientAta,
    relayerHealthy: relayerHealth.healthy,
    ...("balanceWei" in relayerHealth ? { relayerHealthStatus: relayerHealth } : {}),
    treasuryAddress,
    canExecute,
    ...(blockCode ? { blockCode } : {}),
    ...(blockMessage ? { blockMessage } : {}),
    ...(quoteToken ? { quoteToken } : {}),
  };
}
