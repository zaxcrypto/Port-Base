import generatedIconMap from "@/lib/generated/tokenized-stock-icons.json";
import { tokenizedStockSeed } from "@/lib/tokenized-stocks";

/**
 * Synchronous local icon resolution for any live B20 tokenized stock, safe for client and
 * server use. The generated map is written by scripts/sync-tokenized-stocks.mjs alongside the
 * catalog snapshot and covers every positive-supply asset in both symbol forms (canonical
 * `TSLAc` and bare `TSLA`). Seeds fill the gap only for a fresh clone before the first sync.
 * Unknown symbols return null - callers render a neutral monogram, never a wrong logo.
 */

const ICON_MAP: Record<string, string> = generatedIconMap as Record<string, string>;

export function tokenizedStockIcon(symbol: string | null | undefined): string | null {
  const clean = (symbol ?? "").trim().toUpperCase();
  if (!clean) return null;
  const hit = ICON_MAP[clean];
  if (hit) return hit;
  // Fresh-clone fallback: seeds cover the original brand icons before the first sync runs.
  return tokenizedStockSeed(clean)?.icon ?? null;
}
