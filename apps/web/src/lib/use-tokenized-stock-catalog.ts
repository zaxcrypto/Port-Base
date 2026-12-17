"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { getActiveUserId, onActiveUserChange } from "@/lib/active-user";
import { dedupedJsonMeta } from "@/lib/api/shared-fetch";
import { appLockBlocksLiveReads } from "@/lib/use-live-wallet";
import type { TokenizedStockCatalogListEntry } from "@/lib/tokenized-stock-catalog";

/**
 * Client binding over /api/tokenized-stock-catalog: the validated tiered B20 registry backing
 * the Manage Assets drawer and the mainnet portfolio list. Shares the deduped-fetch pattern of
 * the stocks hook so concurrent surfaces collapse into one request.
 *
 * Persistent stale-while-revalidate caching: the catalog is public reference data (identical
 * for every user, refreshed only by the manual sync script), so it is cached in localStorage
 * and served INSTANTLY on the next visit - no more 1-2 seconds of USDC/ETH-only portfolio or a
 * skeleton Manage Assets sheet while the network roundtrip happens. The fresh fetch always
 * runs in the background and quietly replaces the cache, so a re-synced catalog propagates
 * within seconds without ever blocking a render.
 */

const CATALOG_URL = "/api/tokenized-stock-catalog";
const CATALOG_SHARED_TTL_MS = 60_000;
// v2: the Phase 0 live-only catalog supersedes v1 caches that still carry dormant zero-supply rows.
const CATALOG_CACHE_KEY = "fazer:tokenized-stock-catalog:v2";

interface CatalogResponse {
  entries: TokenizedStockCatalogListEntry[];
  asOf: string;
}

/** Reads the persisted catalog cache, validating just enough shape to never serve garbage. */
function readCachedCatalog(): CatalogResponse | null {
  try {
    const raw = window.localStorage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CatalogResponse;
    if (!parsed || !Array.isArray(parsed.entries) || parsed.entries.length === 0) return null;
    if (typeof parsed.entries[0]?.symbol !== "string" || typeof parsed.entries[0]?.contractAddress !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedCatalog(data: CatalogResponse): void {
  try {
    window.localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(data));
  } catch {
    // Quota or privacy-mode failures must never break the catalog - memory state still serves.
  }
}

/** Module-level cache copy: even without localStorage the first load of the session is shared. */
let memoryCache: CatalogResponse | null = null;

/**
 * Client snapshot for the external-store read below. Memoized through `memoryCache` so the
 * snapshot identity is stable across reads, which useSyncExternalStore requires.
 */
function catalogClientSnapshot(): CatalogResponse | null {
  if (memoryCache) return memoryCache;
  const cached = readCachedCatalog();
  if (cached) memoryCache = cached;
  return cached;
}

function catalogServerSnapshot(): CatalogResponse | null {
  return null;
}

function subscribeToCatalogCache(): () => void {
  // Same-tab writes land together with the fetch result in hook state, so no re-render trigger
  // is needed here; the store only seeds the very first frame before any network response.
  return () => {};
}

export function useTokenizedStockCatalog(enabled = true) {
  const [userId, setUserId] = useState<string | null>(() => getActiveUserId());
  const [state, setState] = useState<{ data: CatalogResponse | null; error: boolean }>({ data: null, error: false });

  useEffect(() => onActiveUserChange(setUserId), []);

  // The persistent cache is an external store, so it is read with useSyncExternalStore: React
  // serves the (empty) server snapshot through SSR and hydration, then synchronously re-reads
  // the client snapshot before the first paint - rows materialize in the first visible frame
  // with zero skeleton flash and zero hydration mismatch. The freshly fetched catalog always
  // takes precedence once it lands.
  const cached = useSyncExternalStore(subscribeToCatalogCache, catalogClientSnapshot, catalogServerSnapshot);

  const reload = useCallback(async () => {
    if (!enabled || !userId) return;
    if (appLockBlocksLiveReads()) return;
    try {
      const { status, data } = await dedupedJsonMeta<CatalogResponse>(CATALOG_URL, {
        ttlMs: CATALOG_SHARED_TTL_MS,
        timeoutMs: 12_000,
      });
      if (status < 200 || status >= 300 || !data || !Array.isArray(data.entries)) throw new Error(String(status));
      memoryCache = data;
      writeCachedCatalog(data);
      setState({ data, error: false });
    } catch {
      setState((current) => ({ data: current.data, error: true }));
    }
  }, [enabled, userId]);

  useEffect(() => {
    if (!enabled || !userId) return;
    const timer = window.setTimeout(() => void reload(), 0);
    return () => window.clearTimeout(timer);
  }, [enabled, userId, reload]);

  const effectiveData = state.data ?? cached;
  const entries = effectiveData?.entries ?? [];
  // "Cold" means genuinely nothing anywhere: no cache, no fetch result yet. With a warm cache
  // the catalog is never in a loading state, so warm opens render rows in the first frame.
  const loading = enabled && userId !== null && effectiveData === null && !state.error;
  return { entries, loading, error: state.error, reload };
}
