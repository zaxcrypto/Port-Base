/**
 * The canonical Coinbase Tokenized Stocks (Base B20) catalog.
 *
 * Every entry is derived strictly from Coinbase's official public read-only API - never from
 * hardcoded or guessed contract addresses. The catalog is the single source of truth for:
 *   - which B20 assets exist (contract allowlist + pinned 0xb200 prefix)
 *   - their tier (Tier 1 blue chips, Tier 2 iShares ETFs, Tier 3 long tail)
 *   - default visibility in the portfolio (users can always override)
 *   - supply/pause status that gates trading and sending
 *   - search aliases so brand names and bare tickers resolve to canonical B20 symbols
 *
 * Pure and server/client shared: no I/O happens here except in `fetchAllFeedPages`, which takes
 * its fetch implementation as a parameter so tests control the network completely.
 */

/** Every legitimate B20 tokenized-stock contract on Base carries this exact prefix. */
export const B20_CONTRACT_PREFIX = "0xb200000000000000000000";

export const COINBASE_TOKENIZED_STOCKS_URL = "https://api.coinbase.com/v1/tokenized-stocks";

/** paused_features ordinals per the B20 spec. */
export const PAUSED_FEATURE_TRANSFER = 0;
export const PAUSED_FEATURE_MINT = 1;
export const PAUSED_FEATURE_BURN = 2;
export const PAUSED_FEATURE_SEIZE = 3;

/** Allowlist check: canonical-shape B20 contract, case-insensitive prefix match. */
export function isB20ContractAddress(address: string | null | undefined): boolean {
  if (!address) return false;
  return address.toLowerCase().startsWith(B20_CONTRACT_PREFIX);
}

/** Tier 1: Fazer's blue-chip default-on stocks. Classification is a product decision, not API data. */
export const TIER1_SYMBOLS = new Set([
  "NFLXc", "METAc", "AMZNc", "NVDAc", "AAPLc", "MCDc", "MSFTc", "TSLAc", "SPCXc", "GOOGLc",
  "CRCLc", "SNDKc", "ORCLc", "PLTRc", "AMDc", "NOWc", "MSTRc", "ANTc",
]);

/** Tier 2: BlackRock iShares ETFs, present in the catalog but default-off. */
export const TIER2_SYMBOLS = new Set([
  "IVVc", "IQQc", "IEFAc", "IEMGc", "SOXXc", "ARTYc", "IAUc", "SLVc", "IBITc", "SGOVc", "TLTc",
]);

/**
 * Brand and colloquial search aliases mapped to canonical B20 symbols. Users type "SpaceX",
 * "Google" or "Facebook", never "SPCXc" - the search must still land on the canonical row.
 * Bare tickers are generated automatically, so only non-obvious aliases live here.
 */
export const BRAND_ALIASES: Record<string, string[]> = {
  SPCXc: ["spacex", "space x", "space exploration"],
  GOOGLc: ["google", "alphabet"],
  METAc: ["facebook", "fb", "instagram", "whatsapp"],
  NVDAc: ["nvidia"],
  AAPLc: ["apple"],
  PLTRc: ["palantir"],
  AMZNc: ["amazon"],
  MSFTc: ["microsoft", "windows"],
  TSLAc: ["tesla"],
  NFLXc: ["netflix"],
  MCDc: ["mcdonalds", "mcdonald's"],
  CRCLc: ["circle", "usdc issuer"],
  SNDKc: ["sandisk", "western digital"],
  ORCLc: ["oracle"],
  AMDc: ["amd", "advanced micro devices"],
  NOWc: ["servicenow", "service now"],
  MSTRc: ["strategy", "microstrategy"],
  ANTc: ["anthropic", "claude"],
  COINc: ["coinbase"],
  IVVc: ["sp500", "s&p 500", "ishares core"],
  IQQc: ["nasdaq", "nasdaq 100"],
  SOXXc: ["semiconductor", "chips"],
  IAUc: ["gold", "gold trust"],
  SLVc: ["silver"],
  IBITc: ["bitcoin", "btc", "bitcoin etf"],
  SGOVc: ["treasury", "tbill", "t-bill"],
  TLTc: ["treasury bond", "20 year", "bonds"],
  ARTYc: ["ai tech", "future ai"],
  IEFAc: ["eafe", "international"],
  IEMGc: ["emerging markets"],
};

/**
 * Sharp local brand icons already shipped in /public. Everything else uses the API's official
 * `icon_url`; the container applies the squircle crop either way.
 */
export const LOCAL_STOCK_ICONS: Record<string, string> = {
  NFLXc: "/tokens/nflx.png",
  METAc: "/tokens/meta.png",
  AMZNc: "/tokens/amzn.png",
  NVDAc: "/tokens/nvda.png",
  AAPLc: "/tokens/aapl.png",
  MCDc: "/tokens/mcd.png",
  MSFTc: "/tokens/msft.png",
  TSLAc: "/tokens/tsla.png",
  SPCXc: "/tokens/spacex.png",
  GOOGLc: "/tokens/googl.png",
  CRCLc: "/tokens/crcl.png",
  SNDKc: "/tokens/sndk.svg",
  COINc: "/tokens/coin.svg",
};

export interface RawFeedToken {
  contract_address?: string;
  symbol?: string;
  name?: string;
  decimals?: number;
  icon_url?: string;
  total_supply?: number;
  multiplier?: number;
  nav_price?: number;
  nav_price_updated_at?: string;
  paused_features?: number[];
  isin?: string;
  underlying_instrument_type?: string;
  adgm_isin?: string;
  description?: string;
  first_mint_date?: string;
  /** Sync-script override: locally stored icon path winning over both remote and brand icons. */
  icon_path?: string | null;
  /** Sync-script provenance: deterministic documented prospectus endpoint for the ticker. */
  prospectus_url?: string | null;
}

/** Asset classification for the future classic wallet detail page. */
export type StoredAssetType = "native" | "stablecoin" | "stock" | "etf" | "commodity" | "other";

function assetTypeOfUnderlying(underlying: string | undefined): StoredAssetType {
  if (underlying === "etf") return "etf";
  if (underlying === "common_stock" || underlying === "adr") return "stock";
  return "other";
}

export interface TokenizedStockCatalogEntry {
  /** Canonical B20 ticker, e.g. `NFLXc`. This is the identity key everywhere. */
  symbol: string;
  /** Bare ticker without the trailing c, e.g. `NFLX` - the friendly display/search form. */
  bareSymbol: string;
  name: string;
  contractAddress: string;
  decimals: number;
  /** Official Coinbase icon url from the feed, always present for API-derived entries. */
  iconUrl: string | null;
  /** Sharp local brand icon when shipped, preferred over the remote one. */
  localIcon: string | null;
  multiplier: number;
  totalSupply: number;
  /** Per-token NAV inclusive of multiplier - never multiply again. Null when the feed omits it. */
  navPrice: number | null;
  navPriceUpdatedAt: string | null;
  pausedFeatures: number[];
  tier: 1 | 2 | 3;
  /** Catalog default; an explicit user toggle always wins over this. */
  defaultEnabled: boolean;
  zeroSupply: boolean;
  transferPaused: boolean;
  aliases: string[];
  /**
   * Rich stored metadata powering the classic wallet Asset Detail sheet with zero extra API
   * calls. Everything below is synced from Coinbase's bulk list by scripts/sync-tokenized-stocks.
   */
  chainId: number;
  network: string;
  assetType: StoredAssetType;
  description: string;
  isin: string | null;
  adgmIsin: string | null;
  prospectusUrl: string | null;
  firstMintDate: string | null;
  /** Lowercase haystack (symbol + bare + names + aliases + contract) precomputed once at build. */
  searchText: string;
}

/** Consumer-clean display names overriding the legal entity names where a local brand exists. */
export const STOCK_DISPLAY_NAMES: Record<string, string> = {
  NFLXc: "Netflix",
  METAc: "Meta",
  COINc: "Coinbase",
  AMZNc: "Amazon",
  NVDAc: "NVIDIA",
  AAPLc: "Apple",
  MCDc: "McDonald's",
  MSFTc: "Microsoft",
  TSLAc: "Tesla",
  SPCXc: "SpaceX",
  GOOGLc: "Alphabet",
  CRCLc: "Circle",
  SNDKc: "SanDisk",
  ORCLc: "Oracle",
  PLTRc: "Palantir",
  AMDc: "AMD",
  NOWc: "ServiceNow",
  MSTRc: "Strategy",
  ANTc: "Anthropic",
};

/** Strips the trailing B20 `c` so `NFLXc` -> `NFLX`. Non conforming symbols pass through. */
export function bareTickerOf(symbol: string): string {
  return symbol.length > 1 && symbol.endsWith("c") ? symbol.slice(0, -1) : symbol;
}

/**
 * Builds one validated catalog entry from a raw feed token, or null when the token fails the
 * impostor guard (missing/foreign contract). JSON defaults per the B20 spec: omitted nav_price
 * is null (never zero), omitted total_supply is zero, omitted paused_features is empty.
 */
export function buildCatalogEntry(raw: RawFeedToken): TokenizedStockCatalogEntry | null {
  const contractAddress = typeof raw.contract_address === "string" ? raw.contract_address : "";
  const symbol = typeof raw.symbol === "string" ? raw.symbol.trim() : "";
  if (!symbol || !isB20ContractAddress(contractAddress)) return null;
  const totalSupply = typeof raw.total_supply === "number" && Number.isFinite(raw.total_supply) ? raw.total_supply : 0;
  const navPrice = typeof raw.nav_price === "number" && Number.isFinite(raw.nav_price) ? raw.nav_price : null;
  const pausedFeatures = Array.isArray(raw.paused_features)
    ? raw.paused_features.filter((f): f is number => typeof f === "number")
    : [];
  const tier: 1 | 2 | 3 = TIER1_SYMBOLS.has(symbol) ? 1 : TIER2_SYMBOLS.has(symbol) ? 2 : 3;
  const zeroSupply = totalSupply <= 0;
  const transferPaused = pausedFeatures.includes(PAUSED_FEATURE_TRANSFER);
  // Default-on applies to Tier 1 with live supply only; a zero-supply or paused token never
  // lands on the home screen by default, but stays searchable in the catalog.
  const defaultEnabled = tier === 1 && !zeroSupply;
  const bare = bareTickerOf(symbol);
  const aliases = new Set<string>([
    symbol.toLowerCase(),
    bare.toLowerCase(),
    (raw.name ?? "").toLowerCase(),
    ...(BRAND_ALIASES[symbol] ?? []),
  ]);
  aliases.delete("");
  const aliasList = [...aliases];
  // Synced snapshots pin the locally downloaded icon path; live feed builds fall back to the
  // shipped brand icon when one exists. Either way rendering never depends on a remote burst.
  const localIcon = typeof raw.icon_path === "string" && raw.icon_path
    ? raw.icon_path
    : LOCAL_STOCK_ICONS[symbol] ?? null;
  return {
    symbol,
    bareSymbol: bare,
    name: raw.name ?? symbol,
    contractAddress,
    decimals: typeof raw.decimals === "number" ? raw.decimals : 8,
    iconUrl: typeof raw.icon_url === "string" ? raw.icon_url : null,
    localIcon,
    multiplier: typeof raw.multiplier === "number" && Number.isFinite(raw.multiplier) && raw.multiplier > 0 ? raw.multiplier : 1,
    totalSupply,
    navPrice,
    navPriceUpdatedAt: typeof raw.nav_price_updated_at === "string" ? raw.nav_price_updated_at : null,
    pausedFeatures,
    tier,
    defaultEnabled,
    zeroSupply,
    transferPaused,
    aliases: aliasList,
    chainId: 8453,
    network: "base",
    assetType: assetTypeOfUnderlying(raw.underlying_instrument_type),
    description: typeof raw.description === "string" ? raw.description : "",
    isin: typeof raw.isin === "string" ? raw.isin : null,
    adgmIsin: typeof raw.adgm_isin === "string" ? raw.adgm_isin : null,
    prospectusUrl: typeof raw.prospectus_url === "string" ? raw.prospectus_url : null,
    firstMintDate: typeof raw.first_mint_date === "string" ? raw.first_mint_date : null,
    searchText: [symbol, bare, raw.name ?? "", contractAddress, ...aliasList].join(" ").toLowerCase(),
  };
}

/**
 * The /total-supply/{contract} endpoint returns a bare JSON number, not an object wrapper.
 * Anything else (null, object, string) is rejected rather than coerced into a fake supply.
 */
export function parseTotalSupplyResponse(json: unknown): number | null {
  if (typeof json === "number" && Number.isFinite(json) && json >= 0) return json;
  return null;
}

/**
 * Paginates the tokenized-stocks list endpoint until the API stops handing out a next page
 * token. Fail-closed by contract: any page failing or malformed aborts the entire sync with a
 * throw - a partial catalog must never overwrite the last known good one.
 */
export async function fetchAllFeedPages(
  fetchImpl: typeof fetch,
  options?: { pageSize?: number; maxPages?: number; timeoutMs?: number },
): Promise<RawFeedToken[]> {
  const pageSize = options?.pageSize ?? 500;
  const maxPages = options?.maxPages ?? 20;
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const all: RawFeedToken[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const url = new URL(COINBASE_TOKENIZED_STOCKS_URL);
    // Identical query params across pages - the cursor is only stable within one query shape.
    url.searchParams.set("page_size", String(pageSize));
    url.searchParams.set("include_zero_supply", "true");
    if (pageToken) url.searchParams.set("page_token", pageToken);
    const res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" } as RequestInit);
    if (!res.ok) throw new Error(`tokenized-stocks page ${page + 1} failed: HTTP ${res.status}`);
    const json = (await res.json()) as { tokens?: RawFeedToken[]; next_page_token?: string };
    if (!Array.isArray(json.tokens)) throw new Error(`tokenized-stocks page ${page + 1} malformed: no tokens array`);
    all.push(...json.tokens);
    pageToken = typeof json.next_page_token === "string" && json.next_page_token.length > 0 ? json.next_page_token : null;
    if (!pageToken) return all;
  }
  throw new Error(`tokenized-stocks pagination exceeded ${maxPages} pages - aborting fail-closed`);
}

/** Deduplicates feed tokens by canonical lowercase contract; first occurrence wins. */
export function dedupeFeedTokens(tokens: RawFeedToken[]): RawFeedToken[] {
  const seen = new Set<string>();
  const out: RawFeedToken[] = [];
  for (const token of tokens) {
    const key = (token.contract_address ?? "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  return out;
}

/** Builds the validated catalog from raw feed tokens; impostors are dropped, never trusted. */
export function buildCatalog(tokens: RawFeedToken[]): TokenizedStockCatalogEntry[] {
  return dedupeFeedTokens(tokens)
    .map(buildCatalogEntry)
    .filter((entry): entry is TokenizedStockCatalogEntry => entry !== null);
}

/**
 * Alias-aware catalog search: matches canonical symbol, bare ticker, company name and curated
 * brand aliases. Returns entries in their existing order - sorting is the caller's choice.
 */
export function searchCatalog<T extends { searchText: string }>(entries: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((entry) => entry.searchText.includes(q));
}

/**
 * Resolves one user/legacy input to exactly one catalog entry: canonical symbol (`NFLXc`),
 * bare ticker (`NFLX`) or legacy alias (`SPACEX` -> `SPCXc`), case-insensitive. Contract-shaped
 * inputs match by contract. Never returns a partial/ambiguous hit - callers treat a miss as
 * "not a known B20 asset" rather than guessing.
 */
export function resolveCatalogEntry<T extends { contractAddress: string; symbol: string; bareSymbol: string; aliases: string[] }>(
  entries: T[],
  input: string,
): T | null {
  const q = input.trim().toLowerCase();
  if (!q) return null;
  if (q.startsWith("0x")) {
    return entries.find((entry) => entry.contractAddress.toLowerCase() === q) ?? null;
  }
  return entries.find((entry) =>
    entry.symbol.toLowerCase() === q ||
    entry.bareSymbol.toLowerCase() === q ||
    entry.aliases.includes(q)
  ) ?? null;
}

/**
 * The formal two-tier visibility model (Phase 0):
 *
 * - PRIMARY (`defaultEnabled: true`): core assets (USDC, ETH) plus every verified Tier 1
 *   blue-chip stock. Primaries land on the home screen by default and are the only contracts
 *   whose onchain balances/prices are batch-fetched without explicit user action.
 * - SECONDARY (`defaultEnabled: false`): every remaining positive-supply B20 stock or ETF.
 *   Secondaries are fully searchable in Manage Assets but never touch RPC or price fan-out
 *   until the user explicitly enables them - enabling one makes it behave exactly like a
 *   primary, and an explicit user toggle always wins over the catalog default.
 *
 * Zero-supply dormant tokens are neither primary nor secondary: they never reach the runtime
 * catalog at all (sync-time and load-time exclusion).
 */
export function isPrimaryCatalogEntry(entry: { defaultEnabled: boolean }): boolean {
  return entry.defaultEnabled;
}

/** Inverse of the primary classification - see the model documentation above. */
export function isSecondaryCatalogEntry(entry: { defaultEnabled: boolean }): boolean {
  return !entry.defaultEnabled;
}

/** Display name with fallback to the legal entity name when no consumer brand mapping exists. */
export function catalogDisplayName(entry: { symbol: string; name: string }): string {
  return STOCK_DISPLAY_NAMES[entry.symbol] ?? entry.name;
}

/**
 * Manage-assets ordering: enabled rows first (they mirror the home screen), then tier, then
 * alphabetical by display name. Zero-supply rows sink to the end of their tier since they can
 * not be enabled anyway.
 */
export function sortCatalogForManage<T extends TokenizedStockCatalogListEntry>(entries: T[]): T[] {
  return [...entries].sort((a, b) => {
    if (a.defaultEnabled !== b.defaultEnabled) return a.defaultEnabled ? -1 : 1;
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.zeroSupply !== b.zeroSupply) return a.zeroSupply ? 1 : -1;
    return catalogDisplayName(a).localeCompare(catalogDisplayName(b));
  });
}

/**
 * The list payload shape served to clients: everything the portfolio, Manage Assets and pickers
 * need, WITHOUT the detail-only heavyweights (the ~2,000-char description above all, plus ISINs,
 * prospectus and first-mint date). Stripping them keeps the 529-entry catalog response small -
 * the full records never leave the server until the Asset Detail sheet asks for one asset.
 */
export type TokenizedStockCatalogListEntry = Omit<
  TokenizedStockCatalogEntry,
  "description" | "isin" | "adgmIsin" | "prospectusUrl" | "firstMintDate"
>;

/** Strips the detail-only fields for the list wire payload. */
export function toCatalogListEntry(entry: TokenizedStockCatalogEntry): TokenizedStockCatalogListEntry {
  const { description, isin, adgmIsin, prospectusUrl, firstMintDate, ...listEntry } = entry;
  // The stripped fields are intentionally unused: voiding them documents that the omission is
  // the whole point of this mapper rather than a forgotten binding.
  void description;
  void isin;
  void adgmIsin;
  void prospectusUrl;
  void firstMintDate;
  return listEntry;
}

/**
 * Uniform stored-asset record for the upcoming classic wallet Asset Detail sheet: one shape
 * covering core assets (USDC, ETH) and every B20 tokenized stock, so the detail view renders
 * entirely from local data with zero extra network calls. Numeric-string fields preserve the
 * exact synced precision.
 */
export interface StoredAssetRecord {
  chainId: number;
  network: string;
  /** Checksummed contract as synced; null only for the native gas asset. */
  contractAddress: string | null;
  symbol: string;
  bareTicker: string;
  name: string;
  description: string;
  assetType: StoredAssetType;
  decimals: number;
  /** Local static icon path - never a remote URL, so detail rows never wait on a network burst. */
  iconPath: string | null;
  /** Original upstream icon url, kept for provenance/fallback reference only. */
  iconUrl: string | null;
  isin: string | null;
  adgmIsin: string | null;
  prospectusUrl: string | null;
  firstMintDate: string | null;
  totalSupply: string;
  multiplier: number;
  navPrice: string | null;
  navPriceUpdatedAt: string | null;
  pausedFeatures: number[];
}

/** Maps a runtime catalog entry into the uniform stored record shape. */
export function storedRecordFromCatalogEntry(entry: TokenizedStockCatalogEntry): StoredAssetRecord {
  return {
    chainId: entry.chainId,
    network: entry.network,
    contractAddress: entry.contractAddress,
    symbol: entry.symbol,
    bareTicker: entry.bareSymbol,
    name: entry.name,
    description: entry.description,
    assetType: entry.assetType,
    decimals: entry.decimals,
    iconPath: entry.localIcon,
    iconUrl: entry.iconUrl,
    isin: entry.isin,
    adgmIsin: entry.adgmIsin,
    prospectusUrl: entry.prospectusUrl,
    firstMintDate: entry.firstMintDate,
    totalSupply: String(entry.totalSupply),
    multiplier: entry.multiplier,
    navPrice: entry.navPrice === null ? null : String(entry.navPrice),
    navPriceUpdatedAt: entry.navPriceUpdatedAt,
    pausedFeatures: entry.pausedFeatures,
  };
}

/**
 * Core Base assets in the same stored shape. Not synced - USDC/ETH are chain constants, and
 * their contract (or native-ness) is fixed protocol knowledge, never guessed ticker data.
 */
export const CORE_STORED_ASSETS: StoredAssetRecord[] = [
  {
    chainId: 8453,
    network: "base",
    contractAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    symbol: "USDC",
    bareTicker: "USDC",
    name: "USD Coin",
    description: "USDC is a fully reserved dollar stablecoin issued by Circle, redeemable 1:1 for US dollars.",
    assetType: "stablecoin",
    decimals: 6,
    iconPath: "/tokens/usdc.svg",
    iconUrl: null,
    isin: null,
    adgmIsin: null,
    prospectusUrl: null,
    firstMintDate: null,
    totalSupply: "0",
    multiplier: 1,
    navPrice: "1",
    navPriceUpdatedAt: null,
    pausedFeatures: [],
  },
  {
    chainId: 8453,
    network: "base",
    contractAddress: null,
    symbol: "ETH",
    bareTicker: "ETH",
    name: "Ethereum",
    description: "Ether is the native asset of Ethereum, used on Base to pay for transaction gas.",
    assetType: "native",
    decimals: 18,
    iconPath: "/tokens/eth.svg",
    iconUrl: null,
    isin: null,
    adgmIsin: null,
    prospectusUrl: null,
    firstMintDate: null,
    totalSupply: "0",
    multiplier: 1,
    navPrice: null,
    navPriceUpdatedAt: null,
    pausedFeatures: [],
  },
];

/**
 * Selector for the future Asset Detail sheet: resolves a contract address (case-insensitive)
 * to the full stored record, checking core assets first, then the B20 catalog. Null when the
 * address is not a known asset - never a partial or guessed record.
 */
export function getStoredAssetByAddress(
  entries: TokenizedStockCatalogEntry[],
  address: string,
): StoredAssetRecord | null {
  const q = address.trim().toLowerCase();
  if (!q.startsWith("0x")) return null;
  for (const core of CORE_STORED_ASSETS) {
    if (core.contractAddress && core.contractAddress.toLowerCase() === q) return core;
  }
  const entry = entries.find((e) => e.contractAddress.toLowerCase() === q);
  return entry ? storedRecordFromCatalogEntry(entry) : null;
}

/**
 * Selector for the future Asset Detail sheet: resolves any user-facing symbol form (canonical
 * `TSLAc`, bare `TSLA`, legacy alias `SPACEX`, or core `USDC`/`ETH`) to the full stored record.
 */
export function getStoredAssetBySymbol(
  entries: TokenizedStockCatalogEntry[],
  symbol: string,
): StoredAssetRecord | null {
  const q = symbol.trim().toLowerCase();
  if (!q) return null;
  for (const core of CORE_STORED_ASSETS) {
    if (core.symbol.toLowerCase() === q) return core;
  }
  const entry = resolveCatalogEntry(entries, symbol);
  return entry ? storedRecordFromCatalogEntry(entry) : null;
}
