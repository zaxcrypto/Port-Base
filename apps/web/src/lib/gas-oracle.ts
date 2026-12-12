import { createHmac, timingSafeEqual } from "node:crypto";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { formatUnits, parseAbi, serializeTransaction, type Address, type Hex } from "viem";
import type { SendFeeMode } from "@/db/schema";
import {
  cctpChainsForMode,
  cctpPublicClient,
  getBridgeRelayerAccount,
  getGasUsdPrices,
  type CctpChainId,
} from "./cctp";
import { claimLinkSecret } from "./env";
import { fazerSendFeeBps } from "./fees";
import { solanaConnection, solanaUsdcMintForMode } from "./solana-cctp";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { retryTransient } from "./upstream";

/** Canonical OP Stack GasPriceOracle predeploy on Base, OP Mainnet/Sepolia, and Unichain. */
export const OP_STACK_GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F" as const satisfies Address;

const OP_STACK_CHAINS = new Set<CctpChainId>(["base", "optimism", "unichain"]);

const opGasOracleAbi = parseAbi([
  "function getL1Fee(bytes memory _data) external view returns (uint256)",
]);

/** CCTP V2 Solana `MessageSent` event account size (~450-528 bytes: discriminator + rent_payer + created_at + vec len + V2 burn message). */
export const SOLANA_CCTP_MESSAGE_SENT_SPACE = 528;
/** SPL Associated Token Account size (165 bytes). */
export const SOLANA_ATA_SPACE = 165;
/** CCTP V2 Solana `UsedNonce` PDA account size (~90 bytes). */
export const SOLANA_CCTP_USED_NONCE_SPACE = 90;

export const FAZER_NON_ARC_FEE_BPS = 5n; // 0.05%
export const DEFAULT_QUOTE_TTL_MS = 180_000;
export const DEFAULT_GAS_BUFFER_PCT = 20;

/** Max absolute fee increase ($0.05 USDC = 50,000 micro-USDC) auto-accepted when an aged quote is refreshed. */
export const QUOTE_AUTO_ACCEPT_MAX_DELTA_UNITS = 50_000n;
/** Max relative fee increase (10% = 1,000 bps) auto-accepted when an aged quote is refreshed. */
export const QUOTE_AUTO_ACCEPT_MAX_DELTA_BPS = 1_000n;

/**
 * Returns true if a refreshed live network fee is lower, equal, or within safe auto-accept
 * tolerance (`<= $0.05` USD OR `<= 10%` higher than the user's quoted fee). Returns false only
 * when the live fee spiked BOTH `> $0.05` AND `> 10%` above the quoted fee.
 */
export function isQuoteSpikeWithinTolerance(quotedFeeUnits: bigint, liveFeeUnits: bigint): boolean {
  if (liveFeeUnits <= quotedFeeUnits) return true;
  const delta = liveFeeUnits - quotedFeeUnits;
  if (delta <= QUOTE_AUTO_ACCEPT_MAX_DELTA_UNITS) return true;
  if (quotedFeeUnits > 0n && delta * 10_000n <= quotedFeeUnits * QUOTE_AUTO_ACCEPT_MAX_DELTA_BPS) {
    return true;
  }
  return false;
}

/** Minimum non-zero gas recovery in USDC base units ($0.001) so sub-cent chain gas never rounds down to 0. */
export const MIN_NON_ZERO_GAS_FEE_UNITS = 1_000n;

export interface EvmGasCostEstimate {
  chainId: CctpChainId;
  gasLimit: bigint;
  gasPriceWei: bigint;
  l2ExecutionWei: bigint;
  l1DataFeeWei: bigint;
  /** Buffered total native cost in wei (`(l2ExecutionWei + l1DataFeeWei) * (100 + bufferPct) / 100`). */
  totalBufferedWei: bigint;
  nativeUsdPrice: number;
  /** Buffered cost converted to 6-decimal USDC base units (rounded up). */
  usdcFeeUnits: bigint;
}

/** Converts native wei (18 decimals) or Solana lamports (9 decimals) into rounded-up 6-decimal USDC units. */
export function nativeUnitsToUsdcUnits(params: {
  rawNativeUnits: bigint;
  nativeDecimals: 9 | 18;
  usdPrice: number;
  bufferPct?: number;
}): bigint {
  const { rawNativeUnits, nativeDecimals, usdPrice, bufferPct = 0 } = params;
  if (rawNativeUnits <= 0n || usdPrice <= 0) return 0n;

  const bufferedNative =
    bufferPct > 0 ? (rawNativeUnits * BigInt(100 + bufferPct) + 99n) / 100n : rawNativeUnits;

  // Scale USD price to micro-USD integer (1e8 precision -> $0.00000001) to avoid float underflow on cheap tokens
  const priceScaled1e8 = BigInt(Math.max(1, Math.round(usdPrice * 1e8)));
  // Desired output is 6-dec USDC (`1e6`), so:
  // usdcUnits = ceil(bufferedNative * (priceScaled1e8 / 1e8) * 1e6 / 10^nativeDecimals)
  //           = ceil(bufferedNative * priceScaled1e8 / 10^(nativeDecimals + 2))
  const denom = 10n ** BigInt(nativeDecimals + 2);
  const roundedUp = (bufferedNative * priceScaled1e8 + denom - 1n) / denom;
  return roundedUp < MIN_NON_ZERO_GAS_FEE_UNITS ? MIN_NON_ZERO_GAS_FEE_UNITS : roundedUp;
}

/**
 * Estimates exact EVM native execution cost (L2 execution + OP Stack L1 blob/calldata fee) and converts
 * it to buffered 6-decimal USDC base units.
 */
export async function estimateEvmActionGas(params: {
  chainId: CctpChainId;
  to: Address;
  data: Hex;
  from?: Address;
  fallbackGasLimit: bigint;
  bufferPct?: number;
  networkMode?: NetworkMode;
}): Promise<EvmGasCostEstimate> {
  const mode = parseNetworkMode(params.networkMode);
  const cfg = cctpChainsForMode(mode)[params.chainId];
  if (cfg.isSolana || !cfg.chain) {
    throw new Error(`${params.chainId} is not an EVM chain`);
  }
  const client = cctpPublicClient(params.chainId, mode);
  const relayerAddr = params.from ?? getBridgeRelayerAccount(mode)?.address;
  const bufferPct = params.bufferPct ?? DEFAULT_GAS_BUFFER_PCT;

  const dummyUnsignedSerialized: Hex | null = OP_STACK_CHAINS.has(params.chainId)
    ? serializeTransaction({
        chainId: cfg.chain.id,
        type: "eip1559",
        to: params.to,
        data: params.data,
        gas: params.fallbackGasLimit,
        maxFeePerGas: 1_000_000_000n,
        maxPriorityFeePerGas: 100_000_000n,
        nonce: 1,
        value: 0n,
      })
    : null;

  const [gasLimit, rawGasPrice, l1DataFeeWei, prices] = await Promise.all([
    client
      .estimateGas({
        ...(relayerAddr ? { account: relayerAddr } : {}),
        to: params.to,
        data: params.data,
      })
      .catch(() => params.fallbackGasLimit),
    // eth_gasPrice has no chain-side fallback and OP-sepolia public RPCs flake on it often,
    // retry once, then estimate at 1 gwei (same ceiling the dummy tx serializes with) rather
    // than failing the whole bridge quote.
    retryTransient(() => client.getGasPrice()).catch(() => 1_000_000_000n),
    dummyUnsignedSerialized
      ? client
          .readContract({
            address: OP_STACK_GAS_PRICE_ORACLE,
            abi: opGasOracleAbi,
            functionName: "getL1Fee",
            args: [dummyUnsignedSerialized],
          })
          .catch(() => 0n)
      : Promise.resolve(0n),
    getGasUsdPrices(),
  ]);

  const gasPriceWei =
    params.chainId === "arc" && rawGasPrice < 25_000_000_000n ? 25_000_000_000n : rawGasPrice;
  const l2ExecutionWei = gasLimit * gasPriceWei;
  const rawTotalWei = l2ExecutionWei + l1DataFeeWei;
  const totalBufferedWei = (rawTotalWei * BigInt(100 + bufferPct) + 99n) / 100n;

  const nativeUsdPrice =
    params.chainId === "arc"
      ? 1
      : cfg.coingeckoId
        ? (prices[cfg.coingeckoId] ?? cfg.fallbackUsdPrice)
        : cfg.fallbackUsdPrice;

  const usdcFeeUnits = nativeUnitsToUsdcUnits({
    rawNativeUnits: rawTotalWei,
    nativeDecimals: 18,
    usdPrice: nativeUsdPrice,
    bufferPct,
  });

  return {
    chainId: params.chainId,
    gasLimit,
    gasPriceWei,
    l2ExecutionWei,
    l1DataFeeWei,
    totalBufferedWei,
    nativeUsdPrice,
    usdcFeeUnits,
  };
}

export interface SolanaGasCostEstimate {
  baseTxLamports: bigint;
  rentLamports: bigint;
  totalBufferedLamports: bigint;
  needsRecipientAta: boolean;
  solUsdPrice: number;
  usdcFeeUnits: bigint;
}

/**
 * Measures real Solana transaction + rent cost in lamports (never guessed):
 * - `send`: base signatures/priority fee + SPL ATA rent (165 bytes) ONLY when recipient has no USDC ATA yet.
 * - `bridge_burn`: base signatures/priority fee + CCTP V2 `MessageSent` event account rent (528 bytes) + optional treasury ATA check.
 * - `bridge_mint`: base signatures/priority fee + CCTP V2 `UsedNonce` PDA rent (90 bytes) + optional recipient ATA rent.
 */
export async function estimateSolanaActionGas(params: {
  kind: "send" | "bridge_burn" | "bridge_mint";
  recipientAddress?: string | null;
  bufferPct?: number;
  networkMode?: NetworkMode;
}): Promise<SolanaGasCostEstimate> {
  const mode = parseNetworkMode(params.networkMode);
  const conn = solanaConnection(mode);
  const usdcMint = solanaUsdcMintForMode(mode);
  const bufferPct = params.bufferPct ?? DEFAULT_GAS_BUFFER_PCT;

  let recipientAta: PublicKey | null = null;
  if (params.recipientAddress && (params.kind === "send" || params.kind === "bridge_mint")) {
    try {
      recipientAta = getAssociatedTokenAddressSync(
        usdcMint,
        new PublicKey(params.recipientAddress.trim()),
        true,
      );
    } catch {
      recipientAta = null;
    }
  }

  const [prices, ataRent, burnEventRent, usedNonceRent, ataInfo] = await Promise.all([
    getGasUsdPrices(),
    conn.getMinimumBalanceForRentExemption(SOLANA_ATA_SPACE).catch(() => 2_039_280),
    params.kind === "bridge_burn"
      ? conn.getMinimumBalanceForRentExemption(SOLANA_CCTP_MESSAGE_SENT_SPACE).catch(() => 4_565_760)
      : Promise.resolve(0),
    params.kind === "bridge_mint"
      ? conn.getMinimumBalanceForRentExemption(SOLANA_CCTP_USED_NONCE_SPACE).catch(() => 1_517_280)
      : Promise.resolve(0),
    recipientAta
      ? conn.getAccountInfo(recipientAta, "confirmed").catch(() => ({}))
      : Promise.resolve({}),
  ]);

  const needsRecipientAta = recipientAta !== null && ataInfo === null;
  const baseTxLamports = params.kind === "bridge_burn" ? 25_000n : 15_000n;

  let rentLamports = 0n;
  if (params.kind === "send") {
    rentLamports = needsRecipientAta ? BigInt(ataRent) : 0n;
  } else if (params.kind === "bridge_burn") {
    rentLamports = BigInt(burnEventRent);
  } else {
    rentLamports = BigInt(usedNonceRent) + (needsRecipientAta ? BigInt(ataRent) : 0n);
  }

  const rawTotalLamports = baseTxLamports + rentLamports;
  const totalBufferedLamports = (rawTotalLamports * BigInt(100 + bufferPct) + 99n) / 100n;
  const solUsdPrice = prices.solana ?? cctpChainsForMode(mode).solana.fallbackUsdPrice;
  const usdcFeeUnits = nativeUnitsToUsdcUnits({
    rawNativeUnits: rawTotalLamports,
    nativeDecimals: 9,
    usdPrice: solUsdPrice,
    bufferPct,
  });

  return {
    baseTxLamports,
    rentLamports,
    totalBufferedLamports,
    needsRecipientAta,
    solUsdPrice,
    usdcFeeUnits,
  };
}

export type QuoteActionKind =
  | "send"
  | "bridge"
  | "gateway_deposit"
  | "gateway_mint"
  | "escrow_send";

export interface ActionFeePolicyInput {
  action: QuoteActionKind;
  /** Send fee rates come from `fazerSendFeeBps(networkMode, chain)`; absent means mainnet. */
  networkMode?: NetworkMode;
  sourceChain: CctpChainId;
  destChain?: CctpChainId;
  /** User-entered amount in 6-decimal USDC base units. */
  inputAmountUnits: bigint;
  /** User's available USDC balance on `sourceChain` (or Gateway burnable balance for `gateway_mint`). */
  walletBalanceUnits: bigint;
  /** Estimated buffered source-chain gas/rent in USDC units. */
  sourceGasUsdcUnits: bigint;
  /** Estimated destination mint gas (when Fazer relayer mints) in USDC units. */
  destGasUsdcUnits?: bigint;
  /** Circle Forwarding Service + protocol fee ceiling in USDC units (deducted inside CCTP on mint). */
  circleNetworkFeeUnits?: bigint;
  /** Whether the user still has a free daily Arc slot (`used < 50`). */
  arcFreeSlotAvailable: boolean;
}

export interface ActionFeePolicyQuote {
  action: QuoteActionKind;
  sourceChain: CctpChainId;
  destChain: CctpChainId;
  feeMode: SendFeeMode;
  arcSponsoredFree: boolean;
  inputAmountUnits: bigint;
  walletDebitUnits: bigint;
  /** Amount burned on source (for bridge) or credited/sent before Circle's external protocol fee. */
  principalAfterFazerFeeUnits: bigint;
  recipientReceiveUnits: bigint;
  sourceGasFeeUnits: bigint;
  destGasFeeUnits: bigint;
  circleNetworkFeeUnits: bigint;
  platformFeeBps: number;
  platformFeeUnits: bigint;
  /** Total fee collected by Fazer (`sourceGasFeeUnits + destGasFeeUnits + platformFeeUnits`). */
  fazerTotalFeeUnits: bigint;
  /** Total difference between `walletDebitUnits` and `recipientReceiveUnits`. */
  combinedAllFeesUnits: bigint;
  /** Maximum amount the user can enter and still succeed with `walletBalanceUnits`. */
  maxInputAmountUnits: bigint;
  canExecute: boolean;
  blockCode?: "INSUFFICIENT_BALANCE" | "AMOUNT_BELOW_FEES";
  blockMessage?: string;
}

/**
 * Pure, deterministic implementation of Fazer's universal gas & fee rules across all 5 product flows:
 * 1. Pure Arc (`send`, `escrow_send`, `gateway_deposit` on Arc):
 *    - 0% Fazer fee; $0 gas up to 50/day (`arcFreeSlotAvailable`), exact Arc gas (~$0.004) on tx #51+.
 * 2. `Non-Arc -> Arc` Bridge:
 *    - Source gas recovered in USDC + $0 Arc dest gas + 0% Fazer fee (deducted from bridge amount).
 * 3. `Arc -> Non-Arc` Bridge:
 *    - $0 Arc source gas (within 50/day; exact Arc gas on #51+) + dest gas/Circle fee + 0.05% Fazer fee.
 * 4. `Non-Arc -> Non-Arc` Bridge:
 *    - Source gas + dest gas/Circle fee + 0.05% Fazer fee (deducted from bridge amount).
 * 5. Non-Arc `send` (Dynamic Fee Mode):
 *    - `sourceGas + 0.05% Fazer fee`: added ON TOP when `walletBalance >= amount + fees` so recipient gets
 *      exact `amount`; automatically deducted FROM `amount` when `amount <= walletBalance < amount + fees`!
 * 6. `gateway_deposit`: 0% Fazer fee everywhere; exact source gas recovered on non-Arc deposits.
 * 7. `gateway_mint`: 0% + $0 on Arc; 0.05% Fazer fee + dest gas on non-Arc destinations.
 */
export function computeActionFeePolicy(input: ActionFeePolicyInput): ActionFeePolicyQuote {
  const destChain = input.destChain ?? input.sourceChain;
  const circleFee = input.circleNetworkFeeUnits ?? 0n;

  // 1. Which legs incur gas recovery?
  const chargeSourceGas =
    input.action !== "gateway_mint" &&
    (input.sourceChain !== "arc" || !input.arcFreeSlotAvailable);
  const sourceGasFeeUnits = chargeSourceGas ? input.sourceGasUsdcUnits : 0n;

  const chargeDestGas =
    (input.action === "bridge" || input.action === "gateway_mint") &&
    destChain !== "arc" &&
    circleFee === 0n;
  const destGasFeeUnits = chargeDestGas ? (input.destGasUsdcUnits ?? 0n) : 0n;

  // 2. Which actions incur Fazer's 0.05% protocol fee?
  // - Pure Arc actions: 0%
  // - Non-Arc -> Arc bridge: 0%
  // - Gateway deposit: 0% (0.05% applies once on non-Arc Gateway mint/withdraw)
  // - Everything else involving a non-Arc chain: 0.05% (5 bps)
  let platformFeeBps = 0;
  if (input.action === "bridge") {
    platformFeeBps = destChain === "arc" ? 0 : Number(FAZER_NON_ARC_FEE_BPS);
  } else if (input.action === "gateway_deposit") {
    platformFeeBps = 0;
  } else if (input.action === "escrow_send") {
    platformFeeBps = Number(fazerSendFeeBps(input.networkMode ?? "mainnet", input.sourceChain));
  } else if (input.action === "gateway_mint") {
    platformFeeBps = destChain === "arc" ? 0 : Number(FAZER_NON_ARC_FEE_BPS);
  } else if (input.action === "send") {
    platformFeeBps = Number(fazerSendFeeBps(input.networkMode ?? "mainnet", input.sourceChain));
  }

  const platformFeeUnits =
    input.inputAmountUnits > 0n && platformFeeBps > 0
      ? (input.inputAmountUnits * BigInt(platformFeeBps)) / 10_000n
      : 0n;

  const fazerTotalFeeUnits = sourceGasFeeUnits + destGasFeeUnits + platformFeeUnits;
  const totalFixedGasAndCircle = sourceGasFeeUnits + destGasFeeUnits + circleFee;
  const maxInputAmountUnits =
    input.walletBalanceUnits > totalFixedGasAndCircle ? input.walletBalanceUnits : 0n;

  const arcSponsoredFree =
    (input.sourceChain === "arc" && input.arcFreeSlotAvailable && fazerTotalFeeUnits === 0n) ||
    (input.action === "gateway_mint" && destChain === "arc");

  // Dynamic Send Mode (`send` & `escrow_send` on tx #51+):
  // Add fees on top whenever walletBalance covers `amount + fazerTotalFeeUnits`;
  // otherwise deduct from `amount` if `amount <= walletBalance` and `amount > fazerTotalFeeUnits`.
  if (input.action === "send" || input.action === "escrow_send") {
    if (fazerTotalFeeUnits === 0n && platformFeeBps === 0) {
      const ok = input.inputAmountUnits > 0n && input.walletBalanceUnits >= input.inputAmountUnits;
      return {
        action: input.action,
        sourceChain: input.sourceChain,
        destChain,
        feeMode: "sponsored",
        arcSponsoredFree: true,
        inputAmountUnits: input.inputAmountUnits,
        walletDebitUnits: input.inputAmountUnits,
        principalAfterFazerFeeUnits: input.inputAmountUnits,
        recipientReceiveUnits: input.inputAmountUnits,
        sourceGasFeeUnits: 0n,
        destGasFeeUnits: 0n,
        circleNetworkFeeUnits: 0n,
        platformFeeBps,
        platformFeeUnits: 0n,
        fazerTotalFeeUnits: 0n,
        combinedAllFeesUnits: 0n,
        maxInputAmountUnits: input.walletBalanceUnits,
        canExecute: ok,
        ...(ok
          ? {}
          : {
              blockCode: "INSUFFICIENT_BALANCE" as const,
              blockMessage: "Insufficient USDC balance",
            }),
      };
    }

    const debitIfAddedOnTop = input.inputAmountUnits + fazerTotalFeeUnits;
    if (input.inputAmountUnits > 0n && input.walletBalanceUnits >= debitIfAddedOnTop) {
      return {
        action: input.action,
        sourceChain: input.sourceChain,
        destChain,
        feeMode: "added_on_top",
        arcSponsoredFree: false,
        inputAmountUnits: input.inputAmountUnits,
        walletDebitUnits: debitIfAddedOnTop,
        principalAfterFazerFeeUnits: input.inputAmountUnits,
        recipientReceiveUnits: input.inputAmountUnits,
        sourceGasFeeUnits,
        destGasFeeUnits,
        circleNetworkFeeUnits: 0n,
        platformFeeBps,
        platformFeeUnits,
        fazerTotalFeeUnits,
        combinedAllFeesUnits: fazerTotalFeeUnits,
        maxInputAmountUnits: input.walletBalanceUnits,
        canExecute: true,
      };
    }

    // Deduct from typed amount (e.g. user holds 10.00 USDC and sends 10.00 USDC)
    if (input.inputAmountUnits <= input.walletBalanceUnits) {
      if (input.inputAmountUnits <= fazerTotalFeeUnits) {
        const minNeeded = (Number(fazerTotalFeeUnits) / 1_000_000 + 0.01).toFixed(2);
        return {
          action: input.action,
          sourceChain: input.sourceChain,
          destChain,
          feeMode: "deducted_from_amount",
          arcSponsoredFree: false,
          inputAmountUnits: input.inputAmountUnits,
          walletDebitUnits: input.inputAmountUnits,
          principalAfterFazerFeeUnits: 0n,
          recipientReceiveUnits: 0n,
          sourceGasFeeUnits,
          destGasFeeUnits,
          circleNetworkFeeUnits: 0n,
          platformFeeBps,
          platformFeeUnits,
          fazerTotalFeeUnits,
          combinedAllFeesUnits: fazerTotalFeeUnits,
          maxInputAmountUnits,
          canExecute: false,
          blockCode: "AMOUNT_BELOW_FEES",
          blockMessage: `Amount must exceed $${minNeeded} USDC to cover network fees`,
        };
      }

      const netReceive = input.inputAmountUnits - fazerTotalFeeUnits;
      return {
        action: input.action,
        sourceChain: input.sourceChain,
        destChain,
        feeMode: "deducted_from_amount",
        arcSponsoredFree: false,
        inputAmountUnits: input.inputAmountUnits,
        walletDebitUnits: input.inputAmountUnits,
        principalAfterFazerFeeUnits: netReceive,
        recipientReceiveUnits: netReceive,
        sourceGasFeeUnits,
        destGasFeeUnits,
        circleNetworkFeeUnits: 0n,
        platformFeeBps,
        platformFeeUnits,
        fazerTotalFeeUnits,
        combinedAllFeesUnits: fazerTotalFeeUnits,
        maxInputAmountUnits,
        canExecute: input.inputAmountUnits > 0n,
      };
    }

    return {
      action: input.action,
      sourceChain: input.sourceChain,
      destChain,
      feeMode: "added_on_top",
      arcSponsoredFree: false,
      inputAmountUnits: input.inputAmountUnits,
      walletDebitUnits: debitIfAddedOnTop,
      principalAfterFazerFeeUnits: input.inputAmountUnits,
      recipientReceiveUnits: input.inputAmountUnits,
      sourceGasFeeUnits,
      destGasFeeUnits,
      circleNetworkFeeUnits: 0n,
      platformFeeBps,
      platformFeeUnits,
      fazerTotalFeeUnits,
      combinedAllFeesUnits: fazerTotalFeeUnits,
      maxInputAmountUnits,
      canExecute: false,
      blockCode: "INSUFFICIENT_BALANCE",
      blockMessage: "Insufficient USDC balance",
    };
  }

  // Deductive flows (`bridge`, `gateway_deposit`, `gateway_mint`):
  // Wallet debits `inputAmountUnits`; Fazer takes `fazerTotalFeeUnits`, and Circle takes `circleFee`.
  const combinedAllFeesUnits = fazerTotalFeeUnits + circleFee;
  const principalAfterFazerFeeUnits =
    input.inputAmountUnits > fazerTotalFeeUnits ? input.inputAmountUnits - fazerTotalFeeUnits : 0n;
  const recipientReceiveUnits =
    principalAfterFazerFeeUnits > circleFee ? principalAfterFazerFeeUnits - circleFee : 0n;

  if (input.inputAmountUnits > input.walletBalanceUnits) {
    return {
      action: input.action,
      sourceChain: input.sourceChain,
      destChain,
      feeMode: combinedAllFeesUnits === 0n ? "sponsored" : "deducted_from_amount",
      arcSponsoredFree,
      inputAmountUnits: input.inputAmountUnits,
      walletDebitUnits: input.inputAmountUnits,
      principalAfterFazerFeeUnits,
      recipientReceiveUnits,
      sourceGasFeeUnits,
      destGasFeeUnits,
      circleNetworkFeeUnits: circleFee,
      platformFeeBps,
      platformFeeUnits,
      fazerTotalFeeUnits,
      combinedAllFeesUnits,
      maxInputAmountUnits,
      canExecute: false,
      blockCode: "INSUFFICIENT_BALANCE",
      blockMessage: "Insufficient USDC balance",
    };
  }

  if (input.inputAmountUnits > 0n && recipientReceiveUnits <= 0n) {
    const minNeeded = (Number(combinedAllFeesUnits) / 1_000_000 + 0.01).toFixed(2);
    return {
      action: input.action,
      sourceChain: input.sourceChain,
      destChain,
      feeMode: "deducted_from_amount",
      arcSponsoredFree: false,
      inputAmountUnits: input.inputAmountUnits,
      walletDebitUnits: input.inputAmountUnits,
      principalAfterFazerFeeUnits: 0n,
      recipientReceiveUnits: 0n,
      sourceGasFeeUnits,
      destGasFeeUnits,
      circleNetworkFeeUnits: circleFee,
      platformFeeBps,
      platformFeeUnits,
      fazerTotalFeeUnits,
      combinedAllFeesUnits,
      maxInputAmountUnits,
      canExecute: false,
      blockCode: "AMOUNT_BELOW_FEES",
      blockMessage: `Amount must exceed $${minNeeded} USDC to cover network fees`,
    };
  }

  return {
    action: input.action,
    sourceChain: input.sourceChain,
    destChain,
    feeMode: combinedAllFeesUnits === 0n ? "sponsored" : "deducted_from_amount",
    arcSponsoredFree,
    inputAmountUnits: input.inputAmountUnits,
    walletDebitUnits: input.inputAmountUnits,
    principalAfterFazerFeeUnits,
    recipientReceiveUnits,
    sourceGasFeeUnits,
    destGasFeeUnits,
    circleNetworkFeeUnits: circleFee,
    platformFeeBps,
    platformFeeUnits,
    fazerTotalFeeUnits,
    combinedAllFeesUnits,
    maxInputAmountUnits,
    canExecute: input.inputAmountUnits > 0n,
  };
}

export interface SignedQuoteTokenPayload {
  v: 1;
  userId: string;
  networkMode: NetworkMode;
  action: QuoteActionKind;
  sourceChain: CctpChainId;
  destChain: CctpChainId;
  inputAmountUnits: string;
  walletDebitUnits: string;
  recipientReceiveUnits: string;
  fazerTotalFeeUnits: string;
  sourceGasFeeUnits: string;
  destGasFeeUnits: string;
  platformFeeUnits: string;
  feeMode: SendFeeMode;
  forwarded?: boolean;
  fastTransferEnabled?: boolean;
  fastFeeUnits?: string;
  fastFeeBps?: number;
  solanaAtaMissing?: boolean;
  /** Bridge-only anti-replay bindings: fee-affecting claim mode and exact normalized recipient. */
  manualClaim?: boolean;
  recipient?: string;
  estimatedSourceGasWei?: string;
  estimatedDestGasWei?: string;
  exp: number;
}

function quoteSigningSecret(explicitSecret?: string): string {
  if (explicitSecret && explicitSecret.length >= 16) return explicitSecret;
  return claimLinkSecret();
}

/** Issues an HMAC-SHA256 signed quote token locking the exact fee breakdown shown to the user. */
export function signActionQuoteToken(
  payload: Omit<SignedQuoteTokenPayload, "v" | "exp"> & { exp?: number },
  options?: { ttlMs?: number; secret?: string; now?: number },
): string {
  const now = options?.now ?? Date.now();
  const full: SignedQuoteTokenPayload = {
    v: 1,
    ...payload,
    exp: payload.exp ?? now + (options?.ttlMs ?? DEFAULT_QUOTE_TTL_MS),
  };
  const body = Buffer.from(JSON.stringify(full), "utf8").toString("base64url");
  const sig = createHmac("sha256", `fazer-quote:v1:${quoteSigningSecret(options?.secret)}`)
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}

/**
 * Verifies an HMAC-signed quote token and ensures neither parameters nor expiration were tampered with.
 */
export function verifyActionQuoteToken(
  token: string,
  expected: {
    userId: string;
    networkMode?: NetworkMode;
    action: QuoteActionKind;
    sourceChain: CctpChainId;
    destChain: CctpChainId;
    inputAmountUnits: bigint;
  },
  options?: { secret?: string; now?: number },
):
  | { ok: true; payload: SignedQuoteTokenPayload }
  | {
      ok: false;
      code: "INVALID_QUOTE" | "QUOTE_EXPIRED";
      message: string;
      expiredPayload?: SignedQuoteTokenPayload;
      /** The total fee the user saw when the (now expired) quote was issued. */
      quotedFeeUnits?: bigint;
    } {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, code: "INVALID_QUOTE", message: "Invalid fee quote token" };
  }
  const [body, sig] = parts;
  const expectedSig = createHmac("sha256", `fazer-quote:v1:${quoteSigningSecret(options?.secret)}`)
    .update(body)
    .digest("base64url");

  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, code: "INVALID_QUOTE", message: "Invalid fee quote signature" };
  }

  let parsed: SignedQuoteTokenPayload;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SignedQuoteTokenPayload;
  } catch {
    return { ok: false, code: "INVALID_QUOTE", message: "Malformed fee quote payload" };
  }

  const now = options?.now ?? Date.now();
  if (parsed.v !== 1 || typeof parsed.exp !== "number") {
    return { ok: false, code: "INVALID_QUOTE", message: "Malformed fee quote payload" };
  }
  if (
    parsed.userId !== expected.userId ||
    parsed.networkMode !== parseNetworkMode(expected.networkMode) ||
    parsed.action !== expected.action ||
    parsed.sourceChain !== expected.sourceChain ||
    parsed.destChain !== expected.destChain ||
    parsed.inputAmountUnits !== expected.inputAmountUnits.toString()
  ) {
    return { ok: false, code: "INVALID_QUOTE", message: "Fee quote does not match transfer parameters" };
  }
  if (now > parsed.exp) {
    let quotedFeeUnits: bigint | undefined;
    try {
      quotedFeeUnits = BigInt(parsed.fazerTotalFeeUnits);
    } catch {
      quotedFeeUnits = undefined;
    }
    return {
      ok: false,
      code: "QUOTE_EXPIRED",
      message: "Network fee quote expired, refreshed automatically. Please confirm again",
      expiredPayload: parsed,
      quotedFeeUnits,
    };
  }
  return { ok: true, payload: parsed };
}

/**Formats 6-decimal USDC units as a clean string (`0.00` for zero, up to 4-6 decimals for sub-cent gas).*/
export function formatFeeUsdcDisplay(units: bigint): string {
  if (units <= 0n) return "0.00";
  const str = formatUnits(units, 6);
  const num = Number(str);
  if (num >= 0.01) return num.toFixed(2);
  if (num >= 0.001) return num.toFixed(3);
  return num.toFixed(4);
}

/**
 * Exact 6-decimal USDC string for fees that must add up to the wallet debit: no rounding, trailing
 * zeros trimmed down to two decimals (`0.00`, `0.003`, `0.002592`, `0.000025`).
 */
export function formatFeeUsdcExact(units: bigint): string {
  const str = formatUnits(units < 0n ? 0n : units, 6);
  const [whole, frac = ""] = str.split(".");
  return `${whole}.${frac.replace(/0+$/, "").padEnd(2, "0")}`;
}
