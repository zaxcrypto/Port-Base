import type { NetworkMode } from "./network-mode";

/** The signed-in user, as `GET /api/me` returns it (`meResponse` in the API contract). */
export type SessionUser = { id: string; email: string; name: string; avatarUrl: string | null };

/** Enrolled 2FA methods returned by `/api/me` and `/api/auth/session`. */
export type MfaGateMethods = { totp: boolean; passkey: boolean; pin?: boolean; password: boolean };

/** Whether the user has set the Payment PIN / legacy password that approves payments (#122), and 2FA security state. */
export type SessionSecurity = {
  password: boolean;
  pin?: boolean;
  resetAfter: string | null;
  outboundCooldownUntil?: string | null;
  twoFactorEnabled?: boolean;
  twoStepEnabled?: boolean;
  requireInternal2fa?: boolean;
  mfaMethods?: MfaGateMethods;
};

/**
 * Whether the account holds any credential App Lock can gate on: PIN, legacy password, or a
 * 2FA method (passkey / TOTP). Methodless accounts never see the gate; passkey-only or
 * TOTP-only accounts (no PIN, no password) still do.
 */
export function sessionHasAppLockCredential(security: SessionSecurity): boolean {
  return Boolean(
    security.pin ||
    security.password ||
    security.mfaMethods?.pin ||
    security.mfaMethods?.passkey ||
    security.mfaMethods?.totp ||
    security.mfaMethods?.password,
  );
}

/** The signed-in user's claimed Fazer profile (`@username`). */
export type SessionProfile = { username: string; displayName: string; avatarUrl: string };

export type Session =
  | { status: "loading" }
  | { status: "mfa-required"; methods: MfaGateMethods }
  /** Signed in through email/Google but the Two-Step Verification login password hasn't passed yet. */
  | { status: "2sv-required"; hint: string | null; telegramUsername: string | null }
  | {
      status: "signed-in";
      user: SessionUser;
      security: SessionSecurity;
      profile?: SessionProfile | null;
      /** The account's server-persisted network mode preference, when the API carries it. */
      networkMode?: NetworkMode;
      /** True while the private beta gate holds this user back from mainnet. */
      betaRequired?: boolean;
    }
  | { status: "signed-out" }
  /** The session API isn't deployed here yet, so pages behave as they did before sign-in. */
  | { status: "unavailable" };

function isUser(value: unknown): value is SessionUser {
  if (typeof value !== "object" || value === null) return false;
  const u = value as Record<string, unknown>;
  return (
    typeof u.id === "string" &&
    typeof u.email === "string" &&
    typeof u.name === "string" &&
    (u.avatarUrl === null || typeof u.avatarUrl === "string")
  );
}

function isSecurity(value: unknown): value is SessionSecurity {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.password === "boolean" &&
    (s.resetAfter === null || typeof s.resetAfter === "string") &&
    (s.twoFactorEnabled === undefined || typeof s.twoFactorEnabled === "boolean")
  );
}

function isMfaMethods(value: unknown): value is MfaGateMethods {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Record<string, unknown>;
  return typeof m.totp === "boolean" && typeof m.passkey === "boolean" && typeof m.password === "boolean";
}

function isProfile(value: unknown): value is SessionProfile {
  if (typeof value !== "object" || value === null) return false;
  const p = value as Record<string, unknown>;
  return typeof p.username === "string" && typeof p.displayName === "string" && typeof p.avatarUrl === "string";
}

/** Reads a `GET /api/me` response: 401 means signed out, 403 MFA_REQUIRED means locked behind 2FA, 403 TWO_STEP_REQUIRED means the login-password gate, 200 means signed in. */
export function toSession(status: number, body: unknown): Session {
  if (status === 401) return { status: "signed-out" };
  if (status === 403 && typeof body === "object" && body !== null) {
    const b = body as {
      error?: { code?: unknown };
      mfaRequired?: unknown;
      methods?: unknown;
      twoStepRequired?: unknown;
      hint?: unknown;
      telegramUsername?: unknown;
    };
    if (b.error?.code === "MFA_REQUIRED" || b.mfaRequired === true) {
      const methods = isMfaMethods(b.methods) ? b.methods : { totp: true, passkey: false, password: false };
      return { status: "mfa-required", methods };
    }
    if (b.error?.code === "TWO_STEP_REQUIRED" || b.twoStepRequired === true) {
      return {
        status: "2sv-required",
        hint: typeof b.hint === "string" && b.hint.length > 0 ? b.hint : null,
        telegramUsername: typeof b.telegramUsername === "string" && b.telegramUsername.length > 0 ? b.telegramUsername : null,
      };
    }
  }
  if (status === 200 && typeof body === "object" && body !== null) {
    const { user, security, profile, selectedNetworkMode, betaRequired } = body as {
      user?: unknown;
      security?: unknown;
      profile?: unknown;
      selectedNetworkMode?: unknown;
      betaRequired?: unknown;
    };
    if (isUser(user) && isSecurity(security)) {
      const parsedProfile = profile === null ? null : isProfile(profile) ? profile : undefined;
      return {
        status: "signed-in",
        user,
        security,
        ...(parsedProfile !== undefined ? { profile: parsedProfile } : {}),
        ...(selectedNetworkMode === "mainnet" || selectedNetworkMode === "testnet"
          ? { networkMode: selectedNetworkMode }
          : {}),
        ...(betaRequired === true ? { betaRequired: true } : {}),
      };
    }
  }
  return { status: "unavailable" };
}

/**
 * What app chrome (sidebar footer, headers, drawers) may show for auth. Only a confirmed
 * `signed-in` shows the profile and only a confirmed `signed-out` shows "Sign in" - a pending
 * or inconclusive state must never claim either, so a transient API failure can't flip the UI.
 */
export type AuthChrome = "pending" | "profile" | "sign-in";

export function authChrome(session: Session): AuthChrome {
  if (session.status === "signed-in") return "profile";
  if (session.status === "signed-out") return "sign-in";
  return "pending";
}

/**
 * Merges a fresh `/api/me` answer into the current session. An `unavailable` answer (5xx, 429,
 * network down, malformed body) is not a sign-out: it keeps the last known session instead of
 * erasing it, so one failed refresh never desyncs chrome from the rest of the app.
 */
export function settleSession(current: Session, fetched: Session): Session {
  return fetched.status === "unavailable" && current.status !== "loading" ? current : fetched;
}

/**
 * Hard bound on one `/api/me` read. A stalled request must never pin chrome in `loading`:
 * after this it resolves as `unavailable`, retries with backoff, and the sidebar falls back
 * to the cached user or a retry action instead of an endless skeleton.
 */
export const SESSION_FETCH_TIMEOUT_MS = 6_000;

/**
 * Hard bound on session hydration (`status === "loading"`) before the boot screen must escalate
 * to an interactive recovery card with Retry and Sign out. A stalled `/api/me` (throttled
 * background tab, hanging network, connection-pool starvation) must never pin the tab on a
 * non-interactive boot screen or infinite skeleton.
 */
export const SESSION_HYDRATION_WATCHDOG_MS = 4_000;

/**
 * What the sidebar profile bar may render while the session resolves. A cached last-known
 * user keeps the profile pill and Sign Out alive through pending states; a failed check with
 * no cached user gets an actionable retry fallback instead of an unresponsive skeleton.
 */
export type AccountChrome = "profile" | "cached-profile" | "sign-in" | "retry" | "skeleton";

export function accountChrome(session: Session, cachedUser: SessionUser | null): AccountChrome {
  if (session.status === "signed-in") return "profile";
  if (session.status === "signed-out") return "sign-in";
  if (cachedUser) return "cached-profile";
  if (session.status === "unavailable") return "retry";
  return "skeleton";
}

/**
 * Backoff for retrying a failed session fetch (ms per consecutive failure). Keeps retrying at the
 * last interval - the tab stays unusable while `/api/me` is down either way, but the moment it
 * recovers (deploy finishes, 429 window passes, network returns) the session snaps back.
 */
export const SESSION_RETRY_DELAYS_MS = [2000, 5000, 15000, 30000] as const;

export function sessionRetryDelay(consecutiveFailures: number): number {
  const idx = Math.min(Math.max(consecutiveFailures - 1, 0), SESSION_RETRY_DELAYS_MS.length - 1);
  return SESSION_RETRY_DELAYS_MS[idx];
}

/** Minimum gap between opportunistic refreshes (focus/visibility/online), below the /api/me rate limit. */
export const SESSION_REVALIDATE_MIN_MS = 60_000;
// Event-triggered immediate revalidations (unlock, refresh events) also collapse to one fetch per
// this gap, so a burst of triggers around one auth change still costs a single /api/me.
export const SESSION_EVENT_REFRESH_MIN_GAP_MS = 5_000;

/**
 * How long an opportunistic revalidation must wait so it stays `SESSION_REVALIDATE_MIN_MS` after the
 * last fetch. 0 means fetch now; a positive value means the trigger is still inside the cooldown.
 * Callers drop opportunistic triggers inside the cooldown rather than deferring them: a focus or
 * online event that lands 30s after the last fetch simply does nothing, and the next trigger past
 * the 60s mark revalidates on its own. This keeps the cooldown timer-free and cuts timer churn on
 * hot Vercel functions.
 */
export function sessionRevalidateDelay(lastFetchedAt: number, now: number): number {
  return Math.max(0, lastFetchedAt + SESSION_REVALIDATE_MIN_MS - now);
}

/** True when an opportunistic revalidation may run now (cooldown elapsed). */
export function shouldRevalidateSession(lastFetchedAt: number, now: number): boolean {
  return sessionRevalidateDelay(lastFetchedAt, now) === 0;
}

/**
 * Window event any flow can fire to ask the session provider to re-read `/api/me` - sign-in paths
 * without a `refresh()` in scope (OAuth handoffs, PIN migration, 2FA changes, other-tab storage).
 */
export const SESSION_REFRESH_EVENT = "fazer:session-refresh";

export function requestSessionRefresh(): void {
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SESSION_REFRESH_EVENT));
  } catch {
    // ignore
  }
}

/** Where someone signed in who hasn't set their password goes first, coming back to `next` afterwards. */
export const SETUP_PATH = "/setup";

/**
 * Where to go after signing in. Only same-site paths are allowed, so a crafted link can't send people to
 * another site, and the sign-in page itself falls back to the wallet so it can't loop.
 */
/**
 * Validates a post-auth redirect target. Beyond the obvious protocol-relative and backslash
 * shapes, browsers strip ASCII tab/newline characters out of URLs while parsing them, so a value
 * like slash-tab-slash-evil.example - raw or percent-encoded - can reassemble into a
 * protocol-relative external URL at navigation time. Every control character, whitespace and
 * backslash, literal or percent-encoded, is therefore rejected outright, and the first path
 * character must be a plain ASCII alphanumeric.
 */
export function safeNext(raw: string | null | undefined): string {
  const fallback = "/wallet";
  if (!raw) return fallback;
  // Raw control chars (incl. tab/newline), DEL, whitespace and backslashes anywhere in the value.
  if (/[\u0000-\u001f\u007f\s\\]/.test(raw)) return fallback;
  // Percent-encoded forms of the same: %00-%1f, %7f and %5c (backslash).
  if (/%(0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(raw)) return fallback;
  if (raw !== "/" && !/^\/[A-Za-z0-9]/.test(raw)) return fallback;
  if (raw === "/sign-in" || raw.startsWith("/sign-in?") || raw.startsWith("/sign-in/")) return fallback;
  if (raw === SETUP_PATH || raw.startsWith(SETUP_PATH + "?")) return fallback;
  return raw;
}
