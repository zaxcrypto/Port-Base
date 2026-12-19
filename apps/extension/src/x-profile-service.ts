import {
  asXProfilePayload,
  X_PROFILE_CACHE_MAX_ENTRIES,
  X_PROFILE_CACHE_TTL_MS,
  X_PROFILE_EMPTY_CACHE_TTL_MS,
  X_USER_ID,
  type XProfileFetchResult,
  type XProfileNetworkMode,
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
  fetcher: (handle: string, xUserId: string | null, networkMode: XProfileNetworkMode, opts?: { force?: boolean }) => Promise<{ status: number; body: unknown }>;
  readSession: (key: string) => Promise<unknown>;
  writeSession: (key: string, value: unknown) => Promise<void>;
  /** Optional session pruning for invalidate(): keys removed wholesale, no per-key value reads. */
  removeSession?: (keys: string[]) => Promise<void>;
  listSessionKeys?: () => Promise<string[]>;
  /** Bound on cached profile entries in memory and session storage; defaults to X_PROFILE_CACHE_MAX_ENTRIES. */
  maxEntries?: number;
  now: () => number;
}

const sessionKey = (handle: string) => `xprofile:${handle}`;

/** A mode+handle+ID triple caches separately: a pre-ID or cross-mode answer must never satisfy a later request. */
const cacheKey = (handle: string, xUserId: string | null, networkMode: XProfileNetworkMode) =>
  `${networkMode}:${handle.toLowerCase()}:${xUserId ?? ""}`;

/** Short negative backoff after a failed fetch so a multi-tab burst never hammers the site during an outage or 429. */
export const ERROR_COOLDOWN_MS = 15_000;

export interface XProfileInvalidateOptions {
  handle?: string | null;
  networkMode?: XProfileNetworkMode | null;
}

export function createXProfileService(deps: XProfileServiceDeps): {
  get(handle: string, xUserId?: string | null, networkMode?: XProfileNetworkMode, opts?: { force?: boolean }): Promise<XProfileFetchResult>;
  /** Drops matching cache entries (all of them when no filter is given) so the next get() fetches fresh. */
  invalidate(opts?: XProfileInvalidateOptions): Promise<void>;
} {
  const memory = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<XProfileFetchResult>>();
  // Memory only: a failed answer is held back for ERROR_COOLDOWN_MS, never persisted to session.
  const lastErrorAt = new Map<string, { at: number; status: number }>();
  // Insertion-ordered session keys written by this worker, so the LRU bound can prune oldest first.
  const sessionOrder: string[] = [];
  const maxEntries = deps.maxEntries ?? X_PROFILE_CACHE_MAX_ENTRIES;
  // Bumped on invalidate(): a fetch started before the bump must never repopulate the dropped entry.
  let cacheEpoch = 0;

  /** Active payloads (connected or pending money) stay fresh 2m; empty unlinked answers 15m. */
  const ttlForPayload = (payload: XProfilePayload): number =>
    payload.connected || payload.pendingCount > 0 ? X_PROFILE_CACHE_TTL_MS : X_PROFILE_EMPTY_CACHE_TTL_MS;

  const fresh = (entry: CacheEntry | null): CacheEntry | null =>
    entry && deps.now() - entry.at < ttlForPayload(entry.result.payload) ? entry : null;

  /** Sets a memory entry at MRU position and evicts least-recently-used keys beyond the bound. */
  const remember = (key: string, entry: CacheEntry): void => {
    memory.delete(key);
    memory.set(key, entry);
    while (memory.size > maxEntries) {
      const oldest = memory.keys().next().value;
      if (oldest === undefined) break;
      memory.delete(oldest);
    }
  };

  /** Records one session write and prunes the oldest `xprofile:*` keys past the bound. */
  const writeSession = async (key: string, entry: CacheEntry): Promise<void> => {
    const sKey = sessionKey(key);
    await deps.writeSession(sKey, entry);
    const at = sessionOrder.indexOf(sKey);
    if (at !== -1) sessionOrder.splice(at, 1);
    sessionOrder.push(sKey);
    if (sessionOrder.length > maxEntries && deps.removeSession) {
      const doomed = sessionOrder.splice(0, sessionOrder.length - maxEntries);
      if (doomed.length > 0) await deps.removeSession(doomed).catch(() => {});
    } else {
      sessionOrder.splice(0, Math.max(0, sessionOrder.length - maxEntries));
    }
  };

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

  async function fetchAndCache(key: string, handle: string, xUserId: string | null, networkMode: XProfileNetworkMode, force = false): Promise<XProfileFetchResult> {
    const epoch = cacheEpoch;
    let status = 0;
    let payload: XProfilePayload | null = null;
    try {
      const response = await deps.fetcher(handle, xUserId, networkMode, { force });
      status = response.status;
      payload = asXProfilePayload(response.body);
    } catch {
      status = 0;
    }
    // Only clean 200 payloads are cached: rate limits and errors must retry on the next view, never stick.
    // An invalidate() that landed mid-flight wins: this pre-settlement answer is already stale.
    if (status === 200 && payload && epoch === cacheEpoch) {
      const entry: CacheEntry = { at: deps.now(), result: { status, payload } };
      remember(key, entry);
      lastErrorAt.delete(key);
      await writeSession(key, entry).catch(() => {});
      return { ok: true, status, payload, cached: false };
    }
    lastErrorAt.set(key, { at: deps.now(), status });
    return { ok: false, status, payload: null, cached: false };
  }

  return {
    get(
      handle: string,
      xUserId: string | null = null,
      networkMode: XProfileNetworkMode = "mainnet",
      opts?: { force?: boolean },
    ): Promise<XProfileFetchResult> {
      const key = cacheKey(handle, xUserId, networkMode);
      // A settlement just landed: skip every cache layer so the fresh answer replaces the stale
      // pending list in memory and session storage, never stacking behind a cached miss.
      if (opts?.force === true) return fetchAndCache(key, handle, xUserId, networkMode, true);
      const hit = fresh(memory.get(key) ?? null);
      if (hit) {
        remember(key, hit);
        return Promise.resolve({ ok: true, status: hit.result.status, payload: hit.result.payload, cached: true });
      }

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
          remember(key, sessionHit);
          return { ok: true, status: sessionHit.result.status, payload: sessionHit.result.payload, cached: true };
        }
        return fetchAndCache(key, handle, xUserId, networkMode);
      })();

      inFlight.set(key, task);
      const clear = () => {
        if (inFlight.get(key) === task) inFlight.delete(key);
      };
      void task.then(clear, clear);
      return task;
    },

    async invalidate(opts?: XProfileInvalidateOptions): Promise<void> {
      cacheEpoch += 1;
      const wantHandle = opts?.handle ? opts.handle.toLowerCase() : null;
      const wantMode = opts?.networkMode ?? null;
      const matches = (key: string): boolean => {
        // Keys are `${networkMode}:${handle}:${xUserId}` - match by mode prefix and/or handle segment.
        if (wantMode !== null && !key.startsWith(`${wantMode}:`)) return false;
        if (wantHandle !== null) {
          const rest = key.slice(key.indexOf(":") + 1);
          const handlePart = rest.slice(0, rest.lastIndexOf(":"));
          if (handlePart !== wantHandle) return false;
        }
        return true;
      };
      for (const map of [memory, lastErrorAt] as Map<string, unknown>[]) {
        for (const key of [...map.keys()]) if (matches(key)) map.delete(key);
      }
      for (const key of [...inFlight.keys()]) if (matches(key)) inFlight.delete(key);
      for (let i = sessionOrder.length - 1; i >= 0; i -= 1) {
        const key = sessionOrder[i]!;
        if (key.startsWith("xprofile:") && matches(key.slice("xprofile:".length))) sessionOrder.splice(i, 1);
      }
      if (deps.listSessionKeys && deps.removeSession) {
        const keys = await deps.listSessionKeys().catch(() => [] as string[]);
        const doomed = keys.filter((key) => key.startsWith("xprofile:") && matches(key.slice("xprofile:".length)));
        if (doomed.length > 0) await deps.removeSession(doomed).catch(() => {});
      }
    },
  };
}

/** The exact payload the worker's fetch sends: no credentials, public cacheable read. */
export function xProfileEndpointUrl(
  origin: string,
  handle: string,
  xUserId?: string | null,
  networkMode: XProfileNetworkMode = "mainnet",
): string {
  const url = new URL("/api/public/x-profile", origin);
  url.searchParams.set("handle", handle);
  if (typeof xUserId === "string" && X_USER_ID.test(xUserId)) url.searchParams.set("xUserId", xUserId);
  url.searchParams.set("networkMode", networkMode === "testnet" ? "testnet" : "mainnet");
  return url.toString();
}
