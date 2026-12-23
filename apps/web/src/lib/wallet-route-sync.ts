import type { NetworkMode } from "./network-mode";

/**
 * Per-instance in-flight request coalescing and short 60s TTL response cache for `/api/wallet`.
 * Keyed strictly by `(userId, networkMode)` so concurrent UI mounts, tab-focus wakes, or
 * multi-component boots share ONE upstream Circle/RPC fetch instead of triggering 429 storms.
 * Wallet events (send/swap/claim/bridge/gateway/webhook) drop the entry eagerly via
 * `deleteWalletRouteSyncEntriesForUser`, so a write never leaves a stale balance inside the window.
 */
export const WALLET_ROUTE_SYNC_TTL_MS = 60_000;
const MAX_ENTRIES = 2_000;

interface CacheEntry<T> {
  value: T;
  storedAt: number;
}

const globalForRouteSync = globalThis as unknown as {
  __fazerWalletRouteSyncCache?: Map<string, CacheEntry<unknown>>;
  __fazerWalletRouteSyncInFlight?: Map<string, Promise<unknown>>;
};

function getCache(): Map<string, CacheEntry<unknown>> {
  if (!globalForRouteSync.__fazerWalletRouteSyncCache) {
    globalForRouteSync.__fazerWalletRouteSyncCache = new Map();
  }
  return globalForRouteSync.__fazerWalletRouteSyncCache;
}

function getInFlight(): Map<string, Promise<unknown>> {
  if (!globalForRouteSync.__fazerWalletRouteSyncInFlight) {
    globalForRouteSync.__fazerWalletRouteSyncInFlight = new Map();
  }
  return globalForRouteSync.__fazerWalletRouteSyncInFlight;
}

function syncKey(userId: string, mode: NetworkMode): string {
  return `${mode}:${userId}`;
}

export async function runCoalescedWalletSync<T>(
  userId: string,
  mode: NetworkMode,
  loader: () => Promise<T>,
  opts: { force?: boolean; ttlMs?: number; now?: () => number } = {},
): Promise<{ value: T; cacheHit: boolean; coalesced: boolean }> {
  const key = syncKey(userId, mode);
  const now = opts.now ?? Date.now;
  const ttlMs = opts.ttlMs ?? WALLET_ROUTE_SYNC_TTL_MS;
  const cache = getCache();
  const inFlight = getInFlight();

  if (!opts.force) {
    const cached = cache.get(key) as CacheEntry<T> | undefined;
    if (cached && now() - cached.storedAt < ttlMs) {
      return { value: cached.value, cacheHit: true, coalesced: false };
    }
    const pending = inFlight.get(key) as Promise<T> | undefined;
    if (pending) {
      const value = await pending;
      return { value, cacheHit: false, coalesced: true };
    }
  }

  const run = loader()
    .then((value) => {
      if (inFlight.get(key) !== run) return value;
      cache.delete(key);
      cache.set(key, { value, storedAt: now() });
      while (cache.size > MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      return value;
    })
    .finally(() => {
      if (inFlight.get(key) === run) {
        inFlight.delete(key);
      }
    });

  inFlight.set(key, run);
  const value = await run;
  return { value, cacheHit: false, coalesced: false };
}

/**
 * Drops the cached `/api/wallet` response for a user across both network modes. Called by
 * `wallet-events.ts` on every balance-changing event so the next read within the TTL window
 * revalidates against the chain instead of replaying a pre-write snapshot.
 */
export function deleteWalletRouteSyncEntriesForUser(userId: string): void {
  const cache = getCache();
  for (const mode of ["mainnet", "testnet"] as const) {
    const key = syncKey(userId, mode);
    cache.delete(key);
    getInFlight().delete(key);
  }
}

export function clearWalletRouteSyncCacheForTests(): void {
  getCache().clear();
  getInFlight().clear();
}
