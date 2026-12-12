import { tokenizedStockSeed } from "@/lib/tokenized-stocks";
import type { NotificationMetadataDto } from "@/lib/api/contract";

const SYMBOL_PATTERN = /^[A-Z0-9]{2,12}$/;
const AMOUNT = String.raw`[0-9][0-9,]*(?:\.[0-9]+)?`;
const SWAP_BODY_PATTERN = new RegExp(
  `\\b(${AMOUNT})\\s+([A-Z0-9]{2,12})\\s*(?:->|→)\\s*(${AMOUNT})\\s+([A-Z0-9]{2,12})\\b`,
);

export type SwapPair = { from: string; to: string };

function metadataSymbol(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim().toUpperCase();
  return SYMBOL_PATTERN.test(clean) ? clean : null;
}

/**
 * Resolves the swapped asset pair for a "Swap Completed" notification: the explicit
 * metadata symbols win (new writes carry them), while rows stored before metadata
 * existed are recovered from the `0.002367 MCD -> 0.666375 USDC on Base` body text.
 * Anything that is not recognisably a swap returns null so generic icons keep applying.
 */
export function swapPairFromNotification(input: {
  title?: string | null;
  body?: string | null;
  metadata?: Pick<NotificationMetadataDto, "fromSymbol" | "toSymbol"> | null;
}): SwapPair | null {
  const fromMeta = metadataSymbol(input.metadata?.fromSymbol);
  const toMeta = metadataSymbol(input.metadata?.toSymbol);
  if (fromMeta && toMeta) return { from: fromMeta, to: toMeta };

  const body = input.body ?? "";
  const match = SWAP_BODY_PATTERN.exec(body);
  if (!match) return null;
  // Only a body carrying the strict swap shape (or explicit metadata above) yields a
  // pair; a "Swap Completed" title alone never guesses symbols.
  return { from: match[2], to: match[4] };
}

/**
 * Logo for a swap leg. Unknown symbols return null - never the USDC logo - so an
 * unrecognised asset can never be mislabelled (unlike claimAssetIcon's fallback).
 */
export function swapAssetIcon(symbol: string): string | null {
  const clean = symbol.trim().toUpperCase();
  if (clean === "USDC") return "/brand/usdc-token.svg";
  if (clean === "ETH") return "/tokens/eth.svg";
  return tokenizedStockSeed(clean)?.icon ?? null;
}
