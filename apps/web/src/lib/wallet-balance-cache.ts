/**
 * Per-instance in-memory cache of the last-known multichain balance snapshot per user,
 * keyed by (userId, networkMode).
 *
 * Design choice: a plain per-instance Map rather than a new Drizzle table. Snapshots are
 * purely an optimization - the source of truth is the chain itself, and every real
 * balance-changing action (Circle webhook, bridge burn/claim, payment, gateway mint)
 * emits an in-process wallet event that forces a full revalidation and overwrites the
 * cache. A DB table would persist snapshots across instances but add a write per refresh
 * and a read per connect for data that is repopulated lazily on cold start anyway.
 *
 * Because wallet events do not propagate across serverless instances, staleness is bounded
 * by WALLET_SNAPSHOT_TTL_MS: a connect whose snapshot is older than the TTL serves the
 * cached snapshot immediately (fast paint) and then runs one full fan-out revalidation.
 */
export const WALLET_SNAPSHOT_TTL_MS = 300_000; // 5 minutes

/** Circle chain-wallet listing barely changes; reuse one read across connects for 5 minutes. */
export const CHAIN_WALLET_LIST_TTL_MS = 300_000; // 5 minutes

export interface WalletBalanceSnapshot {
  balance: string;
  solanaAddress?: string;
  evmChainAddress?: string;
  multichain: Record<string, { usdc: number; gas: number }>;
  /** Epoch ms when the chain read behind `balance` was initiated; replayed to clients on connect. */
  balanceReadAt?: number;
  updatedAt: number;
}

const MAX_ENTRIES = 1_000;

const globalForBalanceCache = globalThis as unknown as {
  __fazerWalletBalanceCache?: Map<string, WalletBalanceSnapshot>;
};

function getCache(): Map<string, WalletBalanceSnapshot> {
  if (!globalForBalanceCache.__fazerWalletBalanceCache) {
    globalForBalanceCache.__fazerWalletBalanceCache = new Map();
  }
  return globalForBalanceCache.__fazerWalletBalanceCache;
}

function key(userId: string, mode: string): string {
  return `${mode}:${userId}`;
}

export function getWalletBalanceSnapshot(userId: string, mode: string): WalletBalanceSnapshot | null {
  return getCache().get(key(userId, mode)) ?? null;
}

export function isWalletBalanceSnapshotFresh(snapshot: WalletBalanceSnapshot, now = Date.now()): boolean {
  return now - snapshot.updatedAt < WALLET_SNAPSHOT_TTL_MS;
}

export function setWalletBalanceSnapshot(
  userId: string,
  mode: string,
  snapshot: Omit<WalletBalanceSnapshot, "updatedAt">,
): void {
  const cache = getCache();
  const k = key(userId, mode);
  cache.delete(k); // refresh insertion order for eviction
  cache.set(k, { ...snapshot, updatedAt: Date.now() });
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Test-only helper: clears the whole per-instance cache. */
export function clearWalletBalanceCacheForTests(): void {
  getCache().clear();
}

/**
 * Drops every cached snapshot for a user (all network modes). Called when a balance-changing
 * event arrives so no instance can serve a pre-event snapshot as "fresh" on the next
 * cache-first connect - the connect revalidates against the chain instead.
 */
export function deleteWalletBalanceSnapshotsForUser(userId: string): void {
  const cache = getCache();
  for (const k of cache.keys()) {
    if (k.endsWith(`:${userId}`)) cache.delete(k);
  }
}
