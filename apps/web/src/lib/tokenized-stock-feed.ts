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

const lifiPriceCache = new Map<string, { at: number; price: number | null }>();
const lifiPriceInFlight = new Map<string, Promise<number | null>>();

async function fetchLifiTokenPriceUsd(contractAddress: string): Promise<number | null> {
  try {
    const res = await fetch(`https://li.quest/v1/token?chain=8453&token=${contractAddress}`, {
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { priceUSD?: string };
    const price = Number(json.priceUSD);
    return Number.isFinite(price) && price > 0 ? price : null;
  } catch {
    return null;
  }
}

/**
 * LI.FI's live DEX market price for one tokenized-stock contract, cached for 45 seconds with
 * single-flight dedupe. Null when LI.FI carries no price or is unreachable - callers then keep
 * the static seed fallback, which exists only to keep offline dev mode deterministic.
 */
export function tokenizedStockMarketPriceUsd(contractAddress: string): Promise<number | null> {
  const cached = lifiPriceCache.get(contractAddress);
  if (cached && Date.now() - cached.at < FEED_TTL_MS) return Promise.resolve(cached.price);
  const existing = lifiPriceInFlight.get(contractAddress);
  if (existing) return existing;
  const flight = fetchLifiTokenPriceUsd(contractAddress)
    .then((price) => {
      lifiPriceCache.set(contractAddress, { at: Date.now(), price });
      return price;
    })
    .finally(() => {
      lifiPriceInFlight.delete(contractAddress);
    });
  lifiPriceInFlight.set(contractAddress, flight);
  return flight;
}

/**
 * Live market prices for the seeds whose Coinbase feed row carries no nav price, keyed by seed
 * symbol. The hardcoded seed fallback never expires, so without this a token Coinbase stops
 * pricing (NFLXc, December 2026) would be valued at a months-old constant instead of the market.
 */
export async function tokenizedStockMarketPrices(
  seeds: TokenizedStockSeed[],
  feedTokens: CoinbaseTokenizedStock[],
): Promise<Map<string, number>> {
  const missingNav = seeds.filter((seed) => {
    if (!seed.contractAddress) return false;
    const apiToken = feedTokens.find((token) => token.symbol?.toUpperCase() === seed.apiSymbol.toUpperCase());
    return typeof apiToken?.nav_price !== "number";
  });
  const entries = await Promise.all(
    missingNav.map(async (seed) => {
      const price = await tokenizedStockMarketPriceUsd(seed.contractAddress as string);
      return [seed.symbol, price] as const;
    }),
  );
  const priced = new Map<string, number>();
  for (const [symbol, price] of entries) if (price != null) priced.set(symbol, price);
  return priced;
}

export function hydrateTokenizedStock(seed: TokenizedStockSeed, apiToken: CoinbaseTokenizedStock | undefined, balance: number, marketPrice?: number | null): TokenizedStockAsset {
  const multiplier = typeof apiToken?.multiplier === "number" ? apiToken.multiplier : seed.multiplier;
  const navPrice = typeof apiToken?.nav_price === "number" ? apiToken.nav_price : null;
  // The multiplier converts between share NAV and one token unit; a live market price already
  // prices one token unit, so it is used as-is and always beats the static seed fallback.
  const price = navPrice != null
    ? navPrice * (multiplier || 1)
    : marketPrice ?? seed.fallbackPrice * (multiplier || 1);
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
/** Pricing older than this must never size a gas reimbursement: markets move, and a stale
 * price systematically mis-collects in whichever direction favors the spender. */
export const PRICE_FRESHNESS_BOUND_MS = 5 * 60_000;

/** The observed-at timestamp of the cached ETH-USD price, or 0 when nothing was ever observed. */
export function ethUsdPriceObservedAt(): number {
  return ethPriceCache.at;
}

/**
 * Freshness-aware ETH-USD: the live price only when it was actually observed within the
 * freshness bound. Treasury reimbursement math must use this instead of the staleness-tolerant
 * display cache - a price that is really a hours-old memory or the hardcoded fallback would
 * size real money movement.
 */
export async function freshEthUsdPriceUsd(): Promise<number | null> {
  const price = await getCachedEthUsdPrice().catch(() => null);
  if (price === null || !Number.isFinite(price) || price <= 0) return null;
  if (ethPriceCache.at === 0 || Date.now() - ethPriceCache.at > PRICE_FRESHNESS_BOUND_MS) return null;
  return price;
}

/** Freshness-aware variant of tokenizedStockMarketPriceUsd: null unless live-priced within the bound. */
export async function freshTokenizedStockMarketPriceUsd(contractAddress: string): Promise<number | null> {
  const price = await tokenizedStockMarketPriceUsd(contractAddress).catch(() => null);
  const cached = lifiPriceCache.get(contractAddress);
  if (price === null || !cached || Date.now() - cached.at > PRICE_FRESHNESS_BOUND_MS) return null;
  return price;
}

export async function getCachedEthUsdPrice(): Promise<number> {
  const stale = ethPriceCache.price > 0 ? ethPriceCache.price : ETH_PRICE_FALLBACK;
  if (Date.now() - ethPriceCache.at < FEED_TTL_MS) return stale;
  if (ethPriceCache.price > 0) {
    void sharedEthPriceRefresh().catch(() => {});
    return ethPriceCache.price;
  }
  return sharedEthPriceRefresh();
}
