import { parseUnits } from "viem";

/**
 * Parse a decimal asset amount into base units, but reject digits past the asset's precision.
 * viem's `parseUnits` silently ROUNDS excess decimals away, which turns a 19th ETH decimal into
 * an amount the user never typed (and could sign or approve). Any format parseUnits accepts is
 * accepted here; only excess precision is refused up front.
 */
export function parseAssetUnits(amount: string, decimals: number): bigint {
  if ((amount.split(".")[1] ?? "").length > decimals) {
    throw new Error(`Amount supports at most ${decimals} decimal places.`);
  }
  return parseUnits(amount, decimals);
}
