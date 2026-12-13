import {
  asXProfilePayload,
  X_PROFILE_CACHE_TTL_MS,
  type XProfileFetchResult,
  type XProfilePayload,
} from "./x-profile-shared.ts";

/**
 * The service worker's half of the X profile widget: the one place fetches happen, so every tab and
 * every content script shares a single cache. Three layers, cheapest first: worker memory, then
 * chrome.storage.session (survives the worker's 30-second suspension), then one network fetch with
 * in-flight deduplication, so even a burst of messages for the same handle can only ever produce
 * one request. Answers are public data and carry no cookies or credentials.
 */

interface CacheEntry {
  at: number;
  result: { status: number; payload: XProfilePayload };
}

export interface XProfileServiceDeps {
  fetcher: (handle: string) => Promise<{ status: number; body: unknown }>;
  readSession: (key: string) => Promise<unknown>;
  writeSession: (key: string, value: unknown) => Promise<void>;
  now: () => number;
}

const sessionKey = (handle: string) => `xprofile:${handle}`;

/** Short negative backoff after a failed fetch so a multi-tab burst never hammers the site during an outage or 429. */
export const ERROR_COOLDOWN_MS = 15_000;

export function createXProfileService(deps: XProfileServiceDeps): {
  get(handle: string): Promise<XProfileFetchResult>;
} {
  const memory = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<XProfileFetchResult>>();
  // Memory only: a failed answer is held back for ERROR_COOLDOWN_MS, never persisted to session.
  const lastErrorAt = new Map<string, { at: number; status: number }>();

  const fresh = (entry: CacheEntry | null): CacheEntry | null =>
    entry && deps.now() - entry.at < X_PROFILE_CACHE_TTL_MS ? entry : null;

  const asEntry = (value: unknown): CacheEntry | null => {
    if (typeof value !== "object" || value === null) return null;
    const candidate = value as { at?: unknown; result?: unknown };
    if (typeof candidate.at !== "number" || typeof candidate.result !== "object" || candidate.result === null) return null;
    const result = candidate.result as { status?: unknown; payload?: unknown };
    if (typeof result.status !== "number") return null;
    const payload = asXProfilePayload(result.payload);
    if (!payload) return null;
    return { at: candidate.at, result: { status: result.status, payload } };
  };

  async function fetchAndCache(handle: string): Promise<XProfileFetchResult> {
    let status = 0;
    let payload: XProfilePayload | null = null;
    try {
      const response = await deps.fetcher(handle);
      status = response.status;
      payload = asXProfilePayload(response.body);
    } catch {
      status = 0;
    }
    // Only clean 200 payloads are cached: rate limits and errors must retry on the next view, never stick.
    if (status === 200 && payload) {
      const entry: CacheEntry = { at: deps.now(), result: { status, payload } };
      memory.set(handle, entry);
      lastErrorAt.delete(handle);
      await deps.writeSession(sessionKey(handle), entry).catch(() => {});
      return { ok: true, status, payload, cached: false };
    }
    lastErrorAt.set(handle, { at: deps.now(), status });
    return { ok: false, status, payload: null, cached: false };
  }

  return {
    get(handle: string): Promise<XProfileFetchResult> {
      const key = handle.toLowerCase();
      const hit = fresh(memory.get(key) ?? null);
      if (hit) return Promise.resolve({ ok: true, status: hit.result.status, payload: hit.result.payload, cached: true });

      // Inside the error cooldown the last failure is replayed without touching the network;
      // it expires on its own, so nothing is ever stuck in error.
      const err = lastErrorAt.get(key);
      if (err && deps.now() - err.at < ERROR_COOLDOWN_MS) {
        return Promise.resolve({ ok: false, status: err.status, payload: null, cached: true });
      }

      const pending = inFlight.get(key);
      if (pending) return pending;

      const task = (async (): Promise<XProfileFetchResult> => {
        const stored = asEntry(await deps.readSession(sessionKey(key)).catch(() => null));
        const sessionHit = stored && fresh(stored);
        if (sessionHit) {
          memory.set(key, sessionHit);
          return { ok: true, status: sessionHit.result.status, payload: sessionHit.result.payload, cached: true };
        }
        return fetchAndCache(key);
      })();

      inFlight.set(key, task);
      const clear = () => {
        if (inFlight.get(key) === task) inFlight.delete(key);
      };
      void task.then(clear, clear);
      return task;
    },
  };
}

/** The exact payload the worker's fetch sends: no credentials, public cacheable read. */
export function xProfileEndpointUrl(origin: string, handle: string): string {
  const url = new URL("/api/public/x-profile", origin);
  url.searchParams.set("handle", handle);
  return url.toString();
}
