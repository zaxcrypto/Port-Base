import { formatUnits } from "viem";
import { commaDecimal, formatUsdcCommas } from "./chain";

/**
 * One payment row's display asset: symbol and base-unit decimals. A NULL/omitted
 * tokenSymbol means USDC (the API contract for legacy rows) - a real non-USDC
 * symbol is never overwritten.
 */
export function paymentAsset(row: { tokenSymbol?: string | null; tokenDecimals?: number | null }): {
  symbol: string;
  decimals: number;
} {
  return { symbol: (row.tokenSymbol ?? "USDC").toUpperCase(), decimals: row.tokenDecimals ?? 6 };
}

/** A row amount in the payment token's own decimals, comma-formatted (USDC stays byte-identical). */
export function assetCommas(units: bigint, decimals: number | null | undefined): string {
  return (decimals ?? 6) === 6 ? formatUsdcCommas(units) : commaDecimal(formatUnits(units, decimals ?? 6));
}

/** The row's normalized symbol, for message builders that only need the ticker. */
export const rowSymbol = (row: { tokenSymbol?: string | null }): string => (row.tokenSymbol ?? "USDC").toUpperCase();
