import type { SwapAsset } from "@/lib/swap";
import { assetVisibilityKeyForAsset } from "@/lib/asset-visibility";
import { bareTickerOf } from "@/lib/tokenized-stock-catalog";

/**
 * Swap asset picker filtering and ordering, pure so it is fully unit-testable:
 * Manage Assets visibility first (held balances and USDC can never be hidden), then the
 * search query, then balance-first ordering so the assets a user actually owns float up.
 */
export function filterAndSortSwapAssets(
  assets: SwapAsset[],
  opts: {
    isVisible: (visibilityKey: string, defaultEnabled?: boolean) => boolean;
    defaultEnabledBySymbol: ReadonlyMap<string, boolean>;
    query?: string;
  },
): SwapAsset[] {
  const query = opts.query?.trim().toLowerCase() ?? "";
  const filtered = assets.filter((asset) => {
    const held = asset.balance > 0;
    const sym = asset.symbol.toUpperCase();
    const isCore = sym === "USDC" || sym === "ETH";
    if (!isCore && !held) {
      const key = assetVisibilityKeyForAsset(asset.symbol);
      const defaultEnabled = opts.defaultEnabledBySymbol.get(sym) ?? true;
      if (!opts.isVisible(key, defaultEnabled)) return false;
    }
    if (!query) return true;
    const haystack = `${bareTickerOf(asset.symbol)} ${asset.symbol} ${asset.name}`.toLowerCase();
    return haystack.includes(query);
  });
  const emptyRank = (symbol: string): number => {
    const upper = symbol.toUpperCase();
    if (upper === "USDC") return 0;
    if (upper === "ETH") return 1;
    return 2;
  };
  return filtered.slice().sort((a, b) => {
    const aHeld = a.balance > 0;
    const bHeld = b.balance > 0;
    if (aHeld !== bHeld) return aHeld ? -1 : 1;
    if (aHeld && bHeld) {
      const byUsd = b.balance * b.price - a.balance * a.price;
      if (byUsd !== 0) return byUsd;
      const byBalance = b.balance - a.balance;
      if (byBalance !== 0) return byBalance;
    }
    const rankDiff = emptyRank(a.symbol) - emptyRank(b.symbol);
    if (rankDiff !== 0) return rankDiff;
    return bareTickerOf(a.symbol).localeCompare(bareTickerOf(b.symbol));
  });
}
