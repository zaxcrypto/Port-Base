import { cache } from "react";
import { cookies } from "next/headers";
import { db } from "@/db/client";
import { MOCK, mockMode } from "./api/mocks";
import {
  APP_LOCK_COOKIE,
  evaluateAppLockAccess,
  getAppLockMethods,
  isAppLockArmed,
  getAppLockPreferences,
  getAppLockServerState,
  verifyAppLockCookie,
} from "./app-lock";
import type { AppLockMethods } from "./app-lock-state";
import { getOwnProfile } from "./profiles";
import { getRequestSession, isTwoStepLocked } from "./session";
import type { SessionUser } from "./session-state";

export type ServerShellBootstrap = {
  initialUser: SessionUser | null;
  appLockLocked: boolean;
  /** True only after the server verified this signed-in session may read the protected shell. */
  appLockVerifiedUnlocked: boolean;
  /** Whether App Lock is armed for this account (enabled preference plus a set method). */
  appLockRequired?: boolean;
  appLockMethods?: AppLockMethods;
};

const SIGNED_OUT_BOOTSTRAP: ServerShellBootstrap = { initialUser: null, appLockLocked: false, appLockVerifiedUnlocked: false, appLockRequired: false };
const MOCK_LOCK_METHODS: AppLockMethods = { passkey: false, pin: true, totp: false };

function validAvatarUrl(value: string | null): string | null {
  return value && /^(https:\/\/|\/)[^\s]*$/.test(value) ? value : null;
}

/**
 * Display-only protected-shell bootstrap read in the same dynamic server render that already
 * checks onboarding. It lets the sidebar account row and route shell paint the verified identity
 * on F5 while `/api/me` revalidates. It never authorizes anything: every API still checks the
 * real session and App Lock server-side.
 */
export const readServerShellBootstrap = cache(async (): Promise<ServerShellBootstrap> => {
  const cookieStore = await cookies();

  if (mockMode()) {
    const state = cookieStore.get("fazer_mock_session")?.value;
    if (state !== "setup" && state !== "profile" && state !== "ready") return SIGNED_OUT_BOOTSTRAP;
    const mockLock = cookieStore.get("fazer_mock_app_lock")?.value;
    const legacy = mockLock === "legacy";
    const locked = mockLock === "locked" || legacy;
    return {
      initialUser: MOCK.me.user,
      appLockLocked: locked,
      appLockVerifiedUnlocked: !locked,
      appLockRequired: locked,
      appLockMethods: legacy ? { pin: false, passkey: false, totp: false, legacyPassword: true } : MOCK_LOCK_METHODS,
    };
  }

  const session = await getRequestSession();
  if (!session) return SIGNED_OUT_BOOTSTRAP;
  if ((session.session as { mfaVerified?: boolean }).mfaVerified === false) return SIGNED_OUT_BOOTSTRAP;
  if (isTwoStepLocked(session)) return SIGNED_OUT_BOOTSTRAP;

  const database = db();
  const [profile, prefs, methods, lockState] = await Promise.all([
    getOwnProfile(database, session.user.id),
    getAppLockPreferences(database, session.user.id),
    getAppLockMethods(database, session.user.id),
    getAppLockServerState(database, session.user.id),
  ]);

  const proof = verifyAppLockCookie(cookieStore.get(APP_LOCK_COOKIE)?.value, session.user.id);
  const verdict = evaluateAppLockAccess({
    proof,
    lockedAt: lockState?.lockedAt ?? null,
    lastActivityAt: lockState?.lastActivityAt ?? null,
    timeoutMinutes: prefs.timeoutMinutes,
    nowMs: Date.now(),
  });
  const lockArmed = isAppLockArmed(prefs.enabled, methods);
  const locked = lockArmed && !verdict.unlocked;

  return {
    initialUser: {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      avatarUrl: validAvatarUrl(profile?.avatarUrl ?? null),
    },
    appLockLocked: locked,
    appLockVerifiedUnlocked: !locked,
    appLockRequired: lockArmed,
    appLockMethods: methods,
  };
});

/**
 * Protected-shell bootstrap carrying the server-authoritative lock verdict. When locked, the
 * layout renders ShellAppLockGate around AppShell in-place on the requested route (zero bytes of
 * shell or protected content mount while locked), so unlocking transitions in-place in React state
 * without redirecting through /unlock or reloading the document.
 */
export async function readProtectedShellBootstrap(): Promise<ServerShellBootstrap> {
  return readServerShellBootstrap();
}
