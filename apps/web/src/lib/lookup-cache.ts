import type { AccountLookup } from "./account-lookup";
import type { Platform } from "./platforms";
import { lookupAccount } from "./platform-services";

const MAX_ENTRIES = 500;
const POSITIVE_TTL_MS = 60_000;
const NEGATIVE_TTL_MS = 15_000;

const cache = new Map<string, { at: number; result: AccountLookup }>();

/**
 * Short-TTL cache in front of `lookupAccount` for unauthenticated claim checks, so a burst of lookups
 * for the same handle never re-hits the paid social APIs. Positive answers live 60s, misses 15s, and
 * the map is bounded so it cannot grow without limit.
 */
export async function cachedLookupAccount(platform: Platform, handle: string): Promise<AccountLookup> {
  const key = `${platform}:${handle.toLowerCase()}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit) {
    const ttl = hit.result.ok ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
    if (now - hit.at < ttl) return hit.result;
    cache.delete(key);
  }
  const result = await lookupAccount(platform, handle);
  if (cache.size >= MAX_ENTRIES) {
    for (const [k, v] of cache) {
      const ttl = v.result.ok ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
      if (now - v.at >= ttl) cache.delete(k);
    }
    if (cache.size >= MAX_ENTRIES) cache.clear();
  }
  cache.set(key, { at: now, result });
  return result;
}
