import { fetchAllFeedPages } from "@/lib/tokenized-stock-catalog";
import type { TokenizedStockAsset, TokenizedStockSeed } from "@/lib/tokenized-stocks";

/**
 * nav_price staleness horizon: the 24/5 feed legitimately freezes over the weekend, so only a
 * nav older than 7 days is treated as stale - at that point a live market price wins if one
 * exists, because a week-old print can not represent the token's value.
 */
export const NAV_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export function navPriceIsStale(updatedAt: string | null | undefined, now = Date.now()): boolean {
  if (!updatedAt) return false;
  const ts = Date.parse(updatedAt);
  if (!Number.isFinite(ts)) return false;
  return now - ts > NAV_STALE_AFTER_MS;
}

export type CoinbaseTokenizedStock = {
  contract_address?: string;
  symbol?: string;
  name?: string;
  icon_url?: string;
  multiplier?: number;
  nav_price?: number;
  nav_price_updated_at?: string;
  decimals?: number;
  total_supply?: number;
  paused_features?: number[];
};

const cache: { at: number; tokens: CoinbaseTokenizedStock[] } = { at: 0, tokens: [] };
let feedInFlight: Promise<CoinbaseTokenizedStock[]> | null = null;

const FEED_TTL_MS = 45_000;

async function fetchTokenizedStockFeed(): Promise<CoinbaseTokenizedStock[]> {
  try {
    // Paginated and zero-supply-inclusive per the API contract; fail-closed inside the helper,
    // so a partial page set can never replace the cached feed.
    cache.tokens = (await fetchAllFeedPages(fetch, { timeoutMs: 8_000 })) as CoinbaseTokenizedStock[];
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

export const RETRY_BASE_DELAY_MS = 2_000;
export const RETRY_MAX_DELAY_MS = 60_000;
const MAX_RETRY_ENTRIES = 512;

interface RetryEntry {
  failures: number;
  nextAttemptAt: number;
}

const lifiPriceCache = new Map<string, { at: number; price: number }>();
const lifiPriceInFlight = new Map<string, Promise<number | null>>();
const lifiRetryState = new Map<string, RetryEntry>();

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.round(seconds * 1_000), RETRY_MAX_DELAY_MS);
  }
  return null;
}

function recordRetryBackoff(map: Map<string, RetryEntry>, key: string, retryAfterMs?: number | null): void {
  const prev = map.get(key);
  const failures = (prev?.failures ?? 0) + 1;
  const computed = Math.min(RETRY_BASE_DELAY_MS * 2 ** (failures - 1), RETRY_MAX_DELAY_MS);
  const delay = typeof retryAfterMs === "number" && retryAfterMs > 0 ? Math.min(Math.max(retryAfterMs, RETRY_BASE_DELAY_MS), RETRY_MAX_DELAY_MS) : computed;
  if (!map.has(key) && map.size >= MAX_RETRY_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { failures, nextAttemptAt: Date.now() + delay });
}

/** Canonical cache key scoped by chain, provider, lowercase contract, and quote currency. */
export function marketPriceCacheKey(
  contractAddress: string,
  chainId = 8453,
  provider = "lifi",
  quoteCurrency = "USD",
): string {
  return `${chainId}:${provider}:${contractAddress.trim().toLowerCase()}:${quoteCurrency.toUpperCase()}`;
}

async function fetchLifiTokenPriceUsd(contractAddress: string): Promise<{ price: number | null; retryAfterMs: number | null }> {
  try {
    const res = await fetch(`https://li.quest/v1/token?chain=8453&token=${contractAddress}`, {
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) {
      return { price: null, retryAfterMs: parseRetryAfterMs(res.headers.get("retry-after")) };
    }
    const json = (await res.json()) as { priceUSD?: string };
    const price = Number(json.priceUSD);
    return Number.isFinite(price) && price > 0
      ? { price, retryAfterMs: null }
      : { price: null, retryAfterMs: null };
  } catch {
    return { price: null, retryAfterMs: null };
  }
}

/**
 * LI.FI's live DEX market price for one tokenized-stock contract, cached for 45 seconds with
 * single-flight dedupe keyed by chain, provider, canonical lowercase contract, and USD quote.
 * Failed or malformed responses never update observed-at and trigger bounded retry backoff
 * tracked separately so sequential outage callers cannot storm upstream. Always releases the
 * in-flight slot so callers can recover cleanly once the cooldown expires.
 */
export function tokenizedStockMarketPriceUsd(contractAddress: string): Promise<number | null> {
  const key = marketPriceCacheKey(contractAddress);
  const now = Date.now();
  const cached = lifiPriceCache.get(key);
  if (cached && now - cached.at < FEED_TTL_MS) return Promise.resolve(cached.price);
  const retry = lifiRetryState.get(key);
  if (retry && now < retry.nextAttemptAt) return Promise.resolve(null);
  const existing = lifiPriceInFlight.get(key);
  if (existing) return existing;
  const flight = fetchLifiTokenPriceUsd(contractAddress)
    .then(({ price, retryAfterMs }) => {
      if (price !== null) {
        lifiPriceCache.set(key, { at: Date.now(), price });
        lifiRetryState.delete(key);
      } else {
        recordRetryBackoff(lifiRetryState, key, retryAfterMs);
      }
      return price;
    })
    .finally(() => {
      lifiPriceInFlight.delete(key);
    });
  lifiPriceInFlight.set(key, flight);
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
  // B20 pricing rule: the API nav_price is the per-token NAV and already includes the multiplier
  // (API multipliers are plain ratios, never WAD-scaled), so it is used exactly as published.
  // The multiplier only matters for share-equivalent display, never for pricing a token unit.
  const price = navPrice ?? marketPrice ?? seed.fallbackPrice;
  const pausedFeatures = Array.isArray(apiToken?.paused_features) ? apiToken.paused_features : [];
  const totalSupply = typeof apiToken?.total_supply === "number" ? apiToken.total_supply : 0;
  return {
    symbol: seed.symbol,
    bareSymbol: seed.symbol,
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
    tier: 1,
    totalSupply,
    zeroSupply: totalSupply <= 0,
    pausedFeatures,
    transferPaused: pausedFeatures.includes(0),
  };
}

/**
 * Catalog-first hydration: the canonical B20 entry carries its own verified contract, display
 * metadata and tier, and the feed row is matched by CONTRACT (never by symbol) so a look-alike
 * symbol can never inject pricing. Balances stay in raw balanceOf token units end to end.
 */
export function hydrateCatalogStock(
  entry: import("@/lib/tokenized-stock-catalog").TokenizedStockCatalogEntry,
  feedToken: CoinbaseTokenizedStock | undefined,
  balance: number,
  marketPrice?: number | null,
  fallbackPrice?: number | null,
): TokenizedStockAsset {
  const rawNav = typeof feedToken?.nav_price === "number" ? feedToken.nav_price : entry.navPrice;
  const navUpdatedAt = feedToken?.nav_price_updated_at ?? entry.navPriceUpdatedAt;
  const navPrice = rawNav != null && navPriceIsStale(navUpdatedAt) && marketPrice != null ? null : rawNav;
  // Per-token price resolution order: live feed nav, catalog nav, live market price, static
  // offline fallback. Multiplier is never applied - nav already includes it. A nav older than
  // the staleness horizon steps aside for a live market price when one exists.
  const price = navPrice ?? marketPrice ?? fallbackPrice ?? 0;
  const multiplier = typeof feedToken?.multiplier === "number" ? feedToken.multiplier : entry.multiplier;
  const pausedFeatures = Array.isArray(feedToken?.paused_features) ? feedToken.paused_features : entry.pausedFeatures;
  const totalSupply = typeof feedToken?.total_supply === "number" ? feedToken.total_supply : entry.totalSupply;
  return {
    symbol: entry.symbol,
    bareSymbol: entry.bareSymbol,
    apiSymbol: entry.symbol,
    name: entry.name,
    contractAddress: entry.contractAddress,
    // Local synced icons only: the stored catalog never sends the browser to a remote image
    // burst. The two upstream 404s fall through to the inline monogram, which is the spec's
    // single fallback - no retry loops, no remote dependency.
    icon: entry.localIcon ?? "",
    remoteIconUrl: entry.iconUrl,
    decimals: typeof feedToken?.decimals === "number" ? feedToken.decimals : entry.decimals,
    multiplier,
    navPrice,
    price,
    priceUpdatedAt: feedToken?.nav_price_updated_at ?? entry.navPriceUpdatedAt,
    balance,
    usdValue: balance * price,
    live: Boolean(feedToken),
    tier: entry.tier,
    totalSupply,
    zeroSupply: totalSupply <= 0,
    pausedFeatures,
    transferPaused: pausedFeatures.includes(0),
  };
}

const ethPriceCache: { at: number; price: number } = { at: 0, price: 0 };
const ethPriceRetryState: RetryEntry = { failures: 0, nextAttemptAt: 0 };
let ethPriceInFlight: Promise<number> | null = null;

const ETH_PRICE_FALLBACK = 2500;

async function fetchEthUsdPrice(): Promise<number> {
  let retryAfterMs: number | null = null;
  try {
    const res = await fetch("https://api.coinbase.com/v2/prices/ETH-USD/spot", {
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) {
      retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      throw new Error(String(res.status));
    }
    const json = (await res.json()) as { data?: { amount?: string } };
    const amount = Number(json.data?.amount);
    if (Number.isFinite(amount) && amount > 0) {
      ethPriceCache.price = amount;
      ethPriceCache.at = Date.now();
      ethPriceRetryState.failures = 0;
      ethPriceRetryState.nextAttemptAt = 0;
      return amount;
    }
  } catch {
    // The last cached answer or the static fallback wins over a transient upstream failure,
    // without advancing observed-at so stale/fallback values never appear freshly observed.
  }
  ethPriceRetryState.failures += 1;
  const computed = Math.min(RETRY_BASE_DELAY_MS * 2 ** (ethPriceRetryState.failures - 1), RETRY_MAX_DELAY_MS);
  const delay =
    typeof retryAfterMs === "number" && retryAfterMs > 0
      ? Math.min(Math.max(retryAfterMs, RETRY_BASE_DELAY_MS), RETRY_MAX_DELAY_MS)
      : computed;
  ethPriceRetryState.nextAttemptAt = Date.now() + delay;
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
  const key = marketPriceCacheKey(contractAddress);
  const price = await tokenizedStockMarketPriceUsd(contractAddress).catch(() => null);
  const cached = lifiPriceCache.get(key);
  if (price === null || !cached || Date.now() - cached.at > PRICE_FRESHNESS_BOUND_MS) return null;
  return price;
}

export async function getCachedEthUsdPrice(): Promise<number> {
  const now = Date.now();
  const stale = ethPriceCache.price > 0 ? ethPriceCache.price : ETH_PRICE_FALLBACK;
  if (now - ethPriceCache.at < FEED_TTL_MS) return stale;
  if (now < ethPriceRetryState.nextAttemptAt) return stale;
  if (ethPriceCache.price > 0) {
    void sharedEthPriceRefresh().catch(() => {});
    return ethPriceCache.price;
  }
  return sharedEthPriceRefresh();
}
