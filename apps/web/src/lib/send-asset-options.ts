import { formatUnits, zeroAddress, type Address } from "viem";
import { registryEntryBySymbol } from "./tokenized-stock-registry";

/**
 * A non-USDC asset a social payment can hold: native ETH (zero token address) or a live
 * B20 tokenized stock (contractAddress set; COIN and unlisted symbols are not live).
 */
export interface SendAsset {
  symbol: string;
  tokenAddress: Address;
  decimals: number;
}

/** Native ETH keeps a small reserve so a 100% send can never strand the wallet without gas. */
export const ETH_SEND_GAS_BUFFER = 0.00005;

/**
 * Resolves an uppercase asset symbol to its chain identity, or null for USDC-default and
 * unsupported symbols alike - callers treat null as "the USDC path" only after checking
 * the symbol was absent/USDC. ETH resolves to the zero address with 18 decimals; live
 * stocks resolve to their B20 contract and 8 decimals.
 */
export function sendAssetForSymbol(symbol: string | null | undefined): SendAsset | null {
  const sym = symbol?.trim().toUpperCase();
  if (!sym || sym === "USDC") return null;
  if (sym === "ETH") return { symbol: "ETH", tokenAddress: zeroAddress as Address, decimals: 18 };
  // Registry-driven: every live positive-supply B20 stock resolves, never just the seeds.
  const entry = registryEntryBySymbol(sym);
  return entry
    ? { symbol: sym, tokenAddress: entry.contractAddress as Address, decimals: entry.decimals }
    : null;
}

/** Whether a symbol is sendable at all (USDC, ETH, or a live B20 stock). */
export function isSendableSymbol(symbol: string | null | undefined): boolean {
  const sym = symbol?.trim().toUpperCase();
  return !sym || sym === "USDC" || sendAssetForSymbol(sym) !== null;
}

/** Base-unit decimals for a symbol: 6 for USDC, 18 for ETH, the stock's own decimals. */
export function sendAssetDecimals(symbol: string | null | undefined): number {
  return sendAssetForSymbol(symbol)?.decimals ?? 6;
}

/**
 * Floored base units for a fractional balance of an asset with `decimals` decimals.
 * Flooring guarantees the result never exceeds the true on-chain balance.
 */
export function assetBalanceUnits(balance: number, decimals: number): bigint {
  if (!Number.isFinite(balance) || balance <= 0) return 0n;
  return BigInt(Math.floor(balance * 10 ** decimals));
}

/**
 * Asset picker rows: only assets with a positive balance are sendable, except that USDC
 * always stays selectable when every asset sits at zero (the overlay must still offer the
 * default rather than an empty picker).
 */
export function heldAssetOptions<T extends { symbol: string; balance: number }>(options: readonly T[]): T[] {
  const held = options.filter((option) => option.balance > 0);
  if (held.length > 0) return held;
  return options.filter((option) => option.symbol === "USDC");
}

/**
 * Percentage preset for an asset with `decimals` base units: exact floored integer math,
 * formatted in the asset's own decimals with trailing zeros trimmed - never rounds up and
 * never emits scientific notation. `decimals` of 6 matches the legacy USDC behaviour
 * (25/50/75 floored to cents, 100 exact).
 */
export function presetAmountForDecimals(units: bigint, pct: number, decimals: number): string {
  const u = units > 0n ? units : 0n;
  if (u <= 0n) return "0";

  const format = (value: bigint): string => {
    const raw = formatUnits(value, decimals);
    return raw.includes(".") ? raw.replace(/\.?0+$/, "") : raw;
  };

  if (pct >= 1) return format(u);

  const bps = BigInt(Math.round(pct * 10_000));
  const partUnits = (u * bps) / 10_000n;
  if (decimals === 6) {
    // Legacy USDC look: a clean 2-decimal floor for the fractional presets.
    const cents = partUnits / 10_000n;
    const whole = cents / 100n;
    const dec = (cents % 100n).toString().padStart(2, "0");
    return `${whole.toString()}.${dec}`;
  }
  // Other assets: floor the display to at most 8 decimals so the preset stays readable;
  // if that floors away a dust-sized part, fall back to the exact base-unit amount.
  const displayDecimals = Math.min(decimals, 8);
  const step = 10n ** BigInt(decimals - displayDecimals);
  const floored = partUnits - (partUnits % step);
  return floored > 0n ? format(floored) : format(partUnits);
}

/**
 * States for the balance slot inside a pay overlay (extension modal / focused-pay frame).
 * While the App Lock is engaged every live balance read is gated, so a "loading" slot would
 * sit on its skeleton forever - the overlay must show the locked state instead and wait for
 * the unlock event to re-arm the reads (event-driven, never polled).
 */
export type OverlayBalanceSlotState = "locked" | "loading" | "ready" | "failed" | "empty";

export function overlayBalanceSlotState(args: {
  /** App Lock engaged (shared client state, extension bootstrap push, or a server 423). */
  locked: boolean;
  /** Session resolved to signed-out; the overlay shows the sign-in path instead. */
  signedOut: boolean;
  /** Live wallet read status: "loading" | "ready" | "failed". */
  remoteStatus: string;
  /** A last-known-good bootstrap balance is already on screen. */
  hasCache: boolean;
}): OverlayBalanceSlotState {
  if (args.signedOut) return "empty";
  if (args.locked) return "locked";
  if (args.hasCache) return "ready";
  if (args.remoteStatus === "ready") return "ready";
  if (args.remoteStatus === "failed") return "failed";
  return "loading";
}
