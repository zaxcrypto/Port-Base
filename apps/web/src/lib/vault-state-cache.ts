import { coalesceInFlight } from "./server-coalesce";

/**
 * Short per-user TTL cache for GET /api/vaults/state: the payload is a bundle of Morpho
 * on-chain reads (~5s), so near-instant reloads and the post-action refetch share one
 * answer. Only successful results are cached; /api/vaults/action invalidates the entry
 * after a confirmed transaction so the next read is always fresh.
 */
const VAULT_STATE_TTL_MS = 8_000;

const cache = new Map<string, { at: number; value: unknown }>();

export function cachedVaultState<T>(userId: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < VAULT_STATE_TTL_MS) return Promise.resolve(hit.value as T);
  return coalesceInFlight(`vault-state:${userId}`, async () => {
    const value = await load();
    cache.set(userId, { at: Date.now(), value });
    return value;
  });
}

export function invalidateVaultStateCache(userId: string): void {
  cache.delete(userId);
}
