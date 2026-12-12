import { connection } from "next/server";
import { mockMode } from "@/lib/api/mocks";
import { db } from "@/db/client";
import {
  evaluateAppLockAccess,
  getAppLockMethods,
  getAppLockPreferences,
  getAppLockServerState,
  isAppLockArmed,
  readAppLockCookie,
  verifyAppLockCookie,
} from "@/lib/app-lock";
import { guarded, mockResponse } from "@/lib/http";
import { coalesceInFlight } from "@/lib/server-coalesce";
import { requireUserAllowingSetup } from "@/lib/session";
import { verifyTmaLaunchMs } from "@/lib/telegram";
import { limitRequest } from "@/lib/rate-limit";

export const maxDuration = 10;

/**
 * GET /api/security/app-lock/status
 * Reports whether the current user's session holds a fresh App Lock unlock cookie and which
 * unlock methods are available on the account. Only methodless accounts (no PIN, passkey, TOTP
 * or legacy Security Password) are reported as `required: false`, so onboarding is never blocked
 * while any account holding a credential stays locked.
 *
 * The answer is server-authoritative: the signed cookie must be valid, minted after the last
 * force-lock recorded in `user_app_lock_state`, and inside the configured inactivity window.
 * `enabled` and `timeoutMinutes` mirror the user's Settings so the gate drives its idle timers
 * from the same source of truth.
 */
export async function GET(request: Request) {
  return guarded("security/app-lock/status", async () => {
    await connection();
    // Mock fixtures have no database or real session, so no unlock methods can be enrolled:
    // report the same not-required answer a methodless account gets, or every e2e page would lock.
    if (mockMode()) {
      const cookieParts = (request.headers.get("cookie") ?? "").split(";").map((part) => part.trim());
      const locked = cookieParts.includes("fazer_mock_app_lock=locked");
      if (cookieParts.includes("fazer_mock_app_lock=legacy")) {
        return mockResponse({
          status: 200,
          body: {
            required: true,
            enabled: true,
            timeoutMinutes: 30,
            unlocked: false,
            locked: true,
            hasPaymentPin: false,
            expiresAt: null,
            methods: { pin: false, passkey: false, totp: false, legacyPassword: true },
          },
        });
      }
      return mockResponse({
        status: 200,
        body: locked
          ? {
              required: true,
              enabled: true,
              timeoutMinutes: 30,
              unlocked: false,
              locked: true,
              hasPaymentPin: true,
              expiresAt: null,
              methods: { pin: true, passkey: false, totp: false },
            }
          : {
              required: false,
              enabled: false,
              timeoutMinutes: 30,
              unlocked: true,
              locked: false,
              hasPaymentPin: false,
              expiresAt: null,
              methods: { pin: false, passkey: false, totp: false },
            },
      });
    }
    const user = await requireUserAllowingSetup();
    if (user instanceof Response) return user;

    const rateLimitedUser = await limitRequest(`app-lock-status:${user.id}`, 120);
    if (rateLimitedUser) return rateLimitedUser;
    const [methods, prefs, lockState] = await coalesceInFlight(`app-lock-status:${user.id}`, () =>
      Promise.all([
        getAppLockMethods(db(), user.id),
        getAppLockPreferences(db(), user.id),
        getAppLockServerState(db(), user.id),
      ]),
    );
    const hasPaymentPin = methods.pin;
    // Arming is credential-based, not PIN-based: a passkey-only or legacy Security Password account
    // with App Lock on stays locked (the gate offers passkey/TOTP or the PIN upgrade), never Home.
    if (!isAppLockArmed(prefs.enabled, methods)) {
      return Response.json(
        {
          required: false,
          enabled: prefs.enabled,
          timeoutMinutes: prefs.timeoutMinutes,
          unlocked: true,
          locked: false,
          hasPaymentPin,
          expiresAt: null,
          methods,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    // Telegram Mini App launch invalidation: the WebView cookie jar (and even sessionStorage)
    // survives close-and-reopen in Telegram's warm-WebView model, so neither the cookie nor any
    // client-side marker can be trusted to mean continuous use. What Telegram does sign fresh on
    // every genuine cold launch is initData's auth_date. When the client presents valid initData
    // whose launch time postdates the unlock cookie's mint, the proof is void for this launch -
    // the user must unlock again in-session. A proof minted after the launch (the unlock that
    // just happened in this session) always passes, and a page reload carries the same launch
    // timestamp, so reloads never relock. The signal can only ever force-lock, never unlock.
    let proof = verifyAppLockCookie(readAppLockCookie(request), user.id);
    const tmaLaunchMs = verifyTmaLaunchMs(request.headers.get('x-fazer-tma-init-data'));
    if (proof && tmaLaunchMs !== null && proof.issuedAt <= tmaLaunchMs) proof = null;
    const nowMs = Date.now();
    const verdict = evaluateAppLockAccess({
      proof,
      lockedAt: lockState?.lockedAt ?? null,
      lastActivityAt: lockState?.lastActivityAt ?? null,
      timeoutMinutes: prefs.timeoutMinutes,
      nowMs,
    });
    return Response.json(
      {
        required: true,
        enabled: true,
        timeoutMinutes: prefs.timeoutMinutes,
        unlocked: verdict.unlocked,
        locked: !verdict.unlocked,
        hasPaymentPin,
        expiresAt: verdict.unlocked && proof ? new Date(proof.expiresAt).toISOString() : null,
        methods,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  });
}
