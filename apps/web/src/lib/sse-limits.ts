/**
 * Per-instance concurrency caps for Server-Sent Events streams. The per-minute rate limit on stream
 * routes bounds *new* connections, but each stream lives up to 50 seconds, so without a concurrency
 * cap a single account can hold dozens of simultaneous streams (each polling upstream APIs or holding
 * listeners), and a multi-user flood can grow instance memory without bound. Leases are per-instance
 * in-memory: serverless instances each enforce their own ceiling, which is exactly where the memory
 * and upstream-polling cost lives.
 */

/** Most simultaneous streams one user may hold on a single route+instance. */
export const SSE_MAX_CONCURRENT_PER_USER = 2;
/** Most simultaneous streams across all users on a single route+instance. */
export const SSE_MAX_CONCURRENT_GLOBAL = 400;

export interface SseLease {
  release: () => void;
}

interface SseSlotEntry {
  release: () => void;
  onEvict?: () => void;
}

const entriesByUser = new Map<string, SseSlotEntry[]>();
const globalCounts = new Map<string, number>();

function dec(map: Map<string, number>, key: string): void {
  const next = (map.get(key) ?? 0) - 1;
  if (next <= 0) map.delete(key);
  else map.set(key, next);
}

/**
 * Takes a stream slot for `(route, userId)`. At the per-user ceiling the oldest stream is evicted
 * first when it registered an `onEvict` close hook; without that hook the new connection is rejected
 * rather than leaking an untracked stream. `release()` is idempotent, so cleanup paths may call it
 * defensively.
 */
export function acquireSseSlot(route: string, userId: string, opts?: { onEvict?: () => void }): SseLease | null {
  const userKey = `${route}:${userId}`;
  const existing = entriesByUser.get(userKey);

  if (existing && existing.length >= SSE_MAX_CONCURRENT_PER_USER) {
    const oldest = existing[0];
    if (!oldest?.onEvict) return null;
    oldest.release();
    try {
      oldest.onEvict();
    } catch {
      // Stream close hooks are best-effort; lease eviction itself is already complete.
    }
  }

  if ((globalCounts.get(route) ?? 0) >= SSE_MAX_CONCURRENT_GLOBAL) return null;

  const entries = entriesByUser.get(userKey) ?? [];
  if (!entriesByUser.has(userKey)) entriesByUser.set(userKey, entries);

  let released = false;
  const entry: SseSlotEntry = {
    release() {
      if (released) return;
      released = true;
      const liveEntries = entriesByUser.get(userKey);
      if (liveEntries) {
        const index = liveEntries.indexOf(entry);
        if (index >= 0) liveEntries.splice(index, 1);
        if (liveEntries.length === 0) entriesByUser.delete(userKey);
      }
      dec(globalCounts, route);
    },
    ...(opts?.onEvict ? { onEvict: opts.onEvict } : {}),
  };
  entries.push(entry);
  globalCounts.set(route, (globalCounts.get(route) ?? 0) + 1);
  return { release: entry.release };
}

/** Test hook: drops every lease entry and counter. */
export function resetSseLimitsForTests(): void {
  entriesByUser.clear();
  globalCounts.clear();
}
