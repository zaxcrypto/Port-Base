import { BASE_ETH_ADDRESS, BASE_USDC_ADDRESS } from "@/lib/swap";
import { catalogEntryFor } from "@/lib/tokenized-stock-catalog-server";
import { coinbaseTokenizedStocks, getCachedEthUsdPrice, tokenizedStockMarketPrices } from "@/lib/tokenized-stock-feed";
import { TOKENIZED_STOCK_SEEDS } from "@/lib/tokenized-stocks";

/**
 * Server-side swap asset metadata, catalog-driven (Phase 2): every live positive-supply B20
 * stock resolves here, never just the 12 legacy seeds. Because resolution runs through the
 * validated stored catalog, an impostor contract sharing only a ticker can never resolve - the
 * catalog itself is prefix-pinned (`0xb200...`) at sync time.
 *
 * `price` is the issuer NAV and stays null when the feed omits it - it is NEVER coerced to 0,
 * because most secondary stocks carry no NAV and a fabricated zero would corrupt every
 * price-dependent check downstream. Consumers must branch on null explicitly.
 */
export interface SwapAssetMeta {
  /** Bare display ticker (`TSLA`), matching the legacy seed-era shape. */
  symbol: string;
  name: string;
  /** Canonical ERC-20 contract, or null only for an asset with no live contract (never the case for catalog stocks). */
  address: string | null;
  decimals: number;
  /** Issuer NAV in USD, or null when the feed does not publish one. */
  price: number | null;
  icon: string;
}

export function swapAssetMeta(symbol: string): SwapAssetMeta | null {
  const clean = symbol.trim().toUpperCase();
  if (clean === "USDC") {
    return { symbol: "USDC", name: "USD Coin", address: BASE_USDC_ADDRESS, decimals: 6, price: 1, icon: "/brand/usdc-token.svg" };
  }
  if (clean === "ETH") {
    return { symbol: "ETH", name: "Ethereum", address: BASE_ETH_ADDRESS, decimals: 18, price: null, icon: "/tokens/eth.svg" };
  }
  const entry = catalogEntryFor(clean);
  if (!entry) return null;
  return {
    symbol: entry.bareSymbol,
    name: entry.name,
    address: entry.contractAddress,
    decimals: entry.decimals,
    price: entry.navPrice,
    icon: entry.localIcon ?? "",
  };
}

export function isSwapAssetSymbol(symbol: string): boolean {
  return Boolean(swapAssetMeta(symbol));
}

/** The validated catalog entry for a swappable stock, for pause/supply-aware gates. */
export function swapCatalogEntry(symbol: string) {
  const clean = symbol.trim().toUpperCase();
  if (clean === "USDC" || clean === "ETH") return null;
  return catalogEntryFor(clean);
}

/**
 * Live reference prices for the swap loss/safety math, one fetch for both legs. Both the feed
 * list and the market-price map are already cached/single-flight upstream, so this costs a
 * quote or execution path virtually nothing. A transient feed failure degrades to the stored
 * catalog NAV instead of failing the request - an unpriced asset stays null, never fabricated.
 */
export async function resolveLiveSwapReferencePrices(symbols: string[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  const needsEth = symbols.some((s) => s.trim().toUpperCase() === "ETH");
  const needsFeed = symbols.some((s) => {
    const upper = s.trim().toUpperCase();
    return upper !== "USDC" && upper !== "ETH";
  });
  let ethPrice: number | null = null;
  if (needsEth) {
    const spot = await getCachedEthUsdPrice().catch(() => null);
    ethPrice = typeof spot === "number" && Number.isFinite(spot) && spot > 0 ? spot : null;
  }
  let feedTokens: Awaited<ReturnType<typeof coinbaseTokenizedStocks>> = [];
  let marketPrices = new Map<string, number>();
  if (needsFeed) {
    try {
      feedTokens = await coinbaseTokenizedStocks();
      marketPrices = await tokenizedStockMarketPrices(TOKENIZED_STOCK_SEEDS, feedTokens);
    } catch {
      feedTokens = [];
      marketPrices = new Map();
    }
  }
  for (const raw of symbols) {
    const symbol = raw.trim().toUpperCase();
    if (symbol === "USDC") {
      out.set(symbol, 1);
      continue;
    }
    if (symbol === "ETH") {
      out.set(symbol, ethPrice);
      continue;
    }
    const entry = catalogEntryFor(symbol);
    if (!entry) {
      out.set(symbol, null);
      continue;
    }
    const apiToken = feedTokens.find((token) => token.symbol?.toUpperCase() === entry.symbol.toUpperCase());
    const liveFeedNav = apiToken && typeof apiToken.nav_price === "number" && apiToken.nav_price > 0 ? apiToken.nav_price : null;
    out.set(symbol, marketPrices.get(entry.bareSymbol) ?? liveFeedNav ?? entry.navPrice ?? null);
  }
  return out;
}
