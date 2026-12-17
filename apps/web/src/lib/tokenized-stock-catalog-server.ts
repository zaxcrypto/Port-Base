import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  buildCatalog,
  buildCatalogEntry,
  isB20ContractAddress,
  resolveCatalogEntry,
  type RawFeedToken,
  type TokenizedStockCatalogEntry,
} from "@/lib/tokenized-stock-catalog";
import { TOKENIZED_STOCK_SEEDS } from "@/lib/tokenized-stocks";

/**
 * Stored local asset catalog - the runtime serves the synced snapshot, never Coinbase.
 *
 * scripts/sync-tokenized-stocks.mjs is the ONLY refresh path: it paginates the official API
 * atomically, verifies the pinned B20 prefix on every contract, downloads icons locally and
 * writes src/lib/generated/tokenized-stocks-catalog.json. This module loads that snapshot once
 * at process start, revalidates every record through the same impostor guard (defense in depth
 * against a corrupted or tampered snapshot) and serves it from memory. Opening Manage Assets or
 * the portfolio therefore costs ZERO upstream calls - no cold-boot stall, no 429 retry storm,
 * no per-request pagination.
 *
 * Live prices and send-time pause state are a separate concern: they come from the cached
 * single-flight price feed in tokenized-stock-feed.ts, never from this module.
 */

const SNAPSHOT_PATH = path.join(process.cwd(), "src", "lib", "generated", "tokenized-stocks-catalog.json");

interface SnapshotAsset {
  contractAddress?: string;
  symbol?: string;
  name?: string;
  decimals?: number;
  iconPath?: string | null;
  iconUrl?: string | null;
  totalSupply?: string;
  multiplier?: number;
  navPrice?: string | null;
  navPriceUpdatedAt?: string | null;
  pausedFeatures?: number[];
  isin?: string | null;
  adgmIsin?: string | null;
  description?: string;
  firstMintDate?: string | null;
  underlyingInstrumentType?: string | null;
  prospectusUrl?: string | null;
}

interface SnapshotFile {
  version?: number;
  syncedAt?: string;
  count?: number;
  assets?: SnapshotAsset[];
}

/** Maps one stored snapshot record back into the raw feed shape the validator understands. */
function snapshotAssetToRaw(asset: SnapshotAsset): RawFeedToken {
  const supply = typeof asset.totalSupply === "string" ? parseFloat(asset.totalSupply) : 0;
  const nav = typeof asset.navPrice === "string" ? parseFloat(asset.navPrice) : null;
  return {
    contract_address: typeof asset.contractAddress === "string" ? asset.contractAddress : undefined,
    symbol: asset.symbol,
    name: asset.name,
    decimals: asset.decimals,
    icon_url: typeof asset.iconUrl === "string" ? asset.iconUrl : undefined,
    icon_path: typeof asset.iconPath === "string" ? asset.iconPath : null,
    total_supply: Number.isFinite(supply) ? supply : 0,
    multiplier: asset.multiplier,
    nav_price: nav !== null && Number.isFinite(nav) ? nav : undefined,
    nav_price_updated_at: asset.navPriceUpdatedAt ?? undefined,
    paused_features: Array.isArray(asset.pausedFeatures) ? asset.pausedFeatures : [],
    isin: asset.isin ?? undefined,
    adgm_isin: asset.adgmIsin ?? undefined,
    description: asset.description,
    first_mint_date: asset.firstMintDate ?? undefined,
    underlying_instrument_type: asset.underlyingInstrumentType ?? undefined,
    prospectus_url: asset.prospectusUrl ?? undefined,
  };
}

/**
 * Last-resort offline catalog derived from the seed snapshot. Every seed contract was verified
 * against the live API, so this is a stale-but-verified fallback, never a guessed address. Only
 * used when the snapshot file is missing entirely (fresh clone before the first sync run).
 */
function seedFallbackCatalog(): TokenizedStockCatalogEntry[] {
  const entries: TokenizedStockCatalogEntry[] = [];
  for (const seed of TOKENIZED_STOCK_SEEDS) {
    if (!seed.contractAddress) continue;
    const raw: RawFeedToken = {
      contract_address: seed.contractAddress,
      symbol: seed.apiSymbol,
      name: seed.name,
      decimals: seed.decimals,
      icon_url: seed.remoteIconUrl ?? undefined,
      multiplier: seed.multiplier,
      nav_price: seed.fallbackPrice,
    };
    const entry = buildCatalogEntry(raw);
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * Validates snapshot JSON text into catalog entries. Pure and exported for tests: the same
 * impostor guard the sync script applies - pinned B20 prefix, safe JSON defaults, dedupe by
 * contract - so even a hand-edited or corrupted snapshot can not smuggle a foreign contract
 * into the product. Returns null for anything malformed, empty or foreign.
 */
export function parseSnapshotCatalog(jsonText: string): { entries: TokenizedStockCatalogEntry[]; syncedAt: string } | null {
  try {
    const parsed = JSON.parse(jsonText) as SnapshotFile;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.assets)) return null;
    // Zero-supply exclusion, defense in depth: the sync script already writes live assets
    // only, but even a stale pre-filter snapshot must never surface dormant "No supply yet"
    // rows - dead tokens are dropped at load exactly as they are at sync. The seed emergency
    // fallback is exempt because seeds carry no authoritative supply figure at all.
    const entries = buildCatalog(parsed.assets.map(snapshotAssetToRaw)).filter((entry) => !entry.zeroSupply);
    if (entries.length === 0) return null;
    // Defense in depth: every surviving entry must still carry the pinned prefix.
    if (!entries.every((entry) => isB20ContractAddress(entry.contractAddress))) return null;
    return { entries, syncedAt: typeof parsed.syncedAt === "string" ? parsed.syncedAt : "" };
  } catch {
    return null;
  }
}

/** Loads and validates the synced snapshot once at module init; null when missing/unparseable. */
function loadSnapshotCatalog(): { entries: TokenizedStockCatalogEntry[]; syncedAt: string } | null {
  try {
    if (!existsSync(SNAPSHOT_PATH)) return null;
    return parseSnapshotCatalog(readFileSync(SNAPSHOT_PATH, "utf8"));
  } catch {
    return null;
  }
}

const loaded = loadSnapshotCatalog();
const snapshotEntries: TokenizedStockCatalogEntry[] = loaded?.entries ?? seedFallbackCatalog();
const snapshotSyncedAt: string = loaded?.syncedAt ?? "";

/**
 * The full validated catalog, served entirely from memory. Kept async for interface
 * compatibility with existing callers - but it never touches the network, the filesystem or
 * any upstream API, so Manage Assets opens instantly even on a cold process.
 */
export async function getTokenizedStockCatalog(): Promise<TokenizedStockCatalogEntry[]> {
  return snapshotEntries;
}

/** Synchronous accessor for server components and selectors - the snapshot is always in memory. */
export function getTokenizedStockCatalogSync(): TokenizedStockCatalogEntry[] {
  return snapshotEntries;
}

/** True when the catalog came from the synced snapshot rather than the seed emergency fallback. */
export function catalogIsSnapshotBacked(): boolean {
  return loaded !== null;
}

/** Timestamp of the last successful sync, or 0 when only the seed fallback is available. */
export function catalogSyncedAt(): number {
  const ts = Date.parse(snapshotSyncedAt);
  return Number.isFinite(ts) ? ts : 0;
}

/**
 * Transfer-pause lookup for send/swap validation, keyed by any user-facing symbol form
 * (canonical `TSLAc`, bare `TSLA`, legacy `SPACEX`) or contract. Returns the catalog entry when
 * the asset exists AND its issuer has paused transfers (paused_features ordinal 0); null when
 * the asset is unknown or freely transferable. Unknown is not paused: a catalog gap must never
 * block money movement by itself.
 */
export async function transferPausedEntry(input: string): Promise<TokenizedStockCatalogEntry | null> {
  const entry = resolveCatalogEntry(snapshotEntries, input);
  if (!entry || !entry.transferPaused) return null;
  return entry;
}

/**
 * Send-time live pause validation: the snapshot tells us WHAT the asset is, but an issuer can
 * pause transfers at any moment after the last sync. Before a send is prepared or submitted we
 * therefore check the target contract's CURRENT paused_features in the shared single-flight
 * price feed (45s TTL, so this never adds upstream fan-out) and fall back to the snapshot state
 * when the feed is unreachable - a network outage must never freeze money movement by itself.
 * The join is strictly by canonical contract + pinned prefix, never by symbol.
 */
export async function liveTransferPausedEntry(input: string): Promise<TokenizedStockCatalogEntry | null> {
  const entry = resolveCatalogEntry(snapshotEntries, input);
  if (!entry) return null;
  try {
    const { coinbaseTokenizedStocks } = await import("@/lib/tokenized-stock-feed");
    const feed = await coinbaseTokenizedStocks();
    const live = feed.find(
      (token) =>
        typeof token.contract_address === "string" &&
        token.contract_address.toLowerCase() === entry.contractAddress.toLowerCase() &&
        isB20ContractAddress(token.contract_address),
    );
    if (live) {
      const paused = Array.isArray(live.paused_features) ? live.paused_features.includes(0) : false;
      return paused ? entry : null;
    }
    // Contract absent from the live feed entirely: trust the snapshot's last known state.
  } catch {
    // Feed unreachable: fall through to the snapshot state.
  }
  return entry.transferPaused ? entry : null;
}

/**
 * Seed-shaped adapter over the full live catalog (Phase 2): resolves any user-facing symbol
 * form (canonical `TSLAc`, bare `TSLA`, brand alias `SpaceX`) to the exact shape legacy
 * seed-era consumers expect - but now backed by all 246 positive-supply assets instead of the
 * 12 hardcoded seeds. Returns null for anything unknown; an impostor contract can never
 * resolve because the catalog itself is pinned-prefix validated. `fallbackPrice` is the
 * stored NAV, which is null (never zero) when the feed omits it - callers that price with it
 * must keep that null-safety.
 */
export interface CatalogSeedShape {
  /** Bare display ticker, matching seed semantics (`TSLA`). */
  symbol: string;
  /** Canonical B20 ticker (`TSLAc`). */
  apiSymbol: string;
  name: string;
  contractAddress: string;
  icon: string;
  remoteIconUrl: string | null;
  multiplier: number;
  fallbackPrice: number | null;
  decimals: number;
}

export function catalogSeedShape(input: string): CatalogSeedShape | null {
  const entry = resolveCatalogEntry(snapshotEntries, input);
  if (!entry) return null;
  return {
    symbol: entry.bareSymbol,
    apiSymbol: entry.symbol,
    name: entry.name,
    contractAddress: entry.contractAddress,
    icon: entry.localIcon ?? "",
    remoteIconUrl: entry.iconUrl,
    multiplier: entry.multiplier,
    fallbackPrice: entry.navPrice,
    decimals: entry.decimals,
  };
}

/** True when the input resolves to a primary (default-enabled) catalog asset. */
export function catalogEntryIsPrimary(input: string): boolean {
  const entry = resolveCatalogEntry(snapshotEntries, input);
  return entry?.defaultEnabled === true;
}

/** The validated catalog entry itself, for callers that need tier/pause/supply detail. */
export function catalogEntryFor(input: string): TokenizedStockCatalogEntry | null {
  return resolveCatalogEntry(snapshotEntries, input);
}

/** Test helper: snapshot loading is process-static, so tests control inputs via module reset. */
export function resetTokenizedStockCatalogForTest(): void {
  // Snapshot-backed catalog is immutable within the process - nothing to reset. The export is
  // kept so existing tests that call it keep compiling.
}
