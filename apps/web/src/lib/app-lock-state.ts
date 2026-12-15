/**
 * Pure client-safe App Lock constants and predicates shared between the server cookie helpers
 * (`app-lock.ts`) and the client `AppLockGate` component.
 */
export const APP_LOCK_WINDOW_MS = 30 * 60 * 1000;

/**
 * Client-readable cookie flag mirroring the signed HttpOnly unlock cookie's lifetime.
 * It carries no authority - it only lets a refreshed page optimistically render the app while
 * `/status` re-verifies the signed cookie server-side. Locked/expired responses still lock at once.
 */
export const APP_LOCK_HINT_COOKIE = "fazer_app_lock_hint";

/** True when the client-readable unlock hint is present (the signed cookie may still be checked). */
export function hasAppLockHint(): boolean {
  if (typeof document === "undefined") return false;
  return document.cookie.split(";").some((part) => part.trim() === `${APP_LOCK_HINT_COOKIE}=1`);
}

export type AppLockMethods = { passkey: boolean; pin: boolean; totp: boolean; legacyPassword?: boolean };

/**
 * The only routes outside App Lock. These are exact pathname matches: a prefix, trailing
 * slash or segment, or similarly named route remains behind the lock. `/call` exists so the extension's
 * voice-call accept flow can answer without a Payment PIN; it must never expose wallet chrome.
 */
export function isExactAppLockExemptPath(pathname: string): boolean {
  return pathname === "/call" || pathname === "/call/mic-permission";
}

export type AppLockView = "passkey" | "pin" | "totp";

/** Picks the primary unlock view: passkey first when enrolled and supported in this browser/WebView, otherwise PIN. */
export function resolvePrimaryAppLockView(methods: AppLockMethods, webAuthnAvailable: boolean): AppLockView {
  if (methods.passkey && webAuthnAvailable) return "passkey";
  if (methods.pin) return "pin";
  if (methods.totp) return "totp";
  return "pin";
}

/** Pure inactivity predicate shared between the idle timer and visibilitychange/focus wall-clock check. */
export function isAppLockIdleExpired(lastActiveAt: number, nowMs: number, windowMs: number = APP_LOCK_WINDOW_MS): boolean {
  return nowMs - lastActiveAt >= windowMs;
}

import { postSessionSync } from "@/lib/session-sync";

export const APP_LOCK_STORAGE_KEY = "fazer:app_lock_state";
export const APP_LOCK_CHANNEL = "fazer:app_lock_channel";
export const APP_LOCK_EVENT = "fazer:app-lock-state";
export const APP_LOCK_EXTERNAL_EVENT = "fazer:app-lock-external";
export const APP_LOCK_SYNC_THROTTLE_MS = 15_000;

/**
 * sessionStorage marker written after every successful unlock. Telegram destroys the Mini App
 * WebView - and its sessionStorage - when the user closes the app, so a missing marker on a cold
 * Mini App launch proves the WebView was reopened and the lock must engage even when the cookie
 * jar still holds a technically valid unlock cookie. Writes never throw (fail-safe: no marker,
 * no trust), and the marker is only ever read inside the Telegram Mini App.
 */
export const TMA_APP_LOCK_ALIVE_KEY = "fazer:tma-app-lock-alive";

export function markTmaAppLockAlive(): void {
  try {
    window.sessionStorage.setItem(TMA_APP_LOCK_ALIVE_KEY, "1");
  } catch {
    // Sandboxed or disabled storage simply never trusts a cold launch - the safe direction.
  }
}

export function hasTmaAppLockAliveMarker(): boolean {
  try {
    return window.sessionStorage.getItem(TMA_APP_LOCK_ALIVE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Clears the in-WebView unlock marker whenever the app locks or signs out inside Telegram. */
export function clearTmaAppLockAlive(): void {
  try {
    window.sessionStorage.removeItem(TMA_APP_LOCK_ALIVE_KEY);
  } catch {
    // Sandboxed or disabled storage never trusts a cold launch anyway.
  }
}

/**
 * Hard bound on the gate's initial server status check before the UI must escalate from the
 * branded boot screen to an interactive recovery card. A stalled `/status` fetch (throttled
 * background tab, hanging network) must never pin the tab on a non-interactive loading view.
 */
export const APP_LOCK_CHECKING_WATCHDOG_MS = 4_000;

/** Hard abort bound on one `/api/security/app-lock/status` fetch so it can never hang forever. */
export const APP_LOCK_STATUS_FETCH_TIMEOUT_MS = 10_000;

/** Delay before re-verifying a locked `/status` answer that contradicts a fresh cross-tab unlock. */
export const APP_LOCK_STALE_RECHECK_DELAY_MS = 1_200;

export type SharedAppLockState = { locked: boolean; lastActiveAt: number; updatedAt: number; userId?: string | null };

/**
 * How fresh a cross-tab unlocked write must be for a contradicting locked `/status` answer to be
 * treated as a stale-response race (the answer was generated before another tab's unlock minted
 * the server lease) rather than proof of a locked lease. Bounded so a genuinely expired lease
 * still locks; the caller re-verifies against the server instead of trusting the client flag.
 */
export const APP_LOCK_STALE_RESPONSE_WINDOW_MS = 15_000;

export function parseSharedAppLockState(raw: string | null): SharedAppLockState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (typeof value !== "object" || value === null) return null;
    const { locked, lastActiveAt, updatedAt, userId } = value;
    if (
      typeof locked === "boolean" &&
      typeof lastActiveAt === "number" &&
      Number.isFinite(lastActiveAt) &&
      lastActiveAt >= 0 &&
      typeof updatedAt === "number" &&
      Number.isFinite(updatedAt) &&
      updatedAt >= 0
    ) {
      return typeof userId === "string" && userId.length > 0
        ? { locked, lastActiveAt, updatedAt, userId }
        : { locked, lastActiveAt, updatedAt };
    }
  } catch {
    // Corrupt local state fails closed through the normal server check.
  }
  return null;
}

export function readSharedAppLockState(expectedUserId?: string | null): SharedAppLockState | null {
  try {
    const parsed = parseSharedAppLockState(window.localStorage.getItem(APP_LOCK_STORAGE_KEY));
    if (parsed && expectedUserId && parsed.userId && parsed.userId !== expectedUserId) {
      window.localStorage.removeItem(APP_LOCK_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Clears cached App Lock state and client hint cookie (used on sign-out and account switch). */
export function clearSharedAppLockState(): void {
  clearTmaAppLockAlive();
  try {
    window.localStorage.removeItem(APP_LOCK_STORAGE_KEY);
  } catch {
    // Ignore storage errors in sandboxed WebViews.
  }
  if (typeof document !== "undefined") {
    try {
      document.cookie = `${APP_LOCK_HINT_COOKIE}=; Path=/; Max-Age=0; SameSite=None; Secure`;
    } catch {
      // Ignore cookie errors in restricted contexts.
    }
  }
}

function persistLocalAppLockState(state: SharedAppLockState): void {
  try {
    window.localStorage.setItem(APP_LOCK_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Shared persistence is best-effort; this tab still enforces its own lock.
  }
  if (!state.locked) {
    // An unlocked write always means this exact browsing session verified (PIN creation during
    // onboarding, an unlock verification, or a confirmed server lease), so the Telegram Mini App
    // cold-launch check may trust this WebView session. Telegram wipes sessionStorage with the
    // WebView itself, so closing the Mini App can never carry the marker into a reopen.
    markTmaAppLockAlive();
  }
  try {
    const channel = new BroadcastChannel(APP_LOCK_CHANNEL);
    channel.postMessage(state);
    channel.close();
  } catch {
    // BroadcastChannel is unavailable in some embedded contexts.
  }
  // Redundant real-time fan-out on the unified session-sync channel (+ its storage-event
  // fallback ping) so every open fazer.pro tab revalidates within a fraction of a second.
  postSessionSync({
    type: "app-lock",
    locked: state.locked,
    lastActiveAt: state.lastActiveAt,
    updatedAt: state.updatedAt,
    ...(typeof state.userId === "string" && state.userId ? { userId: state.userId } : {}),
  });
}

export function writeSharedAppLockState(
  state: SharedAppLockState,
  opts?: { broadcastExtension?: boolean },
): void {
  persistLocalAppLockState(state);
  if (opts?.broadcastExtension !== false && typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent<string>(APP_LOCK_EVENT, { detail: JSON.stringify(state) }));
    } catch {
      // CustomEvent dispatch is best-effort.
    }
  }
}

/** Applies an external cross-surface App Lock update into this partition without re-broadcasting to extension storage. */
export function applyExternalAppLockState(state: SharedAppLockState): void {
  persistLocalAppLockState(state);
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent<string>(APP_LOCK_EXTERNAL_EVENT, { detail: JSON.stringify(state) }));
    } catch {
      // CustomEvent dispatch is best-effort.
    }
  }
}

export function resolveServerUnlockedAtMs(
  expiresAtIso: string | null | undefined,
  nowMs: number,
  windowMs: number = APP_LOCK_WINDOW_MS,
  serverNowMs?: number,
): number {
  const clockOffsetMs =
    typeof serverNowMs === "number" && Number.isFinite(serverNowMs) ? serverNowMs - nowMs : 0;
  if (typeof expiresAtIso !== "string") return nowMs;
  const parsedExp = Date.parse(expiresAtIso);
  if (!Number.isFinite(parsedExp)) return nowMs;
  const unlockedAtClientMs = parsedExp - windowMs - clockOffsetMs;
  if (unlockedAtClientMs <= 0) return 1;
  return Math.min(nowMs, unlockedAtClientMs);
}

/**
 * Reconciles potentially partitioned browser localStorage state against an authoritative
 * `/api/security/app-lock/status` response.
 *
 * Chrome partitions localStorage by top-level site (`fazer.pro` vs `x.com` vs `github.com` vs
 * extension popup). A floating orb iframe on `x.com` may hold a stale `{ locked: true }` or
 * expired `lastActiveAt` from an earlier visit even after the user unlocks on `fazer.pro` or in
 * the extension popup (minting a fresh `fazer_app_lock` cookie).
 *
 * When the server confirms `unlocked: true` with a future `expiresAt`, the server's unlock lease
 * (`serverLastActiveAt = expiresAt - windowMs`, clock-adjusted via `serverNowMs`) heals stale
 * partitioned state whose `updatedAt <= serverLastActiveAt + 2000` (2s HTTP Date/jitter slack) or
 * whose `lastActiveAt < serverLastActiveAt`, instead of letting stale localStorage wipe the server
 * cookie via `POST /api/security/app-lock/lock`.
 */
export function reconcileAppLockWithServerStatus(
  server: { unlocked: boolean; expiresAt?: string | null },
  shared: SharedAppLockState | null,
  nowMs: number,
  windowMs: number = APP_LOCK_WINDOW_MS,
  serverNowMs?: number,
): { unlocked: boolean; nextShared: SharedAppLockState; shouldLockServer: boolean; staleLockResponse: boolean } {
  if (!server.unlocked) {
    // Multi-tab race: this answer may have been generated BEFORE another tab's unlock minted
    // the server lease. When shared state carries a fresh unlocked write, blindly applying the
    // locked answer would clobber that write with `locked: true` (and, worse, the explicit-newer-
    // lock heuristic would then wipe the real server lease via POST /lock, re-locking every tab).
    // The client flag never grants authority - it only marks the answer as inconclusive so the
    // caller re-verifies against the server instead of locking on a stale response.
    const freshSharedUnlock =
      shared !== null &&
      shared.locked === false &&
      nowMs - shared.updatedAt >= 0 &&
      nowMs - shared.updatedAt < APP_LOCK_STALE_RESPONSE_WINDOW_MS;
    if (freshSharedUnlock) {
      return {
        unlocked: false,
        nextShared: shared,
        shouldLockServer: false,
        staleLockResponse: true,
      };
    }
    return {
      unlocked: false,
      nextShared: { locked: true, lastActiveAt: shared?.lastActiveAt ?? 0, updatedAt: nowMs },
      shouldLockServer: false,
      staleLockResponse: false,
    };
  }

  const serverLastActiveAt = resolveServerUnlockedAtMs(server.expiresAt, nowMs, windowMs, serverNowMs);
  const explicitNewerLock =
    shared !== null &&
    shared.locked === true &&
    shared.updatedAt > serverLastActiveAt + 2_000;
  if (explicitNewerLock) {
    return {
      unlocked: false,
      nextShared: shared,
      shouldLockServer: true,
      staleLockResponse: false,
    };
  }

  const sharedActiveRecent = shared !== null && !shared.locked ? shared.lastActiveAt : 0;
  const effectiveLastActive = Math.max(serverLastActiveAt, sharedActiveRecent);
  if (isAppLockIdleExpired(effectiveLastActive, nowMs, windowMs)) {
    return {
      unlocked: false,
      nextShared: { locked: true, lastActiveAt: effectiveLastActive, updatedAt: nowMs },
      shouldLockServer: true,
      staleLockResponse: false,
    };
  }

  return {
    unlocked: true,
    nextShared: {
      locked: false,
      lastActiveAt: effectiveLastActive,
      updatedAt: Math.max(nowMs, shared?.updatedAt ?? 0),
    },
    shouldLockServer: false,
    staleLockResponse: false,
  };
}

export function isSharedAppLockBlocked(shared: SharedAppLockState | null, nowMs: number, windowMs: number = APP_LOCK_WINDOW_MS): boolean {
  if (!shared) return false;
  // A locked write is a cross-tab signal, not a permanent stigma: it only blocks while fresh
  // (same window as the idle predicate). `updatedAt` is always >= `lastActiveAt`, so applying the
  // idle clause to locked writes as well would re-create the permanent trap this bound exists to
  // remove - a browser profile with only residue state must never lock itself forever. The server
  // lease stays the real lock authority everywhere, so nothing here can unlock an armed account.
  if (shared.locked) return !isAppLockIdleExpired(shared.updatedAt, nowMs, windowMs);
  return isAppLockIdleExpired(shared.lastActiveAt, nowMs, windowMs);
}

export function shouldOptimisticallyUnlockAppLock(
  nowMs: number = Date.now(),
  hasCookieHint: boolean = hasAppLockHint(),
  shared: SharedAppLockState | null = readSharedAppLockState(),
  expectedUserId?: string | null,
): boolean {
  if (!hasCookieHint || isSharedAppLockBlocked(shared, nowMs)) return false;
  if (expectedUserId && (!shared || shared.userId !== expectedUserId)) return false;
  return true;
}
