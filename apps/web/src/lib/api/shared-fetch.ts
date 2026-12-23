"use client";

import { getActiveUserId } from "@/lib/active-user";
import { AUTH_PROBE_HEADER, resetAuthLatch } from "@/lib/auth-latch";
import { detachExtensionReads, extensionFetch, resetExtensionBridgeForTests } from "@/lib/extension-bridge";
import { networkModeHeaders, readNetworkMode } from "@/lib/network-mode-client";

/**
 * Tab-level request sharing: identical GETs in flight at the same moment collapse into one
 * network request, and GETs can opt into a TTL cache so remounts within the window reuse
 * the last response instead of hitting the API again. Keys are network-mode partitioned so
 * mainnet and testnet responses can never satisfy each other.
 */

type JsonResult = { status: number; data: unknown; errorBody?: unknown };

const inflight = new Map<string, Promise<JsonResult>>();
const cache = new Map<string, { url: string; data: unknown; at: number }>();
const inflightUrls = new Map<string, string>();

function buildSharedKey(url: string, opts?: { authProbe?: boolean; mode?: string; userId?: string | null }): string {
  const mode = opts?.mode ?? readNetworkMode();
  const userScope = opts?.userId !== undefined ? (opts.userId ?? "anon") : (getActiveUserId() ?? "anon");
  const probeTag = opts?.authProbe ? "probe" : "std";
  return `${userScope}\0${mode}\0${probeTag}\0${url}`;
}

function sharedFetchKey(url: string): string {
  return buildSharedKey(url);
}

function keyMatchesUrl(key: string, urlPrefix: string): boolean {
  const cachedUrl = cache.get(key)?.url ?? inflightUrls.get(key);
  if (cachedUrl !== undefined) return cachedUrl.startsWith(urlPrefix);
  const lastSep = key.lastIndexOf("\0");
  return lastSep >= 0 ? key.slice(lastSep + 1).startsWith(urlPrefix) : key.startsWith(urlPrefix);
}

function share<T extends JsonResult>(
  url: string,
  ttlMs: number,
  timeoutMs?: number,
  opts?: { authProbe?: boolean },
): Promise<T> {
  const mode = readNetworkMode();
  const startUserId = getActiveUserId();
  const key = buildSharedKey(url, { authProbe: opts?.authProbe, mode, userId: startUserId });
  if (ttlMs > 0) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) {
      return Promise.resolve({ status: 200, data: hit.data, errorBody: null } as T);
    }
  }
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;
  const controller = timeoutMs ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const fetchPromise = extensionFetch(url, {
    cache: "no-store",
    credentials: "include",
    headers: networkModeHeaders(
      opts?.authProbe ? { [AUTH_PROBE_HEADER]: "1" } : undefined,
      mode,
    ),
    ...(controller ? { signal: controller.signal } : {}),
  })
    .then(async (res) => {
      const body = await res.json().catch(() => null);
      return {
        status: res.status,
        data: res.ok ? body : null,
        errorBody: res.ok ? null : body,
      };
    })
    .then((result) => {
      if (
        inflight.get(key) === p &&
        getActiveUserId() === startUserId &&
        readNetworkMode() === mode &&
        result.status >= 200 &&
        result.status < 300 &&
        result.data != null &&
        ttlMs > 0
      ) {
        cache.set(key, { url, data: result.data, at: Date.now() });
      }
      return result;
    })
    .catch(() => ({ status: 0, data: null, errorBody: null }));

  const timeoutPromise = timeoutMs
    ? new Promise<JsonResult>((resolve) => {
        timer = setTimeout(() => {
          controller?.abort();
          resolve({ status: 0, data: null, errorBody: null });
        }, timeoutMs);
      })
    : null;

  const p: Promise<JsonResult> = (timeoutPromise ? Promise.race([fetchPromise, timeoutPromise]) : fetchPromise).finally(() => {
    if (timer !== null) clearTimeout(timer);
    if (inflight.get(key) === p) {
      inflight.delete(key);
      inflightUrls.delete(key);
    }
  });
  inflight.set(key, p);
  inflightUrls.set(key, url);
  return p as Promise<T>;
}

/**
 * GETs `url` as JSON, deduped across concurrent callers. `ttlMs > 0` additionally serves the
 * last good response for that window. HTTP/network failures resolve to `null`.
 * `timeoutMs` aborts the shared request, the first caller's timeout wins for that in-flight run.
 */
export function dedupedJson<T>(
  url: string,
  opts: { ttlMs?: number; timeoutMs?: number; authProbe?: boolean } = {},
): Promise<T | null> {
  return share<JsonResult>(url, opts.ttlMs ?? 0, opts.timeoutMs, opts).then((r) => (r.data as T) ?? null);
}

/** Same dedupe as `dedupedJson`, but keeps the HTTP status (401 vs 5xx matter to callers) and `errorBody` for non-2xx JSON responses. */
export function dedupedJsonMeta<T>(
  url: string,
  opts: { ttlMs?: number; timeoutMs?: number; authProbe?: boolean } = {},
): Promise<{ status: number; data: T | null; errorBody?: unknown }> {
  return share<{ status: number; data: T | null; errorBody?: unknown }>(url, opts.ttlMs ?? 0, opts.timeoutMs, opts);
}

/** Pure gate for an SSE-down REST fallback: only with listeners, while the stream is down and the tab is visible. */
export function shouldRunFallbackPoll(
  subscriberCount: number,
  isStreamOpen: boolean,
  visibilityState: string,
): boolean {
  return subscriberCount > 0 && !isStreamOpen && visibilityState === "visible";
}

export function writeSharedFetchCache(url: string, data: unknown): void {
  cache.set(sharedFetchKey(url), { url, data, at: Date.now() });
}

export function invalidateSharedFetch(urlPrefix: string, options?: { dropInflight?: boolean }): void {
  for (const key of cache.keys()) {
    if (keyMatchesUrl(key, urlPrefix)) cache.delete(key);
  }
  if (options?.dropInflight === true) {
    detachExtensionReads(urlPrefix);
    for (const key of inflight.keys()) {
      if (keyMatchesUrl(key, urlPrefix)) {
        inflight.delete(key);
        inflightUrls.delete(key);
      }
    }
  }
}

export function resetSharedFetchCache(): void {
  detachExtensionReads();
  inflight.clear();
  inflightUrls.clear();
  cache.clear();
}

export function resetSharedFetchForTest(): void {
  resetSharedFetchCache();
  resetAuthLatch();
  // The bridge's coalesced-read registry carries settled answers for a short reuse window now:
  // without clearing it here, one test's 401 would answer the next test's first read.
  resetExtensionBridgeForTests();
}
