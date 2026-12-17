#!/usr/bin/env node
/**
 * sync-tokenized-stocks.mjs - builds Fazer's stored local asset catalog for Coinbase
 * Tokenized Stocks (Base B20).
 *
 * What it does:
 *   1. Paginates the official bulk list endpoint atomically - any page failure aborts the
 *      whole sync and the last good snapshot is never overwritten with partial data.
 *   2. Verifies every contract address against the pinned Base B20 prefix
 *      0xb200000000000000000000 (case-insensitive). Foreign contracts are dropped and reported,
 *      never trusted.
 *   3. Downloads every asset icon locally under public/assets/tokenized-stocks/ with polite
 *      concurrency, retries and backoff. Symbols that already ship a sharp local Fazer brand
 *      icon keep it instead of the downloaded one.
 *   4. Excludes zero-supply (dormant, never-minted) tokens from the snapshot entirely - the
 *      runtime catalog only ever carries live assets, and re-syncing picks a token up
 *      automatically once its onchain supply turns positive.
 *   5. Writes the full metadata snapshot (description, ISINs, prospectus, supply, multiplier,
 *      nav, pause state) atomically to src/lib/generated/tokenized-stocks-catalog.json.
 *
 * Runtime never calls Coinbase for the catalog - this script IS the refresh path.
 * Usage: node scripts/sync-tokenized-stocks.mjs [--skip-icons]
 */

import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const SNAPSHOT_PATH = path.join(WEB_ROOT, "src", "lib", "generated", "tokenized-stocks-catalog.json");
const ICON_MAP_PATH = path.join(WEB_ROOT, "src", "lib", "generated", "tokenized-stock-icons.json");
const REGISTRY_PATH = path.join(WEB_ROOT, "src", "lib", "generated", "tokenized-stock-registry.json");
const ICON_DIR = path.join(WEB_ROOT, "public", "assets", "tokenized-stocks");
const ICON_PUBLIC_PREFIX = "/assets/tokenized-stocks";

const API_BASE = "https://api.coinbase.com/v1/tokenized-stocks";
const B20_PREFIX = "0xb200000000000000000000";
const PAGE_SIZE = 500;
const MAX_PAGES = 20;
const PAGE_TIMEOUT_MS = 15_000;

/**
 * Tier 1 primaries, mirrored from src/lib/tokenized-stock-catalog.ts (the mjs script cannot
 * import the TS lib). Keep both lists in sync - a Tier 1 addition lands in both files.
 */
const TIER1_SYMBOLS = new Set([
  "NFLXc", "METAc", "AMZNc", "NVDAc", "AAPLc", "MCDc", "MSFTc", "TSLAc", "SPCXc", "GOOGLc",
  "CRCLc", "SNDKc", "ORCLc", "PLTRc", "AMDc", "NOWc", "MSTRc", "ANTc",
]);

const ICON_CONCURRENCY = 6;
const ICON_RETRIES = 4;
const ICON_TIMEOUT_MS = 12_000;

/**
 * Sharp local brand icons already shipped in /public/tokens - these win over the downloaded
 * artwork because they are already optimized for Fazer's squircle tiles. Keyed by canonical symbol.
 */
const LOCAL_SHARP_ICONS = {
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

const SKIP_ICONS = process.argv.includes("--skip-icons");

function isB20(address) {
  return typeof address === "string" && address.toLowerCase().startsWith(B20_PREFIX);
}

function bareTicker(symbol) {
  return symbol.length > 1 && symbol.endsWith("c") ? symbol.slice(0, -1) : symbol;
}

function assetTypeOf(underlying) {
  if (underlying === "etf") return "etf";
  if (underlying === "common_stock" || underlying === "adr") return "stock";
  return "other";
}

/** Sniffs the real image format from magic bytes; returns null for non-images. */
function sniffImageExtension(buf) {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  const head = buf.toString("utf8", 0, Math.min(buf.length, 256)).trimStart();
  if (head.startsWith("<svg") || head.startsWith("<?xml")) return "svg";
  return null;
}

async function fetchJson(url, timeoutMs) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

/** Paginates the bulk list until next_page_token is omitted. Fail-closed: throws on any error. */
async function fetchAllPages() {
  const all = [];
  let pageToken = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(API_BASE);
    url.searchParams.set("page_size", String(PAGE_SIZE));
    url.searchParams.set("include_zero_supply", "true");
    if (pageToken) url.searchParams.set("page_token", pageToken);
    let json;
    try {
      json = await fetchJson(url.toString(), PAGE_TIMEOUT_MS);
    } catch (err) {
      throw new Error(`page ${page + 1} failed (${err instanceof Error ? err.message : String(err)}) - aborting sync, last good snapshot retained`);
    }
    if (!json || !Array.isArray(json.tokens)) {
      throw new Error(`page ${page + 1} malformed (no tokens array) - aborting sync, last good snapshot retained`);
    }
    all.push(...json.tokens);
    pageToken = typeof json.next_page_token === "string" && json.next_page_token.length > 0 ? json.next_page_token : null;
    if (!pageToken) return all;
  }
  throw new Error(`pagination exceeded ${MAX_PAGES} pages - aborting fail-closed`);
}

async function downloadIcon(symbol, url) {
  let lastError = null;
  for (let attempt = 0; attempt < ICON_RETRIES; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(ICON_TIMEOUT_MS), cache: "no-store", redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 32) throw new Error("suspiciously small payload");
      const ext = sniffImageExtension(buf);
      if (!ext) throw new Error("payload is not a recognized image");
      const fileName = `${symbol.toLowerCase()}.${ext}`;
      await writeFile(path.join(ICON_DIR, fileName), buf);
      return `${ICON_PUBLIC_PREFIX}/${fileName}`;
    } catch (err) {
      lastError = err;
      // Rate limits get a much longer cool-down than transient network errors; without this
      // the retry burst re-trips the same 429 that failed the attempt.
      const isRateLimit = err instanceof Error && err.message.includes("429");
      const base = isRateLimit ? 4_000 * (attempt + 1) : 400 * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, base + Math.random() * 300));
    }
  }
  return { error: lastError instanceof Error ? lastError.message : String(lastError) };
}

/** Tiny worker pool so 529 icon downloads never fan out into a burst. */
async function mapPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let index = 0;
  async function run() {
    while (index < items.length) {
      const current = index++;
      results[current] = await worker(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return results;
}

async function main() {
  const startedAt = Date.now();
  console.log("[sync] fetching tokenized-stocks catalog from Coinbase...");
  const raw = await fetchAllPages();
  console.log(`[sync] fetched ${raw.length} raw tokens across all pages`);

  // Dedupe by canonical lowercase contract, first occurrence wins.
  const seen = new Set();
  const unique = [];
  for (const token of raw) {
    const key = (token.contract_address ?? "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(token);
  }

  // Impostor guard: pinned B20 prefix, case-insensitive. Foreign contracts are dropped and
  // reported - never written into the catalog.
  const verified = [];
  const rejected = [];
  for (const token of unique) {
    if (isB20(token.contract_address) && typeof token.symbol === "string" && token.symbol.trim()) {
      verified.push(token);
    } else {
      rejected.push({ symbol: token.symbol ?? null, contract: token.contract_address ?? null });
    }
  }
  if (rejected.length > 0) {
    console.log(`[sync] WARNING: dropped ${rejected.length} non-B20/foreign contracts:`);
    for (const r of rejected.slice(0, 10)) console.log(`  - ${r.symbol} @ ${r.contract}`);
  }
  if (verified.length === 0) {
    throw new Error("validated catalog is empty - refusing to overwrite the last good snapshot");
  }

  // Zero-supply exclusion (Phase 0): only live, actually-minted assets enter the runtime
  // snapshot. Dormant tokens (total_supply 0 or omitted) are dropped here - users never see
  // dead "No supply yet" rows. Because the filter runs on every fresh sync, a token is
  // automatically picked up the moment its onchain supply becomes positive.
  const live = [];
  const dormant = [];
  for (const token of verified) {
    const supply = typeof token.total_supply === "number" && Number.isFinite(token.total_supply) ? token.total_supply : 0;
    (supply > 0 ? live : dormant).push(token);
  }
  if (live.length === 0) {
    throw new Error("no positive-supply assets in validated catalog - refusing to overwrite the last good snapshot");
  }
  console.log(`[sync] zero-supply exclusion: ${dormant.length} dormant dropped, ${live.length} live kept`);

  await mkdir(ICON_DIR, { recursive: true });
  await mkdir(path.dirname(SNAPSHOT_PATH), { recursive: true });

  // Icons: sharp local brand icons win; everything else downloads with a worker pool.
  let iconStats = { sharp: 0, downloaded: 0, fallback: 0 };
  const iconPaths = new Map();
  if (SKIP_ICONS) {
    console.log("[sync] --skip-icons: reusing existing snapshot icon paths where present");
    let previous = {};
    try {
      previous = Object.fromEntries((JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8")).assets ?? []).map((a) => [a.symbol, a.iconPath ?? null]));
    } catch {}
    for (const token of live) {
      const symbol = token.symbol.trim();
      iconPaths.set(symbol, LOCAL_SHARP_ICONS[symbol] ?? previous[symbol] ?? null);
      if (LOCAL_SHARP_ICONS[symbol]) iconStats.sharp++;
    }
  } else {
    const downloadQueue = [];
    for (const token of live) {
      const symbol = token.symbol.trim();
      if (LOCAL_SHARP_ICONS[symbol]) {
        iconPaths.set(symbol, LOCAL_SHARP_ICONS[symbol]);
        iconStats.sharp++;
      } else if (typeof token.icon_url === "string" && token.icon_url) {
        const existing = ["png", "jpg", "webp", "svg"].map((ext) => `${symbol.toLowerCase()}.${ext}`).find((file) => existsSync(path.join(ICON_DIR, file)));
        if (existing) {
          iconPaths.set(symbol, `${ICON_PUBLIC_PREFIX}/${existing}`);
          iconStats.downloaded++;
        } else {
          downloadQueue.push({ symbol, url: token.icon_url });
        }
      } else {
        iconPaths.set(symbol, null);
        iconStats.fallback++;
      }
    }
    console.log(`[sync] downloading ${downloadQueue.length} icons (concurrency ${ICON_CONCURRENCY})...`);
    let done = 0;
    await mapPool(downloadQueue, ICON_CONCURRENCY, async ({ symbol, url }) => {
      const result = await downloadIcon(symbol, url);
      done++;
      if (done % 50 === 0) console.log(`[sync] icons: ${done}/${downloadQueue.length}`);
      if (typeof result === "string") {
        iconPaths.set(symbol, result);
        iconStats.downloaded++;
      } else {
        console.log(`[sync] icon fallback for ${symbol}: ${result.error}`);
        iconPaths.set(symbol, null);
        iconStats.fallback++;
      }
    });
  }

  const syncedAt = new Date().toISOString();
  const assets = live.map((token) => {
    const symbol = token.symbol.trim();
    const supply = typeof token.total_supply === "number" && Number.isFinite(token.total_supply) ? token.total_supply : 0;
    const nav = typeof token.nav_price === "number" && Number.isFinite(token.nav_price) ? token.nav_price : null;
    return {
      chainId: 8453,
      network: "base",
      contractAddress: token.contract_address,
      contractKey: token.contract_address.toLowerCase(),
      symbol,
      bareTicker: bareTicker(symbol),
      name: typeof token.name === "string" && token.name ? token.name : symbol,
      description: typeof token.description === "string" ? token.description : "",
      assetType: assetTypeOf(token.underlying_instrument_type),
      underlyingInstrumentType: typeof token.underlying_instrument_type === "string" ? token.underlying_instrument_type : null,
      decimals: typeof token.decimals === "number" ? token.decimals : 8,
      iconPath: iconPaths.get(symbol) ?? null,
      iconUrl: typeof token.icon_url === "string" ? token.icon_url : null,
      isin: typeof token.isin === "string" ? token.isin : null,
      adgmIsin: typeof token.adgm_isin === "string" ? token.adgm_isin : null,
      // Documented deterministic prospectus endpoint shape - the ticker is the canonical symbol.
      prospectusUrl: `${API_BASE}/prospectus/${encodeURIComponent(symbol)}.pdf`,
      firstMintDate: typeof token.first_mint_date === "string" ? token.first_mint_date : null,
      totalSupply: String(supply),
      multiplier: typeof token.multiplier === "number" && Number.isFinite(token.multiplier) && token.multiplier > 0 ? token.multiplier : 1,
      navPrice: nav === null ? null : String(nav),
      navPriceUpdatedAt: typeof token.nav_price_updated_at === "string" ? token.nav_price_updated_at : null,
      pausedFeatures: Array.isArray(token.paused_features) ? token.paused_features.filter((f) => typeof f === "number") : [],
      lastSyncedAt: syncedAt,
    };
  });

  const snapshot = {
    version: 1,
    source: API_BASE,
    syncedAt,
    count: assets.length,
    assets,
  };

  // Atomic write: temp file then rename, so a crash mid-write can never corrupt the snapshot
  // the running server reads.
  const tmpPath = `${SNAPSHOT_PATH}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2));
  renameSync(tmpPath, SNAPSHOT_PATH);

  // Static icon map: bare AND canonical symbol forms to the local icon path. Client surfaces
  // (claim rows, notifications, chat) resolve icons synchronously from this tiny generated
  // map instead of seed-era hardcoded lists - no network, no server-only imports.
  const iconMap = {};
  for (const a of assets) {
    if (!a.iconPath) continue;
    iconMap[a.symbol.toUpperCase()] = a.iconPath;
    iconMap[a.bareTicker.toUpperCase()] = a.iconPath;
  }
  const iconTmp = `${ICON_MAP_PATH}.tmp`;
  writeFileSync(iconTmp, JSON.stringify(iconMap, null, 1));
  renameSync(iconTmp, ICON_MAP_PATH);
  console.log(`[sync] icon map: ${Object.keys(iconMap).length} keys -> ${path.relative(WEB_ROOT, ICON_MAP_PATH)}`);

  // Slim client-safe registry: the minimum chain identity + display metadata for every live
  // asset. Client surfaces (send wizard asset picker, chat-pay rendering, emblems) resolve
  // symbols and contracts synchronously from this generated file without pulling the heavy
  // catalog snapshot into the browser bundle or waiting on a network fetch.
  const registry = assets.map((a) => ({
    symbol: a.symbol,
    bareTicker: a.bareTicker,
    name: a.name,
    contractAddress: a.contractAddress,
    decimals: a.decimals,
    primary: TIER1_SYMBOLS.has(a.symbol),
    icon: a.iconPath,
    transferPaused: a.pausedFeatures.includes(0),
  }));
  const registryTmp = `${REGISTRY_PATH}.tmp`;
  writeFileSync(registryTmp, JSON.stringify(registry, null, 1));
  renameSync(registryTmp, REGISTRY_PATH);
  console.log(`[sync] registry: ${registry.length} assets -> ${path.relative(WEB_ROOT, REGISTRY_PATH)}`);

  const zeroSupply = assets.filter((a) => parseFloat(a.totalSupply) <= 0).length;
  const paused = assets.filter((a) => a.pausedFeatures.includes(0)).length;
  const byType = {};
  for (const a of assets) byType[a.assetType] = (byType[a.assetType] ?? 0) + 1;
  console.log(`[sync] DONE in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  console.log(`[sync] snapshot: ${assets.length} assets -> ${path.relative(WEB_ROOT, SNAPSHOT_PATH)}`);
  console.log(`[sync] asset types: ${JSON.stringify(byType)}`);
  console.log(`[sync] dormant excluded: ${dormant.length} | zero-supply in snapshot: ${zeroSupply} | transfer-paused: ${paused} | impostors dropped: ${rejected.length}`);
  console.log(`[sync] icons: ${iconStats.sharp} sharp local kept, ${iconStats.downloaded} downloaded, ${iconStats.fallback} monogram fallback`);
}

main().catch((err) => {
  console.error(`[sync] FAILED: ${err instanceof Error ? err.message : String(err)}`);
  console.error("[sync] last good snapshot left untouched");
  process.exit(1);
});
