import { asExtensionPalette, asExtensionTheme, type ExtensionPalette, type ExtensionTheme } from "./brand.ts";

export const UNIFIED_STATE_KEY = "fazerUnifiedState" as const;
export const WALLET_SWR_TTL_MS = 15_000;
export const SESSION_SWR_TTL_MS = 60_000;

export const FAZER_UNIFIED_GET = "fazer/unified/get" as const;
export const FAZER_UNIFIED_PATCH = "fazer/unified/patch" as const;
export const FAZER_UNIFIED_STATE_BROADCAST = "fazer/unified/state" as const;
export const FAZER_BALANCE_INVALIDATE = "fazer/unified/invalidate-balance" as const;
export const FAZER_IFRAME_READY = "fazer/iframe-ready" as const;
export const FAZER_BOOTSTRAP_STATE = "fazer/bootstrap-state" as const;
export const FAZER_API_PROXY_REQUEST = "fazer/api-proxy/request" as const;
export const FAZER_API_PROXY_RESPONSE = "fazer/api-proxy/response" as const;
export const FAZER_NETWORK_MODE_INTENT = "fazer/network-mode-intent" as const;

export type SyncNetworkMode = "mainnet" | "testnet";

/**
 * A user-initiated network-mode choice. `at` is the epoch-millisecond moment of the user's action,
 * so worker state, stale pushes, and in-flight server responses can be ordered against it instead
 * of last-writer-wins by arrival.
 */
export interface NetworkModeIntent {
  mode: SyncNetworkMode;
  at: number;
  source: string;
}

export interface WalletBalanceSnapshot {
  userId?: string;
  balancesByChain: Record<string, number>;
  totalUsdc: string;
  defaultChain: string;
  address: string | null;
  fetchedAt: number;
  etag: string | null;
}

export interface FazerUnifiedState {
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
  networkMode: SyncNetworkMode;
  /** Epoch ms of the newest accepted user mode intent; 0 while no user has chosen a mode. */
  networkModeUpdatedAt: number;
  /** Surface id that supplied the accepted intent ("" before the first intent). */
  networkModeSource: string;
  theme: {
    mode: ExtensionTheme;
    palette: ExtensionPalette;
  };
  wallets: {
    mainnet: WalletBalanceSnapshot | null;
    testnet: WalletBalanceSnapshot | null;
  };
  etag: string | null;
  revision: number;
  updatedAt: number;
}

export interface FazerUnifiedStatePatch {
  auth?: Partial<FazerUnifiedState["auth"]>;
  appLock?: Partial<FazerUnifiedState["appLock"]>;
  /** Legacy/adoption channel: only honoured while no user intent exists yet. */
  networkMode?: SyncNetworkMode;
  /** User-initiated mode change; honoured by timestamp precedence, never by arrival order. */
  networkModeIntent?: NetworkModeIntent;
  theme?: Partial<FazerUnifiedState["theme"]>;
  wallets?: {
    mainnet?: WalletBalanceSnapshot | null;
    testnet?: WalletBalanceSnapshot | null;
  };
  etag?: string | null;
}

export function defaultUnifiedState(): FazerUnifiedState {
  return {
    auth: {
      authenticated: false,
      userId: null,
      handle: null,
      email: null,
      checkedAt: null,
    },
    appLock: {
      locked: false,
      lockedAt: null,
      updatedAt: 0,
    },
    networkMode: "mainnet",
    networkModeUpdatedAt: 0,
    networkModeSource: "",
    theme: {
      mode: "light",
      palette: "base-blue",
    },
    wallets: {
      mainnet: null,
      testnet: null,
    },
    etag: null,
    revision: 0,
    updatedAt: 0,
  };
}

function asNullableString(value: unknown, maxLen = 180): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLen ? trimmed : null;
}

function asNonNegativeNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function asWalletSnapshot(value: unknown, fallbackChain: "base" | "arc", userId: string | null): WalletBalanceSnapshot | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.totalUsdc !== "string" || !/^\d+(?:\.\d{1,6})?$/.test(raw.totalUsdc)) return null;
  const rawBalances = typeof raw.balancesByChain === "object" && raw.balancesByChain !== null
    ? (raw.balancesByChain as Record<string, unknown>)
    : {};
  const total = Number(raw.totalUsdc);
  if (!userId || raw.userId !== userId || !Number.isFinite(total) ||
      (raw.defaultChain !== undefined && raw.defaultChain !== fallbackChain) ||
      (raw.blockchain !== undefined && (fallbackChain === "base" ? raw.blockchain !== "BASE" :
        raw.blockchain !== "ARC" && raw.blockchain !== "ARC-TESTNET")) ||
      Object.keys(rawBalances).length !== 1 || rawBalances[fallbackChain] !== total) return null;
  return {
    userId,
    balancesByChain: { [fallbackChain]: total },
    totalUsdc: raw.totalUsdc,
    defaultChain: fallbackChain,
    address: asNullableString(raw.address, 66),
    fetchedAt: asNonNegativeNumber(raw.fetchedAt, 0),
    etag: asNullableString(raw.etag, 128),
  };
}

/**
 * Defensive parser for chrome.storage.local[UNIFIED_STATE_KEY]. Strips unknown or sensitive keys
 * so cookie strings or bearer tokens can never be persisted in storage or forwarded to sites.
 */
export function asUnifiedState(value: unknown): FazerUnifiedState {
  const base = defaultUnifiedState();
  if (typeof value !== "object" || value === null) return base;
  const raw = value as Record<string, unknown>;
  const rawAuth = typeof raw.auth === "object" && raw.auth !== null ? (raw.auth as Record<string, unknown>) : {};
  const rawLock = typeof raw.appLock === "object" && raw.appLock !== null ? (raw.appLock as Record<string, unknown>) : {};
  const rawTheme = typeof raw.theme === "object" && raw.theme !== null ? (raw.theme as Record<string, unknown>) : {};
  const rawWallets = typeof raw.wallets === "object" && raw.wallets !== null ? (raw.wallets as Record<string, unknown>) : {};
  const authenticated = rawAuth.authenticated === true;
  const locked = rawLock.locked === true;
  const owner = authenticated && !locked ? asNullableString(rawAuth.userId, 128) : null;
  const mainnet = asWalletSnapshot(rawWallets.mainnet, "base", owner);
  const testnet = asWalletSnapshot(rawWallets.testnet, "arc", owner);
  const networkMode = raw.networkMode === "testnet" ? "testnet" : "mainnet";

  return {
    auth: {
      authenticated,
      userId: authenticated ? asNullableString(rawAuth.userId, 128) : null,
      handle: authenticated ? asNullableString(rawAuth.handle, 64) : null,
      email: authenticated ? asNullableString(rawAuth.email, 180) : null,
      checkedAt: typeof rawAuth.checkedAt === "number" && Number.isFinite(rawAuth.checkedAt) ? rawAuth.checkedAt : null,
    },
    appLock: {
      locked,
      lockedAt: locked && typeof rawLock.lockedAt === "number" && Number.isFinite(rawLock.lockedAt) ? rawLock.lockedAt : null,
      updatedAt: asNonNegativeNumber(rawLock.updatedAt, 0),
    },
    networkMode,
    networkModeUpdatedAt: asNonNegativeNumber(raw.networkModeUpdatedAt, 0),
    networkModeSource: asNullableString(raw.networkModeSource, 64) ?? "",
    theme: {
      mode: asExtensionTheme(rawTheme.mode),
      palette: asExtensionPalette(rawTheme.palette, networkMode === "testnet" ? "cyan" : "base-blue"),
    },
    // A locked or signed-out snapshot never rehydrates wallet balances or the sync etag:
    // cached money data must not survive App Lock in chrome.storage.local.
    wallets: {
      mainnet,
      testnet,
    },
    etag: (networkMode === "mainnet" ? mainnet : testnet) ? asNullableString(raw.etag, 128) : null,
    revision: asNonNegativeNumber(raw.revision, 0),
    updatedAt: asNonNegativeNumber(raw.updatedAt, 0),
  };
}

/** Shape-validates a user mode intent carried on a patch. */
export function asNetworkModeIntent(value: unknown): NetworkModeIntent | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const mode = raw.mode === "testnet" ? "testnet" : raw.mode === "mainnet" ? "mainnet" : null;
  const at = typeof raw.at === "number" && Number.isFinite(raw.at) && raw.at >= 0 ? raw.at : null;
  const source = asNullableString(raw.source, 64);
  if (!mode || at === null) return null;
  return { mode, at, source: source ?? "" };
}

/**
 * Whether an incoming intent outranks the currently recorded intent stamp. A newer `at` always
 * wins; on a tie the lexically greater `source` wins so two surfaces racing the same millisecond
 * still converge deterministically.
 */
export function networkModeIntentWins(
  intent: Pick<NetworkModeIntent, "at" | "source">,
  currentUpdatedAt: number,
  currentSource: string,
): boolean {
  if (intent.at > currentUpdatedAt) return true;
  if (intent.at === currentUpdatedAt) return intent.source >= currentSource;
  return false;
}

/**
 * The mode a merged state should end on. Only two channels may move the global mode:
 * a user intent newer than the recorded stamp, or - while no intent exists yet
 * (`networkModeUpdatedAt === 0`) - an adopted value such as the server-persisted preference.
 * A plain `networkMode` field can therefore never override a real user toggle.
 */
function resolveNextModeStamp(
  current: FazerUnifiedState,
  patch: FazerUnifiedStatePatch,
): { mode: SyncNetworkMode; updatedAt: number; source: string } {
  const intent = asNetworkModeIntent(patch.networkModeIntent);
  if (intent && networkModeIntentWins(intent, current.networkModeUpdatedAt, current.networkModeSource)) {
    return { mode: intent.mode, updatedAt: intent.at, source: intent.source };
  }
  if (
    current.networkModeUpdatedAt === 0 &&
    (patch.networkMode === "testnet" || patch.networkMode === "mainnet")
  ) {
    return { mode: patch.networkMode, updatedAt: current.networkModeUpdatedAt, source: current.networkModeSource };
  }
  return { mode: current.networkMode, updatedAt: current.networkModeUpdatedAt, source: current.networkModeSource };
}

/**
 * Whether a website surface should adopt the worker's global mode. With no local intent yet the
 * worker is authoritative (sign-in hydration adopts the server preference). Once the user toggled
 * locally, only a strictly newer remote intent may override the local choice - an older or equal
 * stamp is a stale push and must be ignored, never echoed back.
 */
export function shouldAdoptRemoteNetworkMode(
  remoteModeUpdatedAt: number,
  remoteUpdatedAt: number,
  lastLocalIntentAt: number,
): boolean {
  if (remoteUpdatedAt <= 0) return false;
  if (lastLocalIntentAt <= 0) return true;
  return remoteModeUpdatedAt > lastLocalIntentAt;
}

/**
 * Whether a surface's local mode should be reported to the worker as a user intent. Only a real
 * divergence from the last globally-known mode counts; anything else is a routine lifecycle push.
 */
export function shouldReportLocalModeIntent(
  localMode: SyncNetworkMode,
  knownGlobalMode: SyncNetworkMode | null,
): boolean {
  return knownGlobalMode !== null && localMode !== knownGlobalMode;
}

/** Merges a partial state patch atomically, bumping revision and clearing wallet state on sign-out. */
export function mergeUnifiedState(
  current: FazerUnifiedState,
  patch: FazerUnifiedStatePatch,
  now = Date.now(),
): FazerUnifiedState {
  const nextAuthAuthenticated = patch.auth?.authenticated ?? current.auth.authenticated;
  const switchedUser =
    Boolean(patch.auth?.userId) &&
    Boolean(current.auth.userId) &&
    patch.auth?.userId !== current.auth.userId;

  const incomingLockUpdatedAt = asNonNegativeNumber(patch.appLock?.updatedAt, 0);
  const keepCurrentLock =
    patch.appLock !== undefined &&
    incomingLockUpdatedAt > 0 &&
    incomingLockUpdatedAt < current.appLock.updatedAt;

  const nextLocked = keepCurrentLock
    ? current.appLock.locked
    : (patch.appLock?.locked ?? current.appLock.locked);

  const nextLockUpdatedAt = keepCurrentLock
    ? current.appLock.updatedAt
    : Math.max(current.appLock.updatedAt, incomingLockUpdatedAt || (patch.appLock ? now : 0));

  const nextLockedAt = !nextLocked
    ? null
    : keepCurrentLock
      ? current.appLock.lockedAt
      : (patch.appLock?.lockedAt ?? current.appLock.lockedAt ?? now);

  // Engaging App Lock wipes cached wallet balances exactly like sign-out or an account
  // switch, so commitUnifiedPatch scrubs them from memory and chrome.storage.local at once.
  const nextModeStamp = resolveNextModeStamp(current, patch);
  const nextNetworkMode = nextModeStamp.mode;
  const owner = patch.auth?.userId === undefined ? current.auth.userId : patch.auth.userId;
  const baseWallets = nextNetworkMode !== current.networkMode || !nextAuthAuthenticated || switchedUser || nextLocked
    ? { mainnet: null, testnet: null }
    : current.wallets;

  const nextMainnet = !nextAuthAuthenticated || nextLocked
    ? null
    : patch.wallets && "mainnet" in patch.wallets
      ? asWalletSnapshot(patch.wallets.mainnet, "base", owner)
      : baseWallets.mainnet;
  const nextTestnet = !nextAuthAuthenticated || nextLocked
    ? null
    : patch.wallets && "testnet" in patch.wallets
      ? asWalletSnapshot(patch.wallets.testnet, "arc", owner)
      : baseWallets.testnet;

  const nextState: FazerUnifiedState = {
    auth: {
      authenticated: nextAuthAuthenticated,
      userId: nextAuthAuthenticated ? (patch.auth?.userId !== undefined ? patch.auth.userId : current.auth.userId) : null,
      handle: nextAuthAuthenticated ? (patch.auth?.handle !== undefined ? patch.auth.handle : (switchedUser ? null : current.auth.handle)) : null,
      email: nextAuthAuthenticated ? (patch.auth?.email !== undefined ? patch.auth.email : (switchedUser ? null : current.auth.email)) : null,
      checkedAt: patch.auth?.checkedAt !== undefined ? patch.auth.checkedAt : current.auth.checkedAt,
    },
    appLock: {
      locked: nextLocked,
      lockedAt: nextLockedAt,
      updatedAt: nextLockUpdatedAt,
    },
    networkMode: nextNetworkMode,
    networkModeUpdatedAt: nextModeStamp.updatedAt,
    networkModeSource: nextModeStamp.source,
    theme: {
      mode: patch.theme?.mode !== undefined ? asExtensionTheme(patch.theme.mode) : current.theme.mode,
      palette: patch.theme?.palette !== undefined ? asExtensionPalette(patch.theme.palette, nextNetworkMode === "testnet" ? "cyan" : "base-blue") : current.theme.palette,
    },
    wallets: {
      mainnet: nextMainnet,
      testnet: nextTestnet,
    },
    etag: nextNetworkMode !== current.networkMode || !nextAuthAuthenticated || switchedUser || nextLocked ? null : (patch.etag !== undefined ? patch.etag : current.etag),
    revision: current.revision + 1,
    updatedAt: now,
  };

  return asUnifiedState(nextState);
}

export function isWalletSnapshotFresh(
  snapshot: WalletBalanceSnapshot | null,
  now = Date.now(),
  ttlMs = WALLET_SWR_TTL_MS,
): boolean {
  if (!snapshot || snapshot.fetchedAt <= 0) return false;
  return now - snapshot.fetchedAt < ttlMs;
}

/** Single-flight coalescer: concurrent callers for the same key share one in-flight promise. */
export function createSingleFlightCoalescer() {
  const inflight = new Map<string, Promise<unknown>>();
  return {
    run<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const existing = inflight.get(key);
      if (existing) return existing as Promise<T>;
      const promise = fn().finally(() => {
        inflight.delete(key);
      });
      inflight.set(key, promise);
      return promise;
    },
    inFlightCount(): number {
      return inflight.size;
    },
  };
}

/** Exponential backoff with +/-25% jitter to eliminate synchronized retries at scale. */
export function computeJitteredBackoffMs(
  baseMs: number,
  attempt: number,
  maxMs = 60_000,
  rand: () => number = Math.random,
): number {
  const exp = Math.min(maxMs, Math.max(250, baseMs) * Math.pow(2, Math.max(0, attempt - 1)));
  const jitterFactor = 0.75 + Math.min(1, Math.max(0, rand())) * 0.5;
  return Math.round(Math.min(maxMs, exp * jitterFactor));
}

/** Randomized 0-maxMs resume delay so 1M idle tabs never reconnect at the same millisecond. */
export function computeResumeJitterMs(maxMs = 3_000, rand: () => number = Math.random): number {
  return Math.round(Math.min(1, Math.max(0, rand())) * Math.max(0, maxMs));
}

/** True when background polling must stay quiet (signed out, App-Locked, or no focused window). */
export function shouldPauseBackgroundPolling(state: FazerUnifiedState, hasVisibleWindow: boolean): boolean {
  return !state.auth.authenticated || state.appLock.locked || !hasVisibleWindow;
}

export interface IdlePollingGate {
  /** Whether any open tab is an X/Twitter/Fazer surface where the user expects live alerts. */
  hasRelevantTab: boolean;
  /** True while an incoming/outgoing call is ringing or connected; calls never miss fast polling. */
  hasLiveCall: boolean;
}

/**
 * Idle polling pause gate: everything in shouldPauseBackgroundPolling, plus the tab-presence
 * rule that no x.com/twitter.com/fazer.pro tab anywhere means no idle polling at all. A live
 * call overrides the tab-presence pause but never the auth/lock/focus pause.
 */
export function shouldPauseIdlePolling(
  state: FazerUnifiedState,
  hasVisibleWindow: boolean,
  gate: IdlePollingGate,
): boolean {
  if (shouldPauseBackgroundPolling(state, hasVisibleWindow)) return true;
  if (gate.hasLiveCall) return false;
  return !gate.hasRelevantTab;
}

/**
 * v0.2.8 synced proxy allowlist - kept in exact 1-to-1 parity with `isProxyableApiPath` in
 * `apps/web/src/lib/extension-bridge.ts`. Any change here must be mirrored there (and vice versa).
 */
const ALLOWED_PROXY_GET_EXACT = new Set([
  "/api/passkey/recovery",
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
  // The mode toggle must persist the server preference from inside the cookie-blocked panel frame;
  // without this the PUT 401s, the toggle reverts, and the revert feeds the mode sync loop.
  "/api/settings/network-mode",
]);

const ALLOWED_PROXY_POST_EXACT = new Set([
  "/api/passkey/recovery",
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
  "/api/wallet/refresh",
]);

const ALLOWED_PROXY_POST_PATTERNS = [
  /^\/api\/verify\/intents\/[^/]+\/(execute|passkey|cancel)$/,
  /^\/api\/payments\/[^/]+\/refund$/,
];

const ALLOWED_PROXY_DELETE_EXACT = new Set(["/api/notifications", "/api/passkey/recovery"]);

/** Strict allowlist of Fazer API endpoints the extension worker may proxy for the in-page sheet. */
export function isAllowedProxyRequest(method: string, pathAndQuery: string): boolean {
  const upper = method.toUpperCase();
  if (
    !pathAndQuery.startsWith("/api/") ||
    pathAndQuery.startsWith("//") ||
    pathAndQuery.includes("://") ||
    pathAndQuery.includes("\\") ||
    pathAndQuery.includes("\0")
  ) {
    return false;
  }
  const q = pathAndQuery.indexOf("?");
  const rawPathname = q === -1 ? pathAndQuery : pathAndQuery.slice(0, q);
  if (/%2e|%2f|%5c/i.test(rawPathname) || rawPathname.split("/").includes("..")) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(pathAndQuery, "https://fazer.invalid");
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

const ALLOWED_IFRAME_HOST_PATHS = new Set(["/panel.html", "/float.html"]);

/**
 * Least-privilege sender check for `FAZER_API_PROXY_REQUEST`: only the bundled extension
 * iframe host documents (`panel.html`, `float.html`) may proxy Fazer API calls
 * through the background service worker (never `offscreen.html`, `mic-permission.html`, or web tabs).
 */
export function isIframeHostSenderUrl(senderUrl: unknown, extensionBaseUrl: string): boolean {
  if (typeof senderUrl !== "string" || !senderUrl || !extensionBaseUrl) return false;
  try {
    const base = new URL(extensionBaseUrl);
    const parsed = new URL(senderUrl);
    if (base.protocol !== "chrome-extension:" || !base.host) return false;
    return (
      parsed.protocol === base.protocol &&
      parsed.host === base.host &&
      ALLOWED_IFRAME_HOST_PATHS.has(parsed.pathname)
    );
  } catch {
    return false;
  }
}

/**
 * Decides whether a FAZER_UNIFIED_PATCH deserves a forced server sync. Content-script lifecycle
 * events (focus, visibility, unlock, session-signed-in) push a full patch on every occurrence even
 * when nothing changed, so only an actual auth / lock / network-mode edge may spend an
 * /api/extension/sync read: everything else is absorbed by the SWR gates.
 */
export function shouldForceSyncOnPatch(
  prev: Pick<FazerUnifiedState, "auth" | "appLock" | "networkMode">,
  patch: FazerUnifiedStatePatch,
): boolean {
  const nextAuthenticated = patch.auth?.authenticated ?? prev.auth.authenticated;
  const nextLocked = patch.appLock?.locked ?? prev.appLock.locked;
  // A sync can only pay off when the session is signed in and unlocked.
  if (!nextAuthenticated || nextLocked) return false;
  // Network-mode edges are judged by the caller on the post-commit diff: an ignored or stale
  // intent leaves the mode untouched and must never force a sync.
  // A real sign-in edge (signed out -> signed in).
  if (patch.auth?.authenticated === true && prev.auth.authenticated === false) return true;
  // A real unlock edge (locked -> unlocked) while authenticated.
  if (prev.appLock.locked === true && patch.appLock?.locked === false && nextAuthenticated) return true;
  return false;
}
