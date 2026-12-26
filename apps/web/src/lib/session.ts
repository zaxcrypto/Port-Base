import { createHmac } from "node:crypto";
import { cache } from "react";
import { eq } from "drizzle-orm";
import { headers as requestHeaders } from "next/headers";
import { db, type Database } from "@/db/client";
import { approvalPasswords, profiles, sessions } from "@/db/schema";
import type { MeResponse } from "./api/contract";
import type { ApprovalStatus } from "./approval-password";
import { apiError } from "./http";
import type { Auth, AuthEnv } from "./auth";
import { sessionMfaVerificationFlags } from "./mfa";
import { mockMode } from "./mock-mode";

export type SessionRecord = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;
export type SessionUser = SessionRecord["user"];

/**
 * Renews Better Auth session activity after a successful server-side credential or step-up check.
 * Intentionally updates only `updatedAt` and never overwrites `createdAt`, because `requireSignIn()`
 * relies on `sessions.createdAt` as the true original sign-in timestamp for fresh-login checks.
 */
export async function refreshSessionFreshness(database: Database, sessionId: string, now: Date = new Date()): Promise<void> {
  await database
    .update(sessions)
    .set({ updatedAt: now })
    .where(eq(sessions.id, sessionId));
}

function isMfaLocked(session: SessionRecord): boolean {
  return (session.session as { mfaVerified?: boolean }).mfaVerified === false;
}

/**
 * True while a user with Two-Step Verification enabled hasn't passed the login-password gate yet.
 * Every protected API refuses the session with 403 TWO_STEP_REQUIRED; only `/api/auth/2sv/*`,
 * `/api/me` (safe status), and sign-out stay reachable, exactly as the 2FA gate does.
 */
export function isTwoStepLocked(session: SessionRecord): boolean {
  return (session.session as { twoStepVerified?: boolean }).twoStepVerified === false;
}

function twoStepRequiredResponse(): Response {
  return apiError(403, "TWO_STEP_REQUIRED", "Two-Step Verification is required to continue");
}

/**
 * Request-scoped Better Auth session lookup deduplicated via React `cache()` so multiple
 * layouts, guards, and helpers in a single render/request never fire parallel `sessions`/`users`
 * queries against Supabase's transaction pooler.
 */
export const getRequestSession = cache(async (): Promise<SessionRecord | null> => {
  // Read headers first: marks the route dynamic so `next build` never evaluates auth without secrets.
  const headers = await requestHeaders();
  const { auth } = await import("./auth");
  return auth().api.getSession({ headers });
});

/**
 * Onboarding is complete only when the account has BOTH a Payment PIN/password and a claimed
 * Fazer ID profile - a provisioned wallet alone never unlocks the app. Memoized per request via
 * React `cache()` so repeated checks in the same render share one lookup.
 */
// A finished setup (Payment PIN + Fazer ID) is never undone, so a positive result is remembered per
// instance for a few minutes: every authenticated API call otherwise pays two extra queries for it.
const ONBOARDING_COMPLETE_TTL_MS = 5 * 60_000;
const onboardingCompleteUntil = new Map<string, number>();

const onboardingIncomplete = cache(async (userId: string): Promise<boolean> => {
  const knownUntil = onboardingCompleteUntil.get(userId);
  if (knownUntil && knownUntil > Date.now()) return false;
  const database = db();
  const [[pinRow], [profileRow]] = await Promise.all([
    database.select({ hash: approvalPasswords.hash }).from(approvalPasswords).where(eq(approvalPasswords.userId, userId)).limit(1),
    database.select({ userId: profiles.userId }).from(profiles).where(eq(profiles.userId, userId)).limit(1),
  ]);
  const incomplete = !pinRow?.hash || !profileRow;
  if (!incomplete) {
    if (onboardingCompleteUntil.size >= 5_000) onboardingCompleteUntil.clear();
    onboardingCompleteUntil.set(userId, Date.now() + ONBOARDING_COMPLETE_TTL_MS);
  }
  return incomplete;
});

async function requireSessionFromRecord(
  session: SessionRecord | null,
  opts: { allowIncompleteSetup?: boolean } = {},
): Promise<SessionRecord | Response> {
  if (!session) return apiError(401, "UNAUTHORIZED", "Sign in to continue");
  if (isMfaLocked(session)) return apiError(403, "MFA_REQUIRED", "Two-factor authentication is required to continue");
  if (isTwoStepLocked(session)) return twoStepRequiredResponse();
  // A user who provisioned a wallet but never set their Payment PIN or Fazer ID must not reach
  // app data through the API either - the server layout redirects the page, and this closes the
  // fetch path so no balance or activity can be read (or flashed) before setup is finished.
  if (!opts.allowIncompleteSetup && !mockMode() && (await onboardingIncomplete(session.user.id))) {
    return apiError(403, "ONBOARDING_REQUIRED", "Finish setting up your account to continue");
  }
  return session;
}

/**
 * The signed-in user with a verified session (including 2FA if enabled), or a 401/403 response:
 *
 *   const user = await requireUser();
 *   if (user instanceof Response) return user;
 */
export async function requireUser(): Promise<SessionUser | Response> {
  const session = await requireSessionFromRecord(await getRequestSession());
  if (session instanceof Response) return session;
  return session.user;
}

/**
 * The signed-in user WITHOUT the onboarding completion check - only for the handful of endpoints
 * the setup wizard itself needs (wallet provisioning, Payment PIN setup, Fazer ID creation,
 * passkey setup) plus the claim flow, which recipients often complete before finishing setup.
 * Everything else must use `requireUser`, which refuses unfinished accounts with ONBOARDING_REQUIRED.
 */
export async function requireUserAllowingSetup(): Promise<SessionUser | Response> {
  const session = await requireSessionFromRecord(await getRequestSession(), { allowIncompleteSetup: true });
  if (session instanceof Response) return session;
  return session.user;
}

export async function requireSessionWith(
  a: Auth,
  headers: Headers,
  opts: { allowIncompleteSetup?: boolean } = {},
): Promise<SessionRecord | Response> {
  const session = await a.api.getSession({ headers });
  return requireSessionFromRecord(session, opts);
}

/** The full verified session, or a 401/403 response. */
export async function requireSession(): Promise<SessionRecord | Response> {
  return requireSessionFromRecord(await getRequestSession());
}

/** The full verified session without the onboarding completion check, for setup-only credential routes. */
export async function requireSessionAllowingSetup(): Promise<SessionRecord | Response> {
  return requireSessionFromRecord(await getRequestSession(), { allowIncompleteSetup: true });
}

export async function requireUserWith(
  a: Auth,
  headers: Headers,
  opts: { allowIncompleteSetup?: boolean } = {},
): Promise<SessionUser | Response> {
  const session = await requireSessionWith(a, headers, opts);
  if (session instanceof Response) return session;
  return session.user;
}

/**
 * Returns the full session (user + session row), strictly enforcing 2FA verification when enabled.
 */
export async function requireVerifiedSession(): Promise<SessionRecord | Response> {
  const session = await getRequestSession();
  if (!session) return apiError(401, "UNAUTHORIZED", "Sign in to continue");
  if (isMfaLocked(session)) return apiError(403, "MFA_REQUIRED", "Two-factor authentication is required to continue");
  if (isTwoStepLocked(session)) return twoStepRequiredResponse();
  return session;
}

/**
 * Returns the authenticated session EVEN IF `mfaVerified === false`.
 * Strictly restricted to `/api/auth/session`, `/api/auth/logout`, `/api/auth/2fa/verify/*`, and `/api/me`
 * (which returns only safe MFA-required status when locked).
 */
export async function requireAuthSessionAllowUnverifiedMfa(): Promise<SessionRecord | Response> {
  const session = await getRequestSession();
  if (!session) return apiError(401, "UNAUTHORIZED", "Sign in to continue");
  return session;
}

export async function requireAuthSessionAllowUnverifiedMfaWith(a: Auth, headers: Headers): Promise<SessionRecord | Response> {
  const session = await a.api.getSession({ headers });
  if (!session) return apiError(401, "UNAUTHORIZED", "Sign in to continue");
  return session;
}

/** The signed-in user and when they signed in with Google, for steps that need a recent sign-in. Or a 401/403 response. */
export async function requireSignIn(): Promise<{ user: SessionUser; signedInAt: Date } | Response> {
  const session = await getRequestSession();
  if (!session) return apiError(401, "UNAUTHORIZED", "Sign in to continue");
  if (isMfaLocked(session)) return apiError(403, "MFA_REQUIRED", "Two-factor authentication is required to continue");
  if (isTwoStepLocked(session)) return twoStepRequiredResponse();
  const signedInAt = session.session.viaTelegram === true ? new Date(0) : new Date(session.session.createdAt);
  return { user: session.user, signedInAt };
}

/**
 * requireSignIn for a given auth instance. A session minted from Telegram Mini App init data proves only
 * the linked Telegram account, never a Google sign-in, so it is never fresh: its signedInAt is the epoch,
 * which every "signed in within ..." check (a first password, a password reset) refuses.
 */
export async function requireSignInWith(a: Auth, headers: Headers): Promise<{ user: SessionUser; signedInAt: Date } | Response> {
  const session = await a.api.getSession({ headers });
  if (!session) return apiError(401, "UNAUTHORIZED", "Sign in to continue");
  if (isMfaLocked(session)) return apiError(403, "MFA_REQUIRED", "Two-factor authentication is required to continue");
  if (isTwoStepLocked(session)) return twoStepRequiredResponse();
  const signedInAt = session.session.viaTelegram === true ? new Date(0) : new Date(session.session.createdAt);
  return { user: session.user, signedInAt };
}

/** The session cookie's lifetime: session.expiresIn in auth.ts. */
export const SESSION_COOKIE_MAX_AGE_S = 60 * 60 * 24 * 7;

/**
 * The `Set-Cookie` header value Better Auth would write for a session token. The cookie is signed
 * (`<token>.<base64 HMAC-SHA256(token, secret)>`, URL-encoded, better-call's signCookieValue), named
 * `__Secure-better-auth.session_token` on https deployments and `better-auth.session_token` on
 * localhost, and carries the same attributes auth.ts configures: SameSite=None so it reaches the
 * wallet framed on X and Telegram's WebView, and Secure, which SameSite=None requires.
 */
export function sessionCookieHeader(token: string, p: { secret: string; secure: boolean; maxAgeSeconds?: number }): string {
  const signature = createHmac("sha256", p.secret).update(token).digest("base64");
  const name = `${p.secure ? "__Secure-" : ""}better-auth.session_token`;
  const value = encodeURIComponent(`${token}.${signature}`);
  const maxAge = p.maxAgeSeconds ?? SESSION_COOKIE_MAX_AGE_S;
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${maxAge}`;
}

/**
 * Mints a Better Auth session row for `userId` and returns the `Set-Cookie` header value that proves
 * it. For flows that create a session outside Better Auth's own endpoints: a linked Telegram identity
 * signing into the Mini App (`viaTelegram: true`, so it never counts as a fresh Google sign-in), and the
 * Mini App exchanging a finished external-browser Google sign-in (a genuine Google sign-in, so not).
 */
export async function mintSessionCookieWith(
  a: Auth,
  env: AuthEnv,
  userId: string,
  opts: { viaTelegram?: boolean } = {},
): Promise<string> {
  const ctx = await a.$context;
  // Fails closed on a policy read error: the session is minted with both flags false, never
  // verified - the login gates demand verification again once they can read the policy.
  const flags = await sessionMfaVerificationFlags(db(), userId);
  // createSession(userId, dontRememberMe, override, overrideAll, storageOptions). Better Auth spreads the
  // additionalFields defaults after `override`, so only overrideAll lets it stick.
  const session = await ctx.internalAdapter.createSession(
    userId,
    false,
    { viaTelegram: opts.viaTelegram === true, mfaVerified: flags.mfaVerified, twoStepVerified: flags.twoStepVerified },
    true,
  );
  return sessionCookieHeader(session.token, {
    secret: env.BETTER_AUTH_SECRET,
    secure: env.BETTER_AUTH_URL.startsWith("https://"),
  });
}

/** The app's auth and env: `mintSessionCookieWith` for route handlers. */
export async function mintSessionCookie(userId: string, opts: { viaTelegram?: boolean } = {}): Promise<string> {
  const { auth, authEnv } = await import("./auth");
  return mintSessionCookieWith(auth(), authEnv(), userId, opts);
}

/** The signed-in user, or null. For flows that handle "signed out" themselves. */
export async function currentUser(): Promise<SessionUser | null> {
  const session = await getRequestSession();
  if (!session || isMfaLocked(session) || isTwoStepLocked(session)) return null;
  return session.user;
}

export async function currentUserWith(a: Auth, headers: Headers): Promise<SessionUser | null> {
  const session = await a.api.getSession({ headers });
  if (!session || isMfaLocked(session) || isTwoStepLocked(session)) return null;
  return session.user;
}

/**
 * The /api/me body. The avatar is always the Fazer profile's (`/ai-avatars/...` or an uploaded https
 * one); `users.image`, which Google OAuth fills with the account's profile picture, is never shown,
 * profile pictures in Fazer are Fazer-assigned. Only site paths and https URLs pass through, so the
 * UI never renders a script or mixed-content URL.
 */
export function toMeResponse(
  user: Pick<SessionUser, "id" | "email" | "name" | "image">,
  approvals: Pick<ApprovalStatus, "password" | "resetAfter">,
  profile?: {
    username: string;
    displayName: string;
    avatarUrl: string;
    bio?: string | null;
    discoverable?: boolean;
    isPrivate?: boolean;
    walletPublic?: boolean;
  } | null,
): MeResponse {
  const avatar = profile?.avatarUrl ?? null;
  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: avatar && /^(https:\/\/|\/)[^\s]*$/.test(avatar) ? avatar : null,
    },
    security: { password: approvals.password, resetAfter: approvals.resetAfter?.toISOString() ?? null },
    ...(profile !== undefined ? { profile } : {}),
  };
}
