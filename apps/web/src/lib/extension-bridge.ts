"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  isAuthLatched,
  isAuthProbe,
  isProtectedApiGetPath,
  latchedResponse,
  resetAuthLatch,
  tripAuthLatch,
} from "./auth-latch";
import { isPinnedExtensionOrigin } from "./fazer-extension-ids";
import type { NetworkMode } from "./network-mode";
import {
  lastNetworkModeLocalWriteAt,
  networkModeServerHydrationFloorAt,
  readNetworkMode,
  resetNetworkModeHydration,
  setNetworkModeWorkerIntentProvider,
  setNetworkModeWriteReporter,
  writeNetworkMode,
} from "./network-mode-client";

export interface ExtensionWalletSnapshot {
  balancesByChain: Record<string, number>;
  totalUsdc: string;
  defaultChain: string;
  address: string | null;
  fetchedAt: number;
  etag: string | null;
}

export interface ExtensionUnifiedState {
  auth: {
    authenticated: boolean;
    userId: string | null;
    handle: string | null;
    email: string | null;
    checkedAt: number | null;
  };
  appLock: {
    locked: boolean;
    lockedAt: number | null;
    updatedAt: number;
  };
  networkMode: NetworkMode;
  /** Epoch ms of the worker's accepted mode intent; absent/0 while no user intent exists. */
  networkModeUpdatedAt?: number;
  networkModeSource?: string;
  theme: {
    mode: "light" | "dark";
    palette: string;
  };
  wallets: {
    mainnet: ExtensionWalletSnapshot | null;
    testnet: ExtensionWalletSnapshot | null;
  };
  etag: string | null;
  revision: number;
  updatedAt: number;
}

interface PendingProxyCall {
  resolve: (result: { ok: boolean; status: number; data: unknown; etag: string | null }) => void;
  timer: ReturnType<typeof setTimeout>;
}

const PROXY_GET_TIMEOUT_MS = 10_000;
const PROXY_MUTATION_TIMEOUT_MS = 25_000;
const listeners = new Set<() => void>();
const pendingProxyCalls = new Map<string, PendingProxyCall>();
let currentBootstrapState: ExtensionUnifiedState | null = null;
let bridgeParentOrigin: string | null = null;
let initialized = false;

function emit(): void {
  for (const listener of listeners) listener();
}

function getExtensionAncestorOrigin(): string | null {
  if (typeof window === "undefined" || window.parent === window) return null;
  const ancestor = window.location.ancestorOrigins?.[0];
  if (isPinnedExtensionOrigin(ancestor)) return ancestor ?? null;
  // The fallback survives only because handleBridgeMessage sets it after pinning the origin it came
  // from, so a stored origin can never outlive the pinning check that admitted it.
  return bridgeParentOrigin;
}

export function isExtensionFrameContext(): boolean {
  return getExtensionAncestorOrigin() !== null;
}

function handleBridgeMessage(event: MessageEvent): void {
  if (typeof window === "undefined" || event.source !== window.parent) return;
  // Only Fazer's own pinned extension may push bootstrap state or answer proxied API calls: an
  // unrelated extension framing /panel must never feed this tab fake auth or forged balances.
  if (!isPinnedExtensionOrigin(event.origin)) return;
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return;

  if (data.type === "fazer/bootstrap-state" && data.state && typeof data.state === "object") {
    bridgeParentOrigin = event.origin;
    const incoming = data.state as ExtensionUnifiedState;
    if (currentBootstrapState && incoming.revision < currentBootstrapState.revision && incoming.revision > 0) {
      return;
    }
    currentBootstrapState = incoming;
    // Write only on a real switch: writeNetworkMode notifies every subscriber unconditionally, so
    // each routine worker state push would otherwise look like a mode toggle and fan out a full
    // wallet reload plus SSE reconnect per push. A push stamped older than this tab's own newest
    // local write is stale and must not clobber the user's toggle. Applied values pass
    // `{ remote: true }` so they never echo back to the worker as a new intent.
    if (
      (incoming.networkMode === "mainnet" || incoming.networkMode === "testnet") &&
      incoming.networkMode !== readNetworkMode() &&
      (incoming.networkModeUpdatedAt ?? 0) >= Math.max(lastNetworkModeLocalWriteAt(), networkModeServerHydrationFloorAt())
    ) {
      writeNetworkMode(incoming.networkMode, { remote: true });
    }
    emit();
    return;
  }

  if (data.type === "fazer/api-proxy/response" && typeof data.requestId === "string") {
    const pending = pendingProxyCalls.get(data.requestId);
    if (!pending) return;
    pendingProxyCalls.delete(data.requestId);
    clearTimeout(pending.timer);
    pending.resolve({
      ok: data.ok === true,
      status: typeof data.status === "number" ? data.status : 503,
      data: data.data ?? null,
      etag: typeof data.etag === "string" ? data.etag : null,
    });
  }
}

// A genuine user toggle inside the extension frame is reported to the worker as a timestamped
// intent; remote-applied writes (bootstrap pushes, server hydration) never reach here.
setNetworkModeWriteReporter((mode, at) => {
  if (typeof window === "undefined" || window.parent === window) return;
  const origin = getExtensionAncestorOrigin();
  if (!origin) return;
  try {
    window.parent.postMessage({ type: "fazer/network-mode-intent", mode, at }, origin);
  } catch {
    // Best-effort parent notification.
  }
});

// Server-preference hydration arbitrates against the worker's accepted intent through this
// provider: an intent fresh enough that the server cannot reflect it yet keeps hydration off,
// while an ancient or absent intent lets the server value converge the frame's partitioned storage.
setNetworkModeWorkerIntentProvider(() => currentBootstrapState?.networkModeUpdatedAt ?? 0);

export function initExtensionBridge(): void {
  if (typeof window === "undefined" || window.parent === window) return;
  const ancestor = getExtensionAncestorOrigin();
  if (!ancestor) return;
  if (!initialized) {
    initialized = true;
    bridgeParentOrigin = ancestor;
    window.addEventListener("message", handleBridgeMessage);
  }
  try {
    window.parent.postMessage({ type: "fazer/iframe-ready" }, ancestor);
  } catch {
    // Parent postMessage is best-effort.
  }
}

export function getExtensionBootstrapState(): ExtensionUnifiedState | null {
  return currentBootstrapState;
}

export function isExtensionBridgeReady(): boolean {
  return Boolean(currentBootstrapState && getExtensionAncestorOrigin());
}

export function extensionBridgePreferProxy(): boolean {
  return Boolean(currentBootstrapState?.auth.authenticated && !currentBootstrapState.appLock.locked && getExtensionAncestorOrigin());
}

export function useExtensionBootstrapState(): ExtensionUnifiedState | null {
  useEffect(() => {
    initExtensionBridge();
  }, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => currentBootstrapState,
    () => null,
  );
}

/** Proxies an allowlisted Fazer API request through the parent extension worker (first-party session). */
export function extensionProxiedRequest(
  path: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: unknown; etag: string | null }> {
  initExtensionBridge();
  const origin = getExtensionAncestorOrigin();
  if (!origin || typeof window === "undefined" || window.parent === window) {
    return Promise.resolve({ ok: false, status: 503, data: null, etag: null });
  }
  const requestId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  const headerMap: Record<string, string> = {};
  if (init.headers) {
    new Headers(init.headers).forEach((value, key) => {
      headerMap[key] = value;
    });
  }

  const method = (init.method ?? "GET").toUpperCase();
  const timeoutMs = method === "GET" || method === "HEAD" ? PROXY_GET_TIMEOUT_MS : PROXY_MUTATION_TIMEOUT_MS;

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingProxyCalls.delete(requestId);
      resolve({ ok: false, status: 504, data: null, etag: null });
    }, timeoutMs);
    pendingProxyCalls.set(requestId, { resolve, timer });
    try {
      window.parent.postMessage(
        {
          type: "fazer/api-proxy/request",
          requestId,
          method,
          path,
          headers: headerMap,
          ...(typeof init.body === "string" ? { body: init.body } : {}),
        },
        origin,
      );
    } catch {
      clearTimeout(timer);
      pendingProxyCalls.delete(requestId);
      resolve({ ok: false, status: 503, data: null, etag: null });
    }
  });
}

function toResponse(res: { status: number; data: unknown; etag: string | null }): Response {
  const status = res.status || 503;
  // A v0.2.7 worker rejects v0.2.8 allowlist entries with this exact message; rewrite it to an
  // actionable upgrade notice so the frame shows "update the extension" instead of a bare 403.
  if (
    status === 403 &&
    (res.data as { error?: { message?: string } } | null)?.error?.message === "Disallowed proxy route"
  ) {
    return new Response(
      JSON.stringify({
        error: {
          code: "FORBIDDEN",
          message: "Update the Fazer extension to v0.2.8 to use this feature.",
        },
      }),
      { status: 403, headers: { "content-type": "application/json" } },
    );
  }
  const headers = new Headers({ "content-type": "application/json" });
  if (res.etag) headers.set("etag", res.etag);
  return new Response(status === 304 || status === 204 ? null : JSON.stringify(res.data ?? null), {
    status,
    headers,
  });
}

/**
 * v0.2.8 synced proxy allowlist - kept in exact 1-to-1 parity with `isAllowedProxyRequest` in
 * `apps/extension/src/sync-store.ts`. Any change here must be mirrored there (and vice versa).
 */
const ALLOWED_PROXY_GET_EXACT = new Set([
  "/api/me",
  "/api/wallet",
  "/api/security/app-lock/status",
  "/api/extension/sync",
  "/api/settings/network-mode",
  "/api/tokenized-stocks",
  "/api/send/quote",
  "/api/verify/intents",
  "/api/payments",
  "/api/chat/calls/active",
  "/api/claim/linked",
  "/api/accounts",
  "/api/notifications",
  "/api/refunds",
  "/api/asset-detail",
  "/api/asset-activity",
  "/api/send/escrow-allowlist",
  "/api/users/search",
]);

const ALLOWED_PROXY_GET_PATTERNS = [
  /^\/api\/resolve\/[^/]+(?:\/[^/]+)*$/,
  /^\/api\/verify\/intents\/[^/]+$/,
  /^\/api\/payments\/[^/]+$/,
  /^\/api\/users\/[^/]+$/,
];

const ALLOWED_PROXY_PUT_EXACT = new Set([
  // The mode toggle must persist from inside the cookie-blocked panel frame; a 401 revert loop
  // is what fed the mainnet<->testnet oscillation.
  "/api/settings/network-mode",
]);

const ALLOWED_PROXY_POST_EXACT = new Set([
  "/api/send/quote",
  "/api/security/app-lock/verify",
  "/api/security/app-lock/lock",
  "/api/security/app-lock/extend",
  "/api/pin/verify",
  "/api/auth/2fa/verify/passkey/options",
  "/api/verify/intents",
  "/api/claim/linked",
  "/api/notifications/read",
  "/api/refunds/claim",
  "/api/gas/preflight",
]);

const ALLOWED_PROXY_POST_PATTERNS = [
  /^\/api\/verify\/intents\/[^/]+\/(execute|passkey|cancel)$/,
  /^\/api\/payments\/[^/]+\/refund$/,
];

const ALLOWED_PROXY_DELETE_EXACT = new Set(["/api/notifications"]);

/** Strict allowlist of Fazer API endpoints the page may route through the extension worker. */
export function isProxyableApiPath(path: string, method = "GET"): boolean {
  const upper = method.toUpperCase();
  if (
    !path.startsWith("/api/") ||
    path.startsWith("//") ||
    path.includes("://") ||
    path.includes("\\") ||
    path.includes("\0")
  ) {
    return false;
  }
  const q = path.indexOf("?");
  const rawPathname = q === -1 ? path : path.slice(0, q);
  if (/%2e|%2f|%5c/i.test(rawPathname) || rawPathname.split("/").includes("..")) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(path, "https://fazer.invalid");
  } catch {
    return false;
  }
  if (parsed.origin !== "https://fazer.invalid" || !parsed.pathname.startsWith("/api/")) return false;
  const pathname = parsed.pathname;
  if (upper === "GET") {
    return (
      ALLOWED_PROXY_GET_EXACT.has(pathname) ||
      ALLOWED_PROXY_GET_PATTERNS.some((pattern) => pattern.test(pathname))
    );
  }
  if (upper === "PUT") {
    return ALLOWED_PROXY_PUT_EXACT.has(pathname);
  }
  if (upper === "POST") {
    return (
      ALLOWED_PROXY_POST_EXACT.has(pathname) ||
      ALLOWED_PROXY_POST_PATTERNS.some((pattern) => pattern.test(pathname))
    );
  }
  if (upper === "DELETE") {
    return ALLOWED_PROXY_DELETE_EXACT.has(pathname);
  }
  return false;
}

function isAppLockAuthPath(path: string): boolean {
  const pathname = path.split("?")[0] ?? "";
  return pathname.startsWith("/api/security/app-lock/") || pathname === "/api/auth/2fa/verify/passkey/options";
}

/** Idempotent reads that several effects request at once during unlock, boot and navigation. */
const COALESCED_READ_PATHS = new Set(["/api/me", "/api/wallet", "/api/notifications", "/api/security/app-lock/status", "/api/tokenized-stocks"]);
/** A coalesced read that never settles must not capture later callers forever. */
const COALESCED_READ_MAX_AGE_MS = 20_000;
/**
 * Settled answers stay joinable this long. Mount, visibility and SSE-reconnect bursts cascade over
 * one to two seconds, so the second effect's read always missed the in-flight window and re-hit the
 * network: the same endpoint answered two or three times inside a second on every panel remount.
 * Two seconds of reuse collapses each burst into one request per endpoint; any mutation still drops
 * the registry instantly and `/api/wallet?force=` never shares, so nothing money-critical can serve
 * stale.
 */
const COALESCED_READ_REUSE_MS = 2_000;

interface CoalescedRead {
  promise: Promise<Response>;
  controller: AbortController;
  joiners: number;
  settled: boolean;
  settledAt: number;
  reusable: boolean;
}

const coalescedReads = new Map<string, CoalescedRead>();
/** Learned per frame: a direct call was refused (401/423) but the worker proxy was answered. */
let frameCookiesBlocked = false;

function coalescedReadKey(path: string, method: string, init: RequestInit): string | null {
  if (method !== "GET" || init.body) return null;
  const [pathname = "", query = ""] = path.split("?");
  if (!COALESCED_READ_PATHS.has(pathname)) return null;
  // `?force=1` is an explicit "read the chain again" request and always goes to the network.
  if (pathname === "/api/wallet" && /(^|&)force=/.test(query)) return null;
  const mode = new Headers(init.headers).get("x-fazer-network-mode") ?? "";
  return `${mode}|${path}`;
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

/** Settles with a private clone of the shared response, or rejects as soon as this caller aborts. */
function joinCoalescedRead(
  entry: CoalescedRead,
  signal: AbortSignal | null | undefined,
  detach: (viaAbort: boolean) => void,
): Promise<Response> {
  const cloneOf = (res: Response) => (typeof res.clone === "function" ? res.clone() : res);
  entry.joiners += 1;
  let detached = false;
  const leave = (viaAbort: boolean) => {
    if (detached) return;
    detached = true;
    detach(viaAbort);
  };
  return new Promise<Response>((resolve, reject) => {
    let onAbort: (() => void) | null = null;
    const finish = (settle: () => void, viaAbort = false) => {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      settle();
      leave(viaAbort);
    };
    onAbort = () => finish(() => reject(abortError()), true);
    if (signal?.aborted) {
      leave(true);
      return reject(abortError());
    }
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    entry.promise.then(
      (res) => finish(() => resolve(cloneOf(res))),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

/**
 * Same-moment identical reads (`/api/me`, `/api/wallet`, `/api/notifications`, the App Lock status)
 * share ONE network request, whichever hook or helper asked: the per-hook caches in `useApi` and
 * `dedupedJson` are separate maps, so an unlock fired each of them. Only in-flight requests are
 * shared (never an old answer), each caller keeps its own abort signal, and any write to the API
 * drops every shared read so nothing started before a mutation can answer a read made after it.
 */
export async function extensionFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  // A latched (signed-out) tab short-circuits every protected read locally except the session
  // probe that can clear the latch.
  if (
    (method === "GET" || method === "HEAD") &&
    isProtectedApiGetPath(path) &&
    isAuthLatched() &&
    !isAuthProbe(init)
  ) {
    return latchedResponse();
  }
  if (method !== "GET" && method !== "HEAD" && path.startsWith("/api/")) {
    coalescedReads.clear();
    try {
      return await extensionFetchDirect(path, init);
    } finally {
      coalescedReads.clear();
    }
  }
  const key = coalescedReadKey(path, method, init);
  if (!key) return extensionFetchDirect(path, init);
  let entry = coalescedReads.get(key);
  if (entry?.settled && (!entry.reusable || Date.now() - entry.settledAt > COALESCED_READ_REUSE_MS)) {
    coalescedReads.delete(key);
    entry = undefined;
  }
  if (!entry) {
    // The shared request is bounded by its callers: it runs without any one caller's signal so one
    // caller timing out never fails the others, and it is aborted once its last caller detaches so
    // a dead read can never capture a later caller for the rest of its 20s slot.
    const { signal: _signal, ...rest } = init;
    void _signal;
    const controller = new AbortController();
    const created = extensionFetchDirect(path, { ...rest, signal: controller.signal });
    const fresh: CoalescedRead = { promise: created, controller, joiners: 0, settled: false, settledAt: 0, reusable: false };
    entry = fresh;
    coalescedReads.set(key, fresh);
    const release = () => {
      if (coalescedReads.get(key) === fresh) coalescedReads.delete(key);
    };
    created.then(
      (res) => {
        fresh.settled = true;
        fresh.settledAt = Date.now();
        // 5xx and status-0 (timeout/abort/network drop) are transient: drop those immediately so
        // the next read retries instead of joining a phantom failure. Real HTTP answers, even 401
        // and 429, are stable across the reuse window.
        fresh.reusable = res.status !== 0 && res.status < 500;
        if (fresh.reusable) setTimeout(release, COALESCED_READ_REUSE_MS);
        else release();
      },
      () => release(),
    );
    const expiry = setTimeout(release, COALESCED_READ_MAX_AGE_MS);
    created.then(() => clearTimeout(expiry), () => clearTimeout(expiry));
  }
  return joinCoalescedRead(entry, init.signal, (viaAbort) => {
    entry.joiners -= 1;
    // Only the last caller giving up (abort/timeout) cancels the network request. A normal settle must
    // never abort: cancelling after the headers arrive would also kill the response body.
    if (viaAbort && entry.joiners === 0) {
      coalescedReads.delete(key);
      entry.controller.abort();
    }
  });
}

/**
 * Uses the parent extension worker's authenticated fetch when running inside a cross-origin iframe
 * with blocked third-party cookies, preserving standard `fetch` everywhere else.
 */
async function extensionFetchDirect(path: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const proxyFirst = extensionBridgePreferProxy() ||
    // Once the worker proxy has answered where a direct call was refused, this frame has no cookies: stop
    // sending every read as a request that is certain to 401 first.
    (frameCookiesBlocked && isProxyableApiPath(path, method)) ||
    (isAppLockAuthPath(path) && Boolean(currentBootstrapState?.auth.authenticated && getExtensionAncestorOrigin()));
  if (isProxyableApiPath(path, method) && proxyFirst) {
    const proxied = await extensionProxiedRequest(path, init);
    if (proxied.status === 401 && (method === "GET" || method === "HEAD") && isProtectedApiGetPath(path)) {
      tripAuthLatch();
    }
    return toResponse(proxied);
  }
  const res = await fetch(path, init);
  const protectedRead = (method === "GET" || method === "HEAD") && isProtectedApiGetPath(path);
  if ((res.status === 401 || res.status === 423) && isProxyableApiPath(path, method) && isExtensionFrameContext()) {
    const proxied = await extensionProxiedRequest(path, init);
    if (proxied.data !== null || (proxied.status !== 503 && proxied.status !== 504)) {
      if (res.status === 401 && proxied.status >= 200 && proxied.status < 300) frameCookiesBlocked = true;
      if (proxied.status === 401 && protectedRead) tripAuthLatch();
      return toResponse(proxied);
    }
  }
  // A direct 401 inside an extension frame can be spurious (third-party cookies blocked), which the
  // worker-proxy retry above overturns when it answers 2xx. Every 401 that reaches this line was
  // either confirmed by the proxy, impossible to disprove because the proxy is unreachable, or on a
  // path with no proxy entry at all: fail closed in all three so a dead-session frame stops hammering
  // every reader instead of looping 401s forever. The exempt session probe keeps re-verifying and
  // releases the latch the moment a real sign-in answers, so this self-heals.
  if (res.status === 401 && protectedRead) {
    tripAuthLatch();
  }
  return res;
}

export function notifyExtensionBalanceUpdated(
  networkMode: NetworkMode,
  snapshot: ExtensionWalletSnapshot,
): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(
      new CustomEvent("fazer:wallet-balance-updated", { detail: { networkMode, snapshot } }),
    );
  } catch {
    // Event dispatch is best-effort.
  }
}

export function invalidateExtensionBalance(networkMode?: NetworkMode): void {
  if (typeof window === "undefined") return;
  const origin = getExtensionAncestorOrigin();
  if (origin && window.parent !== window) {
    try {
      window.parent.postMessage({ type: "fazer/unified/invalidate-balance", networkMode }, origin);
    } catch {
      // Best-effort parent notification.
    }
  }
  try {
    window.dispatchEvent(new CustomEvent("fazer:balance-invalidate", { detail: { networkMode } }));
  } catch {
    // Best-effort local notification.
  }
}

export function resetExtensionBridgeForTests(): void {
  coalescedReads.clear();
  frameCookiesBlocked = false;
  resetAuthLatch();
  for (const pending of pendingProxyCalls.values()) clearTimeout(pending.timer);
  pendingProxyCalls.clear();
  listeners.clear();
  resetNetworkModeHydration();
  currentBootstrapState = null;
  bridgeParentOrigin = null;
  if (typeof window !== "undefined" && initialized) {
    window.removeEventListener("message", handleBridgeMessage);
  }
  initialized = false;
}
