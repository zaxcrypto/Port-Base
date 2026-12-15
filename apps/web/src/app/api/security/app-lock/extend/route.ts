import { connection } from "next/server";
import { db } from "@/db/client";
import {
  appLockCookieHeader,
  appLockHintCookieHeader,
  evaluateAppLockAccess,
  getAppLockMethods,
  getAppLockPreferences,
  getAppLockServerState,
  isAppLockArmed,
  readAppLockCookie,
  recordAppLockActivity,
  signAppLockCookie,
  verifyAppLockCookie,
} from "@/lib/app-lock";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

/**
 * POST /api/security/app-lock/extend
 * Slides an already-valid unlock cookie forward by another inactivity window on real user activity,
 * sized by the user's configured timeout. Fails closed with 401 APP_LOCK_REQUIRED when the cookie is
 * missing, expired, minted before the last server-side force-lock, or past the recorded activity
 * window - never mints a fresh unlock without factor verification. Accounts whose App Lock is not
 * armed (the switch is off, or no credential exists yet) are answered unlocked instead: no lease can
 * ever exist for them, and a 401 is meaningless to a gate that was never supposed to engage.
 */
export async function POST(request: Request) {
  return guarded("security/app-lock/extend", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`app-lock-extend:${user.id}`, 30, 15 * 60 * 1000);
    if (limited) return limited;

    const [prefs, methods, lockState] = await Promise.all([
      getAppLockPreferences(db(), user.id),
      getAppLockMethods(db(), user.id),
      getAppLockServerState(db(), user.id),
    ]);
    // Unarmed accounts (switch off, or no credential yet) hold no unlock cookie by definition:
    // answering 401 here is what the client gate mistook for a lock trigger, so mirror
    // requireAppLockReadAccess and confirm the unlock instead of demanding a lease that can never exist.
    if (!isAppLockArmed(prefs.enabled, methods)) {
      return Response.json({ unlocked: true, expiresAt: null, timeoutMinutes: prefs.timeoutMinutes });
    }
    const existing = verifyAppLockCookie(readAppLockCookie(request), user.id);
    const verdict = evaluateAppLockAccess({
      proof: existing,
      lockedAt: lockState?.lockedAt ?? null,
      lastActivityAt: lockState?.lastActivityAt ?? null,
      timeoutMinutes: prefs.timeoutMinutes,
      nowMs: Date.now(),
    });
    if (!verdict.unlocked) {
      return apiError(401, "UNAUTHORIZED", "App lock verification required.");
    }

    const now = new Date();
    await recordAppLockActivity(db(), user.id, now);
    const expiresAtMs = now.getTime() + prefs.timeoutMinutes * 60_000;
    const cookie = signAppLockCookie(user.id, expiresAtMs, now.getTime());
    const headers = new Headers();
    headers.append("set-cookie", appLockCookieHeader(cookie, expiresAtMs));
    headers.append("set-cookie", appLockHintCookieHeader(expiresAtMs));
    return Response.json(
      { unlocked: true, expiresAt: new Date(expiresAtMs).toISOString(), timeoutMinutes: prefs.timeoutMinutes },
      { headers },
    );
  });
}
