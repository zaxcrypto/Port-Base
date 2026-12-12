/**
 * Server-side in-flight request coalescer for hot API routes.
 *
 * Strictly deduplicates concurrent in-flight promises for the exact same key and deletes the
 * entry immediately on settlement. Zero post-completion TTL caching is kept here, so auth,
 * lock, and live-call verdicts always reflect fresh server state for sequential requests.
 */

const inflight = new Map<string, Promise<unknown>>();

export function coalesceInFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = (async () => {
    try {
      return await fn();
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, promise);
  return promise;
}

export function inFlightCoalesceCount(): number {
  return inflight.size;
}
