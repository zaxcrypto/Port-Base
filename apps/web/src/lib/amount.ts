import type { z } from "zod";
import { usdcAmount, usdcBalance } from "./api/contract";
import { formatUsdc, parseUsdc } from "./chain";
import { fazerFee, FEE_BPS } from "./fees";

/**
 * Turns what someone typed into the exact decimal string the API takes ("12.5"), or null if it isn't
 * a USDC amount. Accepts a decimal comma ("12,5"), thousands separators ("1,000.50"), a leading or
 * trailing dot and leading zeros; never rounds, so more than 6 decimals is refused, not trimmed.
 */
export function normalizeAmount(raw: string): string | null {
  return normalize(raw, usdcAmount);
}

/** Like normalizeAmount, but zero is allowed: for limits rather than payments. */
export function normalizeBalance(raw: string): string | null {
  return normalize(raw, usdcBalance);
}

function normalize(raw: string, schema: z.ZodType<string>): string | null {
  let s = raw.trim();
  if (!s) return null;

  // Only remove separators after validating the entire grouping.
  if (/\s/.test(s)) {
    if (!/^\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d*)?$/.test(s)) return null;
    s = s.replace(/\s/g, "").replace(",", ".");
  }
  if (s.includes(",")) {
    // Reject ambiguous single-comma 3-digit inputs like "1,234" or "1,000" (European decimal vs US
    // thousands) so a user typing 1,234 meaning 1.234 never accidentally sends 1,000x more.
    if (/^[1-9]\d{0,2},\d{3}$/.test(s)) return null;
    if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/.test(s)) s = s.replace(/,/g, "");
    else if (/^\d*,\d+$/.test(s)) s = s.replace(",", ".");
    else return null;
  }

  if (s.startsWith(".")) s = `0${s}`;
  if (s.endsWith(".")) s = s.slice(0, -1);
  s = s.replace(/^0+(?=\d)/, "");

  return schema.safeParse(s).success ? s : null;
}

/** How a payment splits: the Fazer fee, and what the recipient gets. `amount` is the API's decimal string. */
export function feeSplit(amount: string): { fee: string; net: string } {
  const total = parseUsdc(amount);
  const fee = fazerFee(total);
  return { fee: formatUsdc(fee), net: formatUsdc(total - fee) };
}

/** What arrives for a payment: its amount less its fee, both the API's decimal strings, exactly. */
export function afterFee(amount: string, fee: string): string {
  return formatUsdc(parseUsdc(amount) - parseUsdc(fee));
}

/** Adds the API's decimal amounts exactly, in base units: "24.8" and "4.96" make "29.76". */
export function sumUsdc(amounts: string[]): string {
  return formatUsdc(amounts.reduce((total, amount) => total + parseUsdc(amount), 0n));
}

const display = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });

/**
 * A token amount as people read it: at least two decimals, and every digit the decimal
 * string actually carries (USDC strings never exceed 6, B20 stocks 8, ETH 18 - a fixed
 * 6-digit cap would round a stock's real precision away). For text only, never math.
 */
export function showUsdc(amount: string): string {
  const fracLen = amount.split(".")[1]?.length ?? 0;
  const formatter = fracLen <= 6 ? display : new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: Math.min(fracLen, 18),
  });
  // Pass decimal strings directly to Intl so Number cannot discard base units.
  if (/^-?\d+(?:\.\d+)?$/.test(amount)) return formatter.format(amount as `${number}`);
  return formatter.format(Number(amount));
}

/** The fee rate for labels, from FEE_BPS: "0.8%". */
export const FEE_RATE = `${Number(FEE_BPS) / 100}%`;

/**
 * Decimal-agnostic exact subtraction of two display strings in the same units:
 * "1.5" - "0.00000025" = "1.49999975". Scales both to whichever carries more decimals, so
 * 8-decimal stock and 18-decimal ETH amounts keep their precision where parseUsdc-style
 * 6-decimal math would truncate them. Floors at zero: a fee never exceeds its amount.
 */
export function subtractDisplayAmounts(amount: string, fee: string): string {
  const fracLen = (s: string) => s.split(".")[1]?.length ?? 0;
  const scale = Math.max(fracLen(amount), fracLen(fee));
  const toScaled = (s: string): bigint => {
    const [whole, frac = ""] = s.split(".");
    return BigInt(whole || "0") * 10n ** BigInt(scale) + BigInt((frac + "0".repeat(scale)).slice(0, scale) || "0");
  };
  const net = toScaled(amount) - toScaled(fee);
  if (net <= 0n) return "0";
  const str = net.toString().padStart(scale + 1, "0");
  const whole = str.slice(0, str.length - scale) || "0";
  if (scale === 0) return whole;
  const frac = str.slice(-scale).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
