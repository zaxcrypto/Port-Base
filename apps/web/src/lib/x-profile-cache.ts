import { coalesceInFlight } from "./server-coalesce";
import { log } from "./log";

/**
 * The public X-profile payload cache behind `GET /api/public/x-profile`. Three layers, cheapest
 * first: a bounded in-process LRU, then Upstash Redis (shared across Vercel instances), then the
 * loader itself - with `coalesceInFlight` collapsing a burst of misses on the same key into one
 * database read. Redis is strictly best-effort: it is read lazily from the environment, bounded by
 * a 1500ms timeout, and any failure degrades to an uncached lookup rather than failing the request.
 */

/** Connected profiles and handles with pending money cache briefly - freshness wins. */
export const X_PROFILE_ACTIVE_TTL_SECONDS = 60;
export const X_PROFILE_ACTIVE_TTL_MS = 60_000;
/** Unlinked handles with nothing pending cache 5x longer: the hot negative case is the scrape. */
export const X_PROFILE_EMPTY_TTL_SECONDS = 300;
export const X_PROFILE_EMPTY_TTL_MS = 300_000;

/** Per-instance L1 bound: enough for the long tail of handles without unbounded memory. */
const X_PROFILE_L1_MAX_ENTRIES = 2_000;
const UPSTASH_TIMEOUT_MS = 1_500;

export type XProfileNetworkMode = "mainnet" | "testnet";

/** The cache only reads `connected` and `pendingCount` to choose a TTL. */
export interface XProfileCacheablePayload {
  connected: boolean;
  pendingCount: number;
}

/**
 * Executes a batch of Redis commands against one transport and returns each command's `result`
 * slot (null per command on failure). Injectable so unit tests run without network or env vars.
 */
export type RedisTransport = (commands: ReadonlyArray<readonly string[]>) => Promise<unknown[] | null>;

let cachedTransport: RedisTransport | null | undefined;

/**
 * The Upstash REST transport, built once from the environment. Returns null when the vars are
 * absent (local dev, tests) so every caller degrades to L1-only caching without a branch.
 */
function upstashTransport(): RedisTransport | null {
  if (cachedTransport !== undefined) return cachedTransport;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    cachedTransport = null;
    return null;
  }
  const base = url.replace(/\/+$/, "");
  cachedTransport = async (commands) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTASH_TIMEOUT_MS);
    try {
      const res = await fetch(`${base}/pipeline`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(commands),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const body = (await res.json()) as Array<{ result?: unknown } | null> | null;
      if (!Array.isArray(body)) return null;
      return body.map((entry) => entry?.result ?? null);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  return cachedTransport;
}

/**
 * The canonical key for one profile answer. The numeric X user ID keys the entry whenever it is
 * known - immune to handle renames and recycled handles; the lowercase handle only keys answers
 * the route produced with no ID at all.
 */
export function xProfileCacheKey(
  networkMode: XProfileNetworkMode,
  handle?: string | null,
  xUserId?: string | null,
): string {
  if (xUserId) return `xprofile:v1:${networkMode}:id:${xUserId}`;
  return `xprofile:v1:${networkMode}:h:${(handle ?? "").toLowerCase()}`;
}

interface L1Entry {
  at: number;
  ttlMs: number;
  value: unknown;
}

const l1 = new Map<string, L1Entry>();

function l1Get(key: string, now: number): L1Entry | null {
  const entry = l1.get(key);
  if (!entry) return null;
  if (now - entry.at >= entry.ttlMs) {
    l1.delete(key);
    return null;
  }
  // Refresh recency so hot keys survive the LRU bound.
  l1.delete(key);
  l1.set(key, entry);
  return entry;
}

function l1Set(key: string, entry: L1Entry): void {
  l1.delete(key);
  l1.set(key, entry);
  while (l1.size > X_PROFILE_L1_MAX_ENTRIES) {
    const oldest = l1.keys().next().value;
    if (oldest === undefined) break;
    l1.delete(oldest);
  }
}

interface RedisEntry {
  t: number;
  v: unknown;
}

function parseRedisEntry(raw: unknown): RedisEntry | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw) as { t?: unknown; v?: unknown };
    if (typeof parsed.t !== "number" || !Number.isFinite(parsed.t) || parsed.v === undefined) return null;
    return { t: parsed.t, v: parsed.v };
  } catch {
    return null;
  }
}

async function redisGet(transport: RedisTransport, key: string): Promise<RedisEntry | null> {
  try {
    const results = await transport([["GET", key]]);
    return parseRedisEntry(results?.[0]);
  } catch {
    return null;
  }
}

function redisSet(transport: RedisTransport, key: string, ttlSeconds: number, value: string): void {
  void transport([["SETEX", key, String(ttlSeconds), value]]).catch(() => {});
}

function redisDel(transport: RedisTransport, keys: readonly string[]): void {
  if (keys.length === 0) return;
  void transport([["DEL", ...keys]]).catch(() => {});
}

export interface XProfileCacheDeps {
  /** Overrides the Upstash transport; pass null to force L1-only mode. */
  transport?: RedisTransport | null;
  now?: () => number;
}

/**
 * Answers one profile payload from cache, running `loader` at most once per key per TTL. A Redis
 * outage never blocks the answer - it simply costs a live lookup.
 */
export async function getCachedXProfilePublic<T extends XProfileCacheablePayload>(
  params: { networkMode: XProfileNetworkMode; handle: string; xUserId?: string | null },
  loader: () => Promise<T>,
  deps?: XProfileCacheDeps,
): Promise<T> {
  const key = xProfileCacheKey(params.networkMode, params.handle, params.xUserId ?? null);
  const now = deps?.now ?? Date.now;
  const transport = deps && "transport" in deps ? (deps.transport ?? null) : upstashTransport();

  const hit = l1Get(key, now());
  if (hit) return hit.value as T;

  return coalesceInFlight(`x-profile-cache:${key}`, async () => {
    const secondLook = l1Get(key, now());
    if (secondLook) return secondLook.value as T;

    if (transport) {
      const stored = await redisGet(transport, key);
      if (stored) {
        l1Set(key, { at: now(), ttlMs: stored.t, value: stored.v });
        return stored.v as T;
      }
    }

    const payload = await loader();
    const ttlMs =
      payload.connected || payload.pendingCount > 0 ? X_PROFILE_ACTIVE_TTL_MS : X_PROFILE_EMPTY_TTL_MS;
    l1Set(key, { at: now(), ttlMs, value: payload });
    if (transport) {
      redisSet(transport, key, Math.ceil(ttlMs / 1000), JSON.stringify({ t: ttlMs, v: payload }));
    }
    return payload;
  });
}

/**
 * Drops every cached answer a mutation could have made stale. Deletes the ID-keyed entry when a
 * numeric ID is known AND the handle-keyed entry when a handle is known, across the given mode or
 * both modes. Best-effort: L2 failures are swallowed so a mutation never breaks over the cache.
 */
export async function invalidateXProfilePublicCache(
  opts: { networkMode?: XProfileNetworkMode; handle?: string | null; xUserId?: string | null },
  deps?: XProfileCacheDeps,
): Promise<void> {
  const modes: XProfileNetworkMode[] = opts.networkMode ? [opts.networkMode] : ["mainnet", "testnet"];
  const keys: string[] = [];
  for (const mode of modes) {
    if (opts.xUserId) keys.push(xProfileCacheKey(mode, null, opts.xUserId));
    if (opts.handle) keys.push(xProfileCacheKey(mode, opts.handle, null));
  }
  if (keys.length === 0) return;
  for (const key of keys) l1.delete(key);
  const transport = deps && "transport" in deps ? (deps.transport ?? null) : upstashTransport();
  if (transport) redisDel(transport, keys);
}

/** Fire-and-forget invalidation for mutation paths: logs nothing, throws nothing. */
export function invalidateXProfilePublicCacheSafe(
  opts: { networkMode?: XProfileNetworkMode; handle?: string | null; xUserId?: string | null },
): void {
  void invalidateXProfilePublicCache(opts).catch((error) => {
    log.warn("x-profile cache invalidate failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/** Test hook: drops the whole L1 map so cases never leak state into each other. */
export function clearXProfileMemoryCacheForTests(): void {
  l1.clear();
}
