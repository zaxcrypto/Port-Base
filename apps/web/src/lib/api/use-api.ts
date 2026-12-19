"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { z } from "zod";
import { type NetworkMode } from "../network-mode";
import { readNetworkMode, subscribeNetworkMode } from "../network-mode-client";
import { ApiError, apiRequest } from "./client";

export type Remote<T> =
  | { status: "loading" }
  /** `refreshing` is true while a reload is in flight; the last data stays on screen meanwhile. */
  | { status: "ready"; data: T; refreshing: boolean }
  | { status: "failed"; error: ApiError };

/**
 * Tab-level response cache + in-flight dedupe: N components mounting `useApi` on the same
 * path share one request, and mount-fetches inside `ttlMs` reuse the last good response
 * instead of refetching. `set()` writes through so SSE/mutation updates keep the cache fresh.
 */
const apiCache = new Map<string, { data: unknown; at: number }>();
const apiInflight = new Map<string, Promise<unknown>>();

/**
 * High-water marks of the freshest data ever accepted per cache key, for paths opting into
 * freshness ordering via `freshnessOf`. Balances can legitimately move in either direction,
 * so value comparison can never order two reads - but the server's `balanceReadAt` can:
 * a response whose underlying chain read started before the newest already-seen read is
 * stale by construction and must never overwrite it, no matter how late it arrives.
 * Unversioned data (missing freshness) is always accepted for backward compatibility.
 */
const apiFreshness = new Map<string, number>();

export type FreshnessOf<T> = (data: T) => number | null | undefined;

/**
 * Shared high-water acceptance check for fan-out paths that bypass `useApi` (SSE pushes,
 * fallback polls): callers must gate their side effects (deposit-diff popups, baselines)
 * on the same ordering rule before applying anything, then let `set()` write through.
 */
export function acceptApiDataFresh<T>(path: string, freshnessOf: FreshnessOf<T> | undefined, data: T): boolean {
  return acceptsFreshness(apiCacheKey(path), freshnessOf, data);
}

function acceptsFreshness<T>(key: string, freshnessOf: FreshnessOf<T> | undefined, data: T): boolean {
  if (!freshnessOf) return true;
  const f = freshnessOf(data);
  if (typeof f !== "number" || !Number.isFinite(f)) return true;
  const hw = apiFreshness.get(key);
  if (hw !== undefined && f < hw) return false;
  if (hw === undefined || f > hw) apiFreshness.set(key, f);
  return true;
}

function apiCacheKey(path: string, mode: NetworkMode = readNetworkMode()): string {
  return `${mode}:${path}`;
}

export function writeApiCache(path: string, data: unknown): void {
  apiCache.set(apiCacheKey(path), { data, at: Date.now() });
}

export function invalidateApiCache(pathPrefix: string): void {
  for (const key of apiCache.keys()) {
    if (key.startsWith(pathPrefix) || key.slice(key.indexOf(":") + 1).startsWith(pathPrefix)) apiCache.delete(key);
  }
}

export function resetApiCache(): void {
  apiCache.clear();
  apiInflight.clear();
  apiFreshness.clear();
}

export function resetApiCacheForTest(): void {
  resetApiCache();
}

/**
 * Starts the shared GET for `path` without a component, so a screen that will need the data
 * moments later (once a boot or session gate resolves) joins the in-flight request - or the TTL
 * cache - instead of queueing its own network waterfall behind the gate. Errors are swallowed:
 * the real consumer surfaces them through its own state when it mounts.
 */
export function prefetchApi<S extends z.ZodType>(
  path: string,
  schema: S,
  options?: { timeoutMs?: number; freshnessOf?: FreshnessOf<z.infer<S>> },
): void {
  try {
    void fetchApi(path, schema, options?.timeoutMs, readNetworkMode(), options?.freshnessOf).catch(() => {});
  } catch {
    // A prefetch is a hint only; the mounted hook always retries on its own.
  }
}

function fetchApi<S extends z.ZodType>(
  path: string,
  schema: S,
  timeoutMs: number | undefined,
  mode: NetworkMode,
  freshnessOf?: FreshnessOf<z.infer<S>>,
): Promise<z.infer<S>> {
  const key = apiCacheKey(path, mode);
  const existing = apiInflight.get(key);
  if (existing) return existing as Promise<z.infer<S>>;
  const controller = timeoutMs ? new AbortController() : null;
  const timeout = controller && timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const p = apiRequest(path, schema, {
    cache: "no-store",
    headers: { "x-fazer-network-mode": mode },
    // A stalled GET must settle eventually: without a bound, the inflight entry below would be
    // wedged forever and every later reload would silently join the same dead request.
    ...(controller ? { signal: controller.signal } : {}),
  })
    .then((data) => {
      // A stale read (started before a newer one already seen) never enters the shared cache:
      // without this, a future mount inside the TTL could replay it and regress the balance.
      if (acceptsFreshness(key, freshnessOf, data)) {
        apiCache.set(key, { data, at: Date.now() });
      }
      return data;
    })
    .finally(() => {
      if (timeout !== null) clearTimeout(timeout);
      apiInflight.delete(key);
    });
  apiInflight.set(key, p);
  return p;
}

/**
 * GETs an API route when the component mounts and checks the body against its contract schema.
 * `reload()` fetches again; `set()` replaces the data with what a mutation returned. Only a load with
 * nothing on screen yet can end as "failed". `ttlMs` opts the mount-fetch into the shared cache
 * (`Infinity` = once per tab session); reloads always hit the network. `timeoutMs` aborts the
 * request after that long so a hung endpoint can never leave `remote` stuck in `loading`.
 */
export type MountCacheDisposition = "fresh" | "stale-serve" | "miss";

/**
 * Mount-time decision for a cached read: `fresh` inside the TTL (serve, no fetch), `stale-serve`
 * past it when the caller opted into stale-while-revalidate (serve instantly AND revalidate in
 * the background, so navigation remounts never flash the empty loading state), `miss` otherwise.
 */
export function mountCacheDisposition(
  hitAt: number | undefined,
  ttlMs: number,
  staleWhileRevalidate: boolean,
  now: number,
): MountCacheDisposition {
  if (hitAt === undefined || ttlMs <= 0) return "miss";
  if (now - hitAt < ttlMs) return "fresh";
  return staleWhileRevalidate ? "stale-serve" : "miss";
}

export function useApi<S extends z.ZodType>(
  path: string,
  schema: S,
  options?: {
    ttlMs?: number;
    timeoutMs?: number;
    enabled?: boolean;
    freshnessOf?: FreshnessOf<z.infer<S>>;
    modeIsolated?: boolean;
    /**
     * Serve a cached response instantly even when it is older than `ttlMs`, revalidating in the
     * background: the mount never drops to `loading` when any cached data exists, so remounts on
     * navigation render the last good read immediately instead of flashing a skeleton or a sync
     * indicator. Freshness ordering and account-scoped cache resets still apply unchanged.
     */
    staleWhileRevalidate?: boolean;
  },
) {
  const ttlMs = options?.ttlMs ?? 0;
  const staleWhileRevalidate = options?.staleWhileRevalidate === true;
  const timeoutMs = options?.timeoutMs;
  const enabled = options?.enabled ?? true;
  // Kept in a ref so callers can pass an inline arrow without retriggering the fetch effect
  // or invalidating `set` on every render; the latest semantics always apply.
  const freshnessOfRef = useRef(options?.freshnessOf);
  useEffect(() => {
    freshnessOfRef.current = options?.freshnessOf;
  });
  const [version, setVersion] = useState(0);
  // The live client store, not a one-shot useState: SSR hydration snaps straight to the real
  // networkMode on mount instead of staying stuck on the server default until a notify lands.
  const mode = useSyncExternalStore(subscribeNetworkMode, readNetworkMode, readNetworkMode);
  const modeIsolated = options?.modeIsolated === true;
  const [state, setState] = useState<{ version: number; mode: NetworkMode; remote: Remote<z.infer<S>> }>({
    version: -1,
    mode,
    remote: { status: "loading" },
  });

  useEffect(() => {
    // Disabled callers (e.g. signed-out quick actions) never fire the request at all:
    // zero unauthenticated 401s, zero stuck provisioning states.
    if (!enabled) return;
    const key = apiCacheKey(path, mode);
    const hit = ttlMs > 0 ? apiCache.get(key) : undefined;
    let cancelled = false;
    if (version === 0 && hit) {
      // Serve the shared cache on mount, deferred so the effect body stays side-effect-only.
      const data = hit.data as z.infer<S>;
      const disposition = mountCacheDisposition(hit.at, ttlMs, staleWhileRevalidate, Date.now());
      if (disposition === "fresh") {
        queueMicrotask(() => {
          if (!cancelled) setState({ version, mode, remote: { status: "ready", data, refreshing: false } });
        });
        return () => {
          cancelled = true;
        };
      }
      if (disposition === "stale-serve") {
        // Past-TTL cached data still renders instantly as a refreshing read; the fetch below
        // revalidates in the background, and only its resolution (or the stream) updates the
        // screen. Navigation remounts therefore never flash the empty loading state.
        queueMicrotask(() => {
          if (!cancelled) {
            setState((s) =>
              s.remote.status === "ready" && (!modeIsolated || s.mode === mode)
                ? s
                : { version, mode, remote: { status: "ready", data, refreshing: true } },
            );
          }
        });
      }
    }
    fetchApi(path, schema, timeoutMs, mode, freshnessOfRef.current).then(
      (data) => {
        // Re-check at apply time: the shared fetch may have resolved after a newer update
        // already landed via SSE or a mutation response, and staleness is decided by the
        // high-water mark, not arrival order.
        if (cancelled) return;
        if (acceptsFreshness(key, freshnessOfRef.current, data)) {
          setState({ version, mode, remote: { status: "ready", data, refreshing: false } });
        } else {
          setState((s) =>
            s.remote.status === "ready" && (!modeIsolated || s.mode === mode)
              ? { version, mode, remote: { ...s.remote, refreshing: false } }
              : { version, mode, remote: { status: "ready", data, refreshing: false } },
          );
        }
      },
      (error: unknown) => {
        if (cancelled) return;
        const failure = error instanceof ApiError ? error : new ApiError(0, "INTERNAL", "Something went wrong");
        // A failed reload keeps the last good data on screen rather than replacing it with an error.
        setState((s) =>
          s.remote.status === "ready" && (!modeIsolated || s.mode === mode)
            ? { version, mode, remote: { ...s.remote, refreshing: false } }
            : { version, mode, remote: { status: "failed", error: failure } },
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, schema, version, ttlMs, timeoutMs, enabled, mode, modeIsolated, staleWhileRevalidate]);

  // A true mid-session mode switch invalidates the data with a fresh fetch; same-value
  // notifications and the initial hydration snap never double-fire it.
  const prevModeRef = useRef(mode);
  useEffect(() => {
    if (prevModeRef.current === mode) return;
    prevModeRef.current = mode;
    setVersion((v) => v + 1);
  }, [mode]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const set = useCallback(
    (data: z.infer<S>) => {
      const key = apiCacheKey(path, mode);
      // SSE pushes and mutation responses flow through here: the same high-water guard, so an
      // older snapshot can never overwrite a newer one regardless of which channel delivered it.
      if (!acceptsFreshness(key, freshnessOfRef.current, data)) return;
      apiCache.set(key, { data, at: Date.now() });
      setState((s) => ({ version: s.version, mode, remote: { status: "ready", data, refreshing: false } }));
    },
    [path, mode],
  );

  let remote = state.remote;
  if (modeIsolated && state.mode !== mode) {
    // Data fetched under another network mode is meaningless here (the chain sets differ
    // entirely), so it never carries over the toggle - not even as a refreshing placeholder.
    remote = { status: "loading" };
  } else if (state.version !== version) {
    remote = remote.status === "ready" ? { ...remote, refreshing: true } : { status: "loading" };
  }
  return { remote, reload, set };
}
