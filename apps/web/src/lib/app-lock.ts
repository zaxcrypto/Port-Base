import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { approvalPasswords, passkeys, settings, userAppLockState, userMfaSettings } from "@/db/schema";
import { apiError } from "@/lib/http";
import { log } from "@/lib/log";
import { mockMode } from "@/lib/mock-mode";
import {
  APP_LOCK_HINT_COOKIE,
  APP_LOCK_WINDOW_MS,
  isAppLockIdleExpired,
  resolvePrimaryAppLockView,
  type AppLockMethods,
  type AppLockView,
} from "./app-lock-state";
import { isPinHash } from "./pin-rules";

export {
  APP_LOCK_HINT_COOKIE,
  APP_LOCK_WINDOW_MS,
  isAppLockIdleExpired,
  resolvePrimaryAppLockView,
  type AppLockMethods,
  type AppLockView,
};

/**
 * App Lock (#GPay-style): a server-verified unlock gate for the whole app. The unlock is a signed,
 * expiring HttpOnly cookie with a sliding inactivity window - verified on the server for
 * PIN, TOTP and passkey factors, so no client-only overlay decides anything.
 *
 * Server-authoritative hardening: every cookie also carries its mint time, and force-lock events
 * (manual Lock Now, inactivity timeout, Telegram Mini App close) persist `lockedAt` in
 * `user_app_lock_state`. A cookie is valid only when minted after the last force-lock, so editing
 * client storage, or a cookie surviving a killed WebView, can never bypass the lock on any device.
 */
export const APP_LOCK_COOKIE = "fazer_app_lock";
const COOKIE_VERSION = "v2";

/** Inactivity windows the user may configure in Settings, in minutes. */
export const APP_LOCK_TIMEOUT_OPTIONS_MINUTES = [30, 60, 120, 300] as const;
export type AppLockTimeoutMinutes = (typeof APP_LOCK_TIMEOUT_OPTIONS_MINUTES)[number];
export const DEFAULT_APP_LOCK_TIMEOUT_MINUTES: AppLockTimeoutMinutes = 30;

export function isAppLockTimeoutMinutes(value: unknown): value is AppLockTimeoutMinutes {
  return typeof value === "number" && (APP_LOCK_TIMEOUT_OPTIONS_MINUTES as readonly number[]).includes(value);
}

function signingSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for app lock");
  return secret;
}

function signature(payload: string): string {
  return createHmac("sha256", signingSecret()).update(`fazer:app-lock:${COOKIE_VERSION}:${payload}`).digest("base64url");
}

function legacySignature(payload: string): string {
  return createHmac("sha256", signingSecret()).update(`fazer:app-lock:v1:${payload}`).digest("base64url");
}

export type AppLockCookieProof = { expiresAt: number; issuedAt: number };

/** Mints the unlock cookie value for `userId`, valid until `expiresAt` (ms epoch). */
export function signAppLockCookie(userId: string, expiresAtMs: number, issuedAtMs: number = Date.now()): string {
  const payload = `${userId}.${expiresAtMs}.${issuedAtMs}`;
  return `${payload}.${signature(payload)}`;
}

/**
 * Verifies an unlock cookie value for exactly this user at `now`: correct signature, correct user,
 * and still inside the inactivity window. Returns the expiry and mint time (ms epoch) when valid.
 * Legacy v1 cookies (no explicit mint time) are read with `issuedAt = exp - 30min`, exactly how
 * they were minted, so a deploy never force-locks an active session.
 */
export function verifyAppLockCookie(
  value: string | undefined | null,
  userId: string,
  now: Date = new Date(),
): AppLockCookieProof | null {
  if (!value) return null;
  const parts = value.split(".");
  // userIds are UUIDs without dots; expiry and mint time are digits; the signature is base64url.
  if (parts.length !== 4 && parts.length !== 3) return null;
  const legacy = parts.length === 3;
  const [id, expRaw, third, sig] = parts;
  if (id !== userId) return null;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp <= now.getTime()) return null;
  let issuedAt: number;
  let expected: string;
  let actualSig: string;
  if (legacy) {
    issuedAt = exp - APP_LOCK_WINDOW_MS;
    expected = legacySignature(`${id}.${expRaw}`);
    actualSig = third ?? "";
  } else {
    issuedAt = Number(third);
    if (!Number.isFinite(issuedAt) || issuedAt <= 0) return null;
    expected = signature(`${id}.${expRaw}.${third}`);
    actualSig = sig ?? "";
  }
  const a = Buffer.from(actualSig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { expiresAt: exp, issuedAt };
}

/** Set-cookie attributes for the unlock cookie. SameSite=None so Telegram's WebView frame keeps it. */
export function appLockCookieHeader(value: string, expiresAtMs: number): string {
  const attrs = [
    `${APP_LOCK_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=None",
    `Expires=${new Date(expiresAtMs).toUTCString()}`,
  ];
  return attrs.join("; ");
}

export function clearAppLockCookieHeader(): string {
  return `${APP_LOCK_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=None; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

/**
 * Client-readable hint that a valid unlock window probably exists. It carries no authority -
 * the signed HttpOnly cookie is still verified server-side before any protected UI renders.
 */
export function appLockHintCookieHeader(expiresAtMs: number): string {
  return [
    `${APP_LOCK_HINT_COOKIE}=1`,
    "Path=/",
    "Secure",
    "SameSite=None",
    `Expires=${new Date(expiresAtMs).toUTCString()}`,
  ].join("; ");
}

export function clearAppLockHintCookieHeader(): string {
  return `${APP_LOCK_HINT_COOKIE}=; Path=/; Secure; SameSite=None; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

/** Reads the unlock cookie from a request's cookie header without pulling in next/headers. */
export function readAppLockCookie(request: Request): string | null {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx < 0) continue;
    if (part.slice(0, eqIdx).trim() === APP_LOCK_COOKIE) return decodeURIComponent(part.slice(eqIdx + 1).trim());
  }
  return null;
}

/**
 * Which unlock factors this account can use: a registered passkey, the 6-digit Payment PIN
 * (or legacy password), and an enabled+verified Authenticator App TOTP secret.
 */
export async function getAppLockMethods(database: Database, userId: string): Promise<AppLockMethods> {
  const [pkRows, [pinRow], [mfaRow]] = await Promise.all([
    database.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, userId)).limit(1),
    database.select({ hash: approvalPasswords.hash }).from(approvalPasswords).where(eq(approvalPasswords.userId, userId)).limit(1),
    database
      .select({ enabled: userMfaSettings.enabled, secret: userMfaSettings.totpSecretEnc, verifiedAt: userMfaSettings.totpVerifiedAt })
      .from(userMfaSettings)
      .where(eq(userMfaSettings.userId, userId))
      .limit(1),
  ]);
  return {
    passkey: pkRows.length > 0,
    pin: Boolean(pinRow?.hash && isPinHash(pinRow.hash)),
    totp: Boolean(mfaRow?.enabled && mfaRow.secret && mfaRow.verifiedAt),
    // A pre-PIN Security Password is still a credential: the account must stay locked behind it
    // (and upgrade to a PIN while unlocking) instead of being treated as unprotected.
    legacyPassword: Boolean(pinRow?.hash && !isPinHash(pinRow.hash)),
  };
}

/**
 * The single App Lock arming rule shared by every server surface (status, shell bootstrap,
 * extension sync, read enforcement): the switch is on and the account holds ANY unlock
 * credential. Only a methodless account (fresh onboarding) is left unlocked.
 */
export function isAppLockArmed(enabled: boolean, methods: AppLockMethods): boolean {
  return enabled && (methods.pin || methods.passkey || methods.totp || methods.legacyPassword === true);
}

/** The user's App Lock preferences: master switch and inactivity window. Defaults mirror the fixed 30-minute lock. */
export type AppLockPreferences = { enabled: boolean; timeoutMinutes: AppLockTimeoutMinutes };

export async function getAppLockPreferences(database: Database, userId: string): Promise<AppLockPreferences> {
  const [row] = await database
    .select({ enabled: settings.appLockEnabled, timeoutMinutes: settings.appLockTimeoutMinutes })
    .from(settings)
    .where(eq(settings.userId, userId))
    .limit(1);
  return {
    enabled: row?.enabled ?? true,
    timeoutMinutes: isAppLockTimeoutMinutes(row?.timeoutMinutes) ? row.timeoutMinutes : DEFAULT_APP_LOCK_TIMEOUT_MINUTES,
  };
}

/** Server-authoritative force-lock/activity state. Null when the user has never locked or unlocked. */
export type AppLockServerState = {
  lockedAt: Date | null;
  unlockedAt: Date | null;
  lastActivityAt: Date | null;
};

export async function getAppLockServerState(database: Database, userId: string): Promise<AppLockServerState | null> {
  const [row] = await database
    .select({
      lockedAt: userAppLockState.lockedAt,
      unlockedAt: userAppLockState.unlockedAt,
      lastActivityAt: userAppLockState.lastActivityAt,
    })
    .from(userAppLockState)
    .where(eq(userAppLockState.userId, userId))
    .limit(1);
  return row ?? null;
}

async function upsertAppLockServerState(
  database: Database,
  userId: string,
  patch: Partial<{ lockedAt: Date | null; unlockedAt: Date | null; lastActivityAt: Date | null }>,
): Promise<void> {
  await database
    .insert(userAppLockState)
    .values({ userId, ...patch })
    .onConflictDoUpdate({ target: userAppLockState.userId, set: patch });
}

/** Records a successful factor verification: clears the force-lock and starts the activity clock. */
export async function recordAppLockUnlock(database: Database, userId: string, now: Date = new Date()): Promise<void> {
  await upsertAppLockServerState(database, userId, { lockedAt: null, unlockedAt: now, lastActivityAt: now });
}

/** Records a force-lock (manual, inactivity, or Telegram Mini App close). Applies to every device. */
export async function recordAppLockLocked(database: Database, userId: string, now: Date = new Date()): Promise<void> {
  await upsertAppLockServerState(database, userId, { lockedAt: now });
}

/** Records the throttled real-activity heartbeat while unlocked. */
export async function recordAppLockActivity(database: Database, userId: string, now: Date = new Date()): Promise<void> {
  await upsertAppLockServerState(database, userId, { lastActivityAt: now });
}

/**
 * Pure server-side access decision shared by `/api/security/app-lock/status` and the sensitive-read
 * enforcement helper. A session is treated as unlocked only when every one of these holds:
 * - the signed cookie is cryptographically valid and unexpired;
 * - the cookie was minted after the last server-side force-lock (so a lock anywhere locks everywhere,
 *   and a cookie surviving a killed Telegram WebView cannot reopen it);
 * - the recorded activity heartbeat is still inside the configured inactivity window (when one exists).
 */
export function evaluateAppLockAccess(p: {
  proof: AppLockCookieProof | null;
  lockedAt: Date | null;
  lastActivityAt: Date | null;
  timeoutMinutes: number;
  nowMs: number;
}): { unlocked: boolean; reason: "no_cookie" | "force_locked" | "idle_expired" | "unlocked" } {
  if (!p.proof) return { unlocked: false, reason: "no_cookie" };
  if (p.lockedAt && p.proof.issuedAt <= p.lockedAt.getTime()) return { unlocked: false, reason: "force_locked" };
  if (p.lastActivityAt && isAppLockIdleExpired(p.lastActivityAt.getTime(), p.nowMs, p.timeoutMinutes * 60_000)) {
    return { unlocked: false, reason: "idle_expired" };
  }
  return { unlocked: true, reason: "unlocked" };
}

/**
 * Sensitive money/profile enforcement for locked sessions. Returns null when the request may proceed, or a
 * 423 APP_LOCK_REQUIRED response when App Lock is engaged for this account and the session holds no
 * fresh, post-lock unlock proof. Mirrors the gate's own engagement rule exactly (`isAppLockArmed`):
 * the feature must be switched on in Settings AND the account must hold an unlock credential.
 */
export async function requireAppLockReadAccess(database: Database, request: Request, userId: string): Promise<Response | null> {
  // Mock fixtures have no real session or lock state; enforcement would break every e2e page.
  if (mockMode()) return null;
  const [prefs, methods, lockState] = await Promise.all([
    getAppLockPreferences(database, userId),
    getAppLockMethods(database, userId),
    getAppLockServerState(database, userId),
  ]);
  if (!isAppLockArmed(prefs.enabled, methods)) return null;
  const cookieValue = readAppLockCookie(request);
  const proof = verifyAppLockCookie(cookieValue, userId);
  const verdict = evaluateAppLockAccess({
    proof,
    lockedAt: lockState?.lockedAt ?? null,
    lastActivityAt: lockState?.lastActivityAt ?? null,
    timeoutMinutes: prefs.timeoutMinutes,
    nowMs: Date.now(),
  });
  if (verdict.unlocked) return null;
  let path = "unknown";
  try {
    path = new URL(request.url).pathname;
  } catch {
    // Relative or synthetic URL in tests.
  }
  // Expected refusals (no cookie, force-locked, idle-expired lease) are routine while App Lock is
  // engaged - background readers hit them on every load. Only a presented cookie that fails
  // verification (forged, tampered, another user's) is anomalous enough to warn.
  if (verdict.reason === "no_cookie" && cookieValue) {
    log.warn("app_lock.read_blocked", { reason: "invalid_cookie", path });
  } else {
    log.info("app_lock.read_blocked", { reason: verdict.reason, path });
  }
  return apiError(423, "APP_LOCK_REQUIRED", "Unlock Fazer to continue.");
}
