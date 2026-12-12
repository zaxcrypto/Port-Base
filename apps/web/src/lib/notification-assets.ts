import type { NotificationMetadataDto } from "./api/contract";

const SYMBOL_PATTERN = /^[A-Z0-9]{1,12}$/;

/**
 * Plain English event words that generic notification titles start with ("Deposit Received").
 * They are never asset tickers, but a case-insensitive title parse used to lift them into the
 * metadata of persisted rows ("DEPOSIT", rendered as the letters DEPO). They are denied both at
 * title-parse time and when explicit metadata is read, so already-poisoned rows heal too.
 */
const GENERIC_EVENT_WORDS = new Set(["DEPOSIT", "PAYMENT", "TRANSFER", "BRIDGE", "GATEWAY", "RECEIVED", "SENT"]);
const AMOUNT_SYMBOL_PATTERN = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*([A-Z0-9]{1,12})\b/g;

export type NotificationAssetInput = {
  title?: string | null;
  body?: string | null;
  metadata?: Pick<NotificationMetadataDto, "assetSymbol" | "amountUsdc" | "fromSymbol" | "toSymbol"> | null;
};

export function normalizeNotificationAssetSymbol(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim().toUpperCase();
  if (!SYMBOL_PATTERN.test(clean) || GENERIC_EVENT_WORDS.has(clean)) return null;
  return clean;
}

function amountSymbolPairs(body: string): Array<{ amount: string; symbol: string }> {
  return [...body.matchAll(AMOUNT_SYMBOL_PATTERN)].map((match) => ({
    amount: match[1]!,
    symbol: match[2]!.toUpperCase(),
  }));
}

function titleAssetSymbol(title: string): string | null {
  // Case-sensitive on purpose: real tickers are uppercase in copy, while generic sentence-case
  // titles ("Deposit Received") must never parse their first word as one.
  const received = /^\s*([A-Z0-9]{1,12})\s+Received\b/.exec(title);
  return normalizeNotificationAssetSymbol(received?.[1]);
}

/**
 * Resolves the chain a payment-like notification happened on. Explicit metadata wins;
 * legacy rows written before chain metadata existed are recovered from their "... on Base"
 * prose - the same parse the orb applies, so both surfaces badge the same rows.
 */
export function notificationChain(input: {
  body?: string | null;
  metadata?: Pick<NotificationMetadataDto, "chain" | "destChain" | "sourceChain"> | null;
}): string | null {
  const explicit = input.metadata?.destChain ?? input.metadata?.chain ?? null;
  if (explicit) return explicit;
  const match = (input.body ?? "").match(/\bon\s+([A-Za-z0-9 .-]+?)(?:\.|$)/i);
  return match?.[1] ?? null;
}

/**
 * Resolves the asset a payment-like notification is about. Explicit metadata wins;
 * legacy rows are recovered from their amount+symbol prose. Ambiguous multi-asset
 * copy (for example a swap) returns null rather than guessing USDC.
 */
export function notificationAssetSymbol(input: NotificationAssetInput): string | null {
  const explicit = normalizeNotificationAssetSymbol(input.metadata?.assetSymbol);
  if (explicit) return explicit;

  const title = input.title ?? "";
  const body = input.body ?? "";
  const titleSymbol = titleAssetSymbol(title);
  if (titleSymbol) return titleSymbol;

  const pairs = amountSymbolPairs(body);
  const unique = [...new Set(pairs.map((pair) => pair.symbol))];
  if (unique.length === 1) return unique[0]!;
  if (/\bUSDC\b/.test(title) || /\bUSDC\b/.test(body)) return "USDC";
  return null;
}

/** Compacts a decimal display string without rounding away stock/crypto precision. */
export function compactNotificationAmount(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/,/g, "").replace(/\s+[A-Z0-9]{1,12}\s*$/i, "").trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cleaned)) return cleaned || null;
  const [whole, fraction = ""] = cleaned.split(".");
  if (!fraction || /^0+$/.test(fraction)) return whole;
  return `${whole}.${fraction}`;
}

/** Resolves the single-asset amount for payment-like copy, never rounding or guessing swaps. */
export function notificationAssetAmount(input: NotificationAssetInput): string | null {
  const symbol = notificationAssetSymbol(input);
  const pairs = amountSymbolPairs(input.body ?? "");
  const matching = symbol ? pairs.find((pair) => pair.symbol === symbol) : null;
  if (matching) return compactNotificationAmount(matching.amount);
  if (pairs.length === 1) return compactNotificationAmount(pairs[0]!.amount);
  return compactNotificationAmount(input.metadata?.amountUsdc ?? null);
}

/** User-facing compact asset label. Unknown assets never borrow the USDC ticker. */
export function notificationAssetLabel(input: NotificationAssetInput): string | null {
  const amount = notificationAssetAmount(input);
  const symbol = notificationAssetSymbol(input);
  if (amount && symbol) return `${amount} ${symbol}`;
  if (amount) return amount;
  return symbol;
}
