import { explorerTxUrl, type CctpChainId } from "./cctp-chains";
import type { NetworkMode } from "./network-mode";

const USDC_BASE_UNITS = 1_000_000n;

export function formatUsdcUnits(input: bigint | string | number): string {
  const units = typeof input === "bigint" ? input : BigInt(input);
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const whole = absolute / USDC_BASE_UNITS;
  const fraction = absolute % USDC_BASE_UNITS;
  const sign = negative ? "-" : "";
  if (fraction === 0n) return `${sign}${whole.toString()}`;
  const decimals = fraction.toString().padStart(6, "0").replace(/0+$/, "");
  return `${sign}${whole.toString()}.${decimals}`;
}

export type BridgeTransferStatus = "burned" | "minted" | "failed";

export interface BridgeTransferHistoryRow {
  id: string;
  burnTxHash: string;
  sourceChain: string;
  destChain: string;
  amountUnits: bigint;
  recipient: string;
  isManualClaim: boolean;
  forwarded: boolean;
  status: BridgeTransferStatus;
  mintTxHash: string | null;
  errorMessage: string | null;
  feeUnits: bigint;
  gasFeeUnits: bigint;
  platformFeeUnits: bigint;
  forwardMaxFeeUnits?: bigint;
  mintAttempts?: number;
  createdAt: Date;
}

export interface UserBridgeTransfer {
  id: string;
  burnTxHash: string;
  sourceChain: CctpChainId;
  destChain: CctpChainId;
  amountUsdc: string;
  feeUsdc: string;
  networkFeeUsdc: string;
  fazerFeeUsdc: string;
  recipient: string;
  isManualClaim: boolean;
  forwarded: boolean;
  status: BridgeTransferStatus;
  displayStatus: BridgeHistoryDisplayStatus;
  mintTxHash: string | null;
  burnExplorerUrl: string | null;
  mintExplorerUrl: string | null;
  errorMessage: string | null;
  networkMode: NetworkMode;
  createdAt: string;
}

/** Serializes exact integer USDC units without rounding away the 6-decimal precision. */
export function serializeBridgeTransferForHistory(
  transfer: BridgeTransferHistoryRow,
  networkMode: NetworkMode,
): UserBridgeTransfer {
  const sourceChain = transfer.sourceChain as CctpChainId;
  const destChain = transfer.destChain as CctpChainId;
  const burnPending = transfer.burnTxHash.startsWith("pending:");
  const forwardFeeUnits = transfer.forwarded ? (transfer.forwardMaxFeeUnits ?? 0n) : 0n;
  const networkFeeUnits = transfer.gasFeeUnits + forwardFeeUnits;
  const totalFeeUnits = transfer.feeUnits + forwardFeeUnits;

  return {
    id: transfer.id,
    burnTxHash: transfer.burnTxHash,
    sourceChain,
    destChain,
    amountUsdc: formatUsdcUnits(transfer.amountUnits),
    feeUsdc: formatUsdcUnits(totalFeeUnits),
    networkFeeUsdc: formatUsdcUnits(networkFeeUnits),
    fazerFeeUsdc: formatUsdcUnits(transfer.platformFeeUnits),
    recipient: transfer.recipient,
    isManualClaim: transfer.isManualClaim,
    forwarded: transfer.forwarded,
    status: transfer.status,
    displayStatus: bridgeHistoryDisplayStatus(transfer),
    mintTxHash: transfer.mintTxHash,
    burnExplorerUrl: burnPending ? null : explorerTxUrl(sourceChain, transfer.burnTxHash, networkMode),
    mintExplorerUrl: transfer.mintTxHash ? explorerTxUrl(destChain, transfer.mintTxHash, networkMode) : null,
    errorMessage: transfer.errorMessage,
    networkMode,
    createdAt: transfer.createdAt.toISOString(),
  };
}

export type BridgeHistoryDisplayStatus = "burning" | "attesting" | "minting" | "completed" | "failed";

/** Best-effort user-facing phase derived from the persisted transfer state. */
export function bridgeHistoryDisplayStatus(transfer: {
  burnTxHash: string;
  status: BridgeTransferStatus;
  mintTxHash?: string | null;
  mintAttempts?: number;
}): BridgeHistoryDisplayStatus {
  if (transfer.status === "failed") return "failed";
  if (transfer.status === "minted") return "completed";
  if (transfer.burnTxHash.startsWith("pending:")) return "burning";
  if (transfer.mintTxHash || (transfer.mintAttempts ?? 0) > 0) return "minting";
  return "attesting";
}

export const BRIDGE_HISTORY_REFRESH_EVENT = "fazer:bridge-history-refresh";

export function emitBridgeHistoryRefresh(networkMode: NetworkMode): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(BRIDGE_HISTORY_REFRESH_EVENT, {
      detail: { networkMode },
    }),
  );
}

export function bridgeHistoryRefreshMode(event: Event): NetworkMode | null {
  const mode = (event as CustomEvent<{ networkMode?: unknown }>).detail?.networkMode;
  return mode === "mainnet" || mode === "testnet" ? mode : null;
}
