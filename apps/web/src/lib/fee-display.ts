import { fazerSendFeeBps } from "./fees";
import type { NetworkMode } from "./network-mode";

/** "0.05%" for 5 bps, "0.5%" for 50 bps: exact, no float drift. */
export function formatFeePercent(bps: number): string {
  const hundredths = Math.round(bps); // 1 bps = 0.01%
  const whole = Math.floor(hundredths / 100);
  const frac = String(hundredths % 100).padStart(2, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""}%`;
}

export interface FazerFeeDisplayInput {
  platformFeeBps?: number;
  platformFeeUsdc: string;
  feeMode: "sponsored" | "added_on_top" | "deducted_from_amount";
}

/**
 * What the Fazer Fee row shows. `free` is true only when the rate is 0 bps (Arc / testnet): a
 * mainnet quote carries a positive rate, so it never reads "Free", even for a dust amount whose
 * floored fee is 0.
 */
export function fazerFeeDisplay(q: FazerFeeDisplayInput | null, symbol = "USDC"): { free: boolean; text: string; percent: string | null } {
  if (!q || !q.platformFeeBps || q.platformFeeBps <= 0) {
    return { free: true, text: q?.feeMode === "sponsored" || !q ? "Free · Sponsored" : "Free · 0%", percent: null };
  }
  const percent = formatFeePercent(q.platformFeeBps);
  const how = q.feeMode === "deducted_from_amount" ? "deducted" : "added on top";
  return { free: false, text: `${q.platformFeeUsdc} ${symbol} (${percent} · ${how})`, percent };
}

/** True when the network (gas) row is free: sponsored, or no gas is recovered. */
export function networkFeeIsFree(q: { feeMode: string; sourceGasFeeUnits: string } | null): boolean {
  return !q || q.feeMode === "sponsored" || BigInt(q.sourceGasFeeUnits || "0") === 0n;
}

/**
 * Network and Fazer fee labels for a verification intent. Mainnet intents carry only the Fazer
 * platform fee (gas is sponsored); testnet keeps the legacy single combined fee.
 */
export function intentFeeLabels(
  intent: { asset: string; quotedFeeUnits: string; quotedSponsored: boolean },
  networkMode: NetworkMode,
  decimals: number,
): { network: string; fazer: string } {
  const units = BigInt(intent.quotedFeeUnits);
  const exact = formatFeeUnitsExact(units, decimals);
  if (networkMode === "mainnet") {
    const bps = Number(fazerSendFeeBps("mainnet"));
    return { network: "Base network gas", fazer: `${exact} ${intent.asset} (${formatFeePercent(bps)})` };
  }
  return {
    network: intent.quotedSponsored && units === 0n ? "Free · Sponsored" : `${exact} ${intent.asset}`,
    fazer: intent.quotedSponsored ? "Free · Sponsored" : "Free · 0%",
  };
}

/**
 * The claim receipt's Fazer fee row: on testnet it stays sponsored; on mainnet it shows the exact
 * fee in the payment token plus its rate, e.g. "0.000025 USDC (0.05%)".
 */
export function claimFeeDisplay(
  input: { feeUsdc: string; feeBps: number; networkMode: NetworkMode },
  symbol = "USDC",
): { free: boolean; text: string; percent: string | null } {
  if (input.networkMode === "testnet" || input.feeBps <= 0) {
    return { free: true, text: input.networkMode === "testnet" ? "Free · Sponsored" : "Free · 0%", percent: null };
  }
  const percent = formatFeePercent(input.feeBps);
  return { free: false, text: `${input.feeUsdc} ${symbol} (${percent})`, percent };
}

/**
 * The network fee row for a Base mainnet claim: the real ETH the claim transaction cost, from the
 * receipt's gasUsed * effectiveGasPrice plus L1 fee. Sub-micro amounts show "<0.000001 ETH"; with
 * no receipt the row falls back to "Base network gas".
 */
export function formatBaseGasFeeEth(gasWei: bigint): string {
  if (gasWei <= 0n) return "Base network gas";
  if (gasWei < 1_000_000_000_000n) return "<0.000001 ETH";
  const microEth = gasWei / 1_000_000_000_000n;
  const whole = microEth / 1_000_000n;
  const frac = String(microEth % 1_000_000n).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac} ETH`;
}

/** Exact decimal string for base units, trailing zeros trimmed to at least two decimals. */
export function formatFeeUnitsExact(units: bigint, decimals: number): string {
  const s = units.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac}`;
}

/**
 * The authoritative fee breakdown of a completed send, derived exactly from the typed amount and
 * the stored deposit total - never from a possibly-stale client quote. Field names mirror the send
 * quote so the receipt can treat them interchangeably. `platformFeeBps` is the send-fee rate, so a
 * mainnet receipt never reads "Free" even when a dust amount floors the fee itself to zero.
 *
 * The derivations are exact: in added-on-top mode total = typed + fees, so total > typed; in
 * deducted mode total = typed. The recipient's units are total - sendFee - gas in both modes.
 * Testnet is sponsored precisely when neither the send fee nor Arc gas recovery applied.
 */
export function sendReceiptFees(input: {
  typedUnits: bigint;
  totalUnits: bigint;
  extraGasFeeUnits?: bigint;
  decimals: number;
  networkMode: NetworkMode;
}): {
  feeMode: "sponsored" | "added_on_top" | "deducted_from_amount";
  platformFeeBps: number;
  platformFeeUsdc: string;
  recipientReceiveUsdc: string;
  walletDebitUsdc: string;
  totalFeeUsdc: string;
  sourceGasFeeUsdc: string;
  sourceGasFeeUnits: string;
} {
  const gas = input.extraGasFeeUnits ?? 0n;
  const bps = Number(fazerSendFeeBps(input.networkMode));
  const sendFeeUnits = input.typedUnits > 0n && bps > 0 ? (input.typedUnits * BigInt(bps)) / 10_000n : 0n;
  const sponsored = input.networkMode === "testnet" && gas === 0n && sendFeeUnits === 0n;
  const feeMode = sponsored ? "sponsored" : input.totalUnits > input.typedUnits ? "added_on_top" : "deducted_from_amount";
  const receiveUnits = input.totalUnits - sendFeeUnits - gas;
  const fmt = (u: bigint) => formatFeeUnitsExact(u, input.decimals);
  return {
    feeMode,
    platformFeeBps: bps,
    platformFeeUsdc: fmt(sendFeeUnits),
    recipientReceiveUsdc: fmt(receiveUnits),
    walletDebitUsdc: fmt(input.totalUnits),
    totalFeeUsdc: fmt(sendFeeUnits + gas),
    sourceGasFeeUsdc: fmt(gas),
    sourceGasFeeUnits: gas.toString(),
  };
}
