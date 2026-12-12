import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { mockMode } from "@/lib/api/mocks";
import {
  appLockCookieHeader,
  appLockHintCookieHeader,
  getAppLockPreferences,
  recordAppLockUnlock,
  signAppLockCookie,
} from "@/lib/app-lock";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded } from "@/lib/http";
import { mfaVerifyErrorResponse, verifyUserTotp } from "@/lib/mfa";
import { verifyMfaPasskeyAssertion } from "@/lib/mfa-passkey";
import { migrateLegacyPasswordToPin, verifyCurrentPin } from "@/lib/payment-pin";
import { pinProblem } from "@/lib/pin-rules";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { refreshSessionFreshness, requireSession } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";

const bodySchema = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("pin"),
    pin: z.string().regex(/^\d{6}$/, "PIN must be exactly 6 digits."),
  }),
  z.object({
    method: z.literal("totp"),
    code: z.string().trim().min(6).max(12),
  }),
  z.object({
    method: z.literal("passkey"),
    assertion: z.union([z.string().min(1), z.record(z.string(), z.unknown())]),
  }),
  z.object({
    // Legacy Security Password accounts unlock by proving that password while upgrading to a
    // 6-digit PIN in the same step, so App Lock never has to fall open for them.
    method: z.literal("migrate_pin"),
    currentPassword: z.string().min(1).max(128),
    newPin: z.string().regex(/^\d{6}$/, "PIN must be exactly 6 digits."),
  }),
]);

/**
 * POST /api/security/app-lock/verify
 * Verifies Passkey, 6-digit Payment PIN, Authenticator App TOTP code, or (legacy accounts) the
 * Security Password together with the PIN upgrade, and issues the signed
 * HttpOnly unlock cookie with the user's configured sliding inactivity window. The verification is
 * recorded server-side, clearing any force-lock, so a cookie minted before a lock can never reopen it.
 */
export async function POST(request: Request) {
  return guarded("security/app-lock/verify", async () => {
    await connection();
    if (mockMode()) {
      const parsedMock = bodySchema.safeParse(await request.json().catch(() => null));
      if (!parsedMock.success) return badRequest(parsedMock.error);
      if (parsedMock.data.method === "migrate_pin") {
        const problem = pinProblem(parsedMock.data.newPin);
        if (problem) return apiError(400, "PIN_TOO_WEAK", problem);
        if (parsedMock.data.currentPassword !== "legacy-pass") {
          return apiError(403, "PASSWORD_INVALID", "Incorrect Security Password.");
        }
      } else if (parsedMock.data.method !== "pin") {
        return apiError(403, "PIN_INVALID", "Use the 6-digit Payment PIN.");
      }
      const headers = new Headers();
      headers.append("set-cookie", "fazer_mock_app_lock=unlocked; Path=/; SameSite=Lax");
      return Response.json({ unlocked: true, expiresAt: null, timeoutMinutes: 30 }, { headers });
    }
    const ip = clientIp(request.headers);
    const [authSession, ipLimit, rawBody] = await Promise.all([
      requireSession(),
      limitRequest(`app-lock-verify-ip:${ip}`, 30, 15 * 60 * 1000),
      request.json().catch(() => null),
    ]);
    if (ipLimit) return ipLimit;
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;

    const userLimit = await limitRequest(`app-lock-verify:${user.id}`, 15, 15 * 60 * 1000);
    if (userLimit) return userLimit;

    const parsed = bodySchema.safeParse(rawBody);
    if (!parsed.success) return badRequest(parsed.error);

    if (parsed.data.method === "pin") {
      const result = await verifyCurrentPin(db(), { userId: user.id, pin: parsed.data.pin });
      if (!result.ok) {
        if (result.reason === "locked" && result.lockedUntil) {
          const retryAfter = Math.max(1, Math.ceil((result.lockedUntil.getTime() - Date.now()) / 1000));
          return apiError(429, "PIN_LOCKED", result.message, { headers: { "retry-after": String(retryAfter) } });
        }
        if (result.reason === "pin_not_set") return apiError(409, "PIN_NOT_SET", result.message);
        return apiError(403, "PIN_INVALID", result.message);
      }
    } else if (parsed.data.method === "migrate_pin") {
      const result = await migrateLegacyPasswordToPin(db(), {
        userId: user.id,
        currentPassword: parsed.data.currentPassword,
        newPin: parsed.data.newPin,
      });
      if (!result.ok) {
        switch (result.reason) {
          case "weak_pin":
            return apiError(400, "PIN_TOO_WEAK", result.message);
          case "already_set":
            return apiError(409, "PIN_ALREADY_SET", result.message);
          case "password_not_set":
            return apiError(409, "PASSWORD_NOT_SET", result.message);
          case "locked": {
            const retryAfter = Math.max(1, Math.ceil((result.lockedUntil.getTime() - Date.now()) / 1000));
            return apiError(429, "PIN_LOCKED", result.message, { headers: { "retry-after": String(retryAfter) } });
          }
          default:
            return apiError(403, "PASSWORD_INVALID", result.message);
        }
      }
    } else if (parsed.data.method === "totp") {
      const result = await verifyUserTotp(db(), { userId: user.id, code: parsed.data.code });
      if (!result.ok) return mfaVerifyErrorResponse(result);
    } else {
      const result = await verifyMfaPasskeyAssertion(db(), {
        userId: user.id,
        mode: "login",
        assertion: parsed.data.assertion,
        rp: stepUpRp(authEnv().BETTER_AUTH_URL),
      });
      if (!result.ok) {
        return apiError(401, "PASSKEY_INVALID", "Passkey verification failed. Try again.");
      }
    }

    const now = new Date();
    const [, prefs] = await Promise.all([
      refreshSessionFreshness(db(), authSession.session.id, now),
      getAppLockPreferences(db(), user.id),
      recordAppLockUnlock(db(), user.id, now),
    ]);
    const windowMs = prefs.timeoutMinutes * 60_000;
    const expiresAtMs = now.getTime() + windowMs;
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
