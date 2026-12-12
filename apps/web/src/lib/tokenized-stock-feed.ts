import type { TokenizedStockAsset, TokenizedStockSeed } from "@/lib/tokenized-stocks";

export type CoinbaseTokenizedStock = {
  contract_address?: string;
  symbol?: string;
  name?: string;
  icon_url?: string;
  multiplier?: number;
  nav_price?: number;
  nav_price_updated_at?: string;
  decimals?: number;
};

const cache: { at: number; tokens: CoinbaseTokenizedStock[] } = { at: 0, tokens: [] };
let feedInFlight: Promise<CoinbaseTokenizedStock[]> | null = null;

const FEED_TTL_MS = 45_000;

async function fetchTokenizedStockFeed(): Promise<CoinbaseTokenizedStock[]> {
  try {
    const res = await fetch("https://api.coinbase.com/v1/tokenized-stocks?page_size=500", {
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(String(res.status));
    const json = await res.json() as { tokens?: CoinbaseTokenizedStock[] };
    cache.tokens = Array.isArray(json.tokens) ? json.tokens : [];
  } catch {
    // Deterministic local fallback keeps local mock mode offline-safe.
  }
  cache.at = Date.now();
  return cache.tokens;
}

function sharedFeedRefresh(): Promise<CoinbaseTokenizedStock[]> {
  if (!feedInFlight) {
    feedInFlight = fetchTokenizedStockFeed().finally(() => {
      feedInFlight = null;
    });
  }
  return feedInFlight;
}

/**
 * 45-second stale-while-revalidate price cache with single-flight dedupe: inside the TTL every
 * caller is served from memory (zero network), past it the stale answer returns immediately
 * while ONE background refresh is shared across every concurrent caller, and only a completely
 * cold cache ever awaits the network. 100K concurrent users can never stall on Coinbase latency
 * or fan out into parallel upstream fetches.
 */
export async function coinbaseTokenizedStocks(): Promise<CoinbaseTokenizedStock[]> {
  if (Date.now() - cache.at < FEED_TTL_MS) return cache.tokens;
  if (cache.tokens.length > 0) {
    void sharedFeedRefresh().catch(() => {});
    return cache.tokens;
  }
  return sharedFeedRefresh();
}

export function hydrateTokenizedStock(seed: TokenizedStockSeed, apiToken: CoinbaseTokenizedStock | undefined, balance: number): TokenizedStockAsset {
  const multiplier = typeof apiToken?.multiplier === "number" ? apiToken.multiplier : seed.multiplier;
  const navPrice = typeof apiToken?.nav_price === "number" ? apiToken.nav_price : null;
  const reference = navPrice ?? seed.fallbackPrice;
  const price = reference * (multiplier || 1);
  return {
    symbol: seed.symbol,
    apiSymbol: seed.apiSymbol,
    name: apiToken?.name ?? seed.name,
    contractAddress: apiToken?.contract_address ?? seed.contractAddress,
    icon: seed.icon,
    remoteIconUrl: apiToken?.icon_url ?? seed.remoteIconUrl,
    decimals: apiToken?.decimals ?? seed.decimals,
    multiplier,
    navPrice,
    price,
    priceUpdatedAt: apiToken?.nav_price_updated_at ?? null,
    balance,
    usdValue: balance * price,
    live: Boolean(apiToken),
  };
}

const ethPriceCache: { at: number; price: number } = { at: 0, price: 0 };
let ethPriceInFlight: Promise<number> | null = null;

const ETH_PRICE_FALLBACK = 2500;

async function fetchEthUsdPrice(): Promise<number> {
  try {
    const res = await fetch("https://api.coinbase.com/v2/prices/ETH-USD/spot", {
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(String(res.status));
    const json = (await res.json()) as { data?: { amount?: string } };
    const amount = Number(json.data?.amount);
    if (Number.isFinite(amount) && amount > 0) ethPriceCache.price = amount;
  } catch {
    // The last cached answer or the static fallback wins over a transient upstream failure.
  }
  ethPriceCache.at = Date.now();
  return ethPriceCache.price > 0 ? ethPriceCache.price : ETH_PRICE_FALLBACK;
}

function sharedEthPriceRefresh(): Promise<number> {
  if (!ethPriceInFlight) {
    ethPriceInFlight = fetchEthUsdPrice().finally(() => {
      ethPriceInFlight = null;
    });
  }
  return ethPriceInFlight;
}

/**
 * ETH-USD spot price with the same 45-second stale-while-revalidate contract as the stock feed:
 * fresh answers come from memory, expired answers return stale while ONE shared background
 * refresh runs, and only a cold cache awaits the network. Falls back to 2500 when Coinbase is
 * unreachable and no price has ever been observed.
 */
export async function getCachedEthUsdPrice(): Promise<number> {
  const stale = ethPriceCache.price > 0 ? ethPriceCache.price : ETH_PRICE_FALLBACK;
  if (Date.now() - ethPriceCache.at < FEED_TTL_MS) return stale;
  if (ethPriceCache.price > 0) {
    void sharedEthPriceRefresh().catch(() => {});
    return ethPriceCache.price;
  }
  return sharedEthPriceRefresh();
}
