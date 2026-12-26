import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { RESET_SIGN_IN_MS } from "@/lib/approval-password";
import {
  appLockCookieHeader,
  appLockHintCookieHeader,
  getAppLockPreferences,
  recordAppLockUnlock,
  signAppLockCookie,
} from "@/lib/app-lock";
import { apiError, badRequest, guarded } from "@/lib/http";
import {
  cancelPasskeyRecovery,
  completePasskeyRecovery,
  getPasskeyRecoveryStatus,
  startPasskeyRecovery,
} from "@/lib/passkey-recovery";
import { sendPinResetOtpEmail, userHasPasskey } from "@/lib/payment-pin";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireSignIn } from "@/lib/session";

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send-otp") }),
  z.object({ action: z.literal("start"), otp: z.string().regex(/^\d{6}$/, "Code must be 6 digits.") }),
  z.object({
    action: z.literal("complete"),
    newPin: z.string().regex(/^\d{6}$/, "PIN must be exactly 6 digits."),
  }),
]);

/**
 * GET /api/passkey/recovery
 * Returns whether a 48-hour lost-passkey recovery timer is active or ready for this user.
 */
export async function GET() {
  return guarded("passkey:recovery:get", async () => {
    await connection();
    const signedIn = await requireSignIn();
    if (signedIn instanceof Response) return signedIn;
    const status = await getPasskeyRecoveryStatus(db(), signedIn.user.id);
    return Response.json(status);
  });
}

/**
 * POST /api/passkey/recovery
 * Time-delayed lost-passkey recovery (48h cooldown + immediate security alert email + 1-click cancel):
 * - `send-otp`: emails a 6-digit verification code (requires fresh non-Telegram sign-in <= 15m).
 * - `start`: verifies Email OTP and begins the 48h waiting window.
 * - `complete`: after 48h, revokes lost passkeys, sets a new 6-digit PIN with 24h outbound cooldown,
 *   and unlocks App Lock.
 */
export async function POST(request: Request) {
  return guarded("passkey:recovery:post", async () => {
    await connection();
    const ipLimit = await limitRequest(`passkey-recovery-ip:${clientIp(request.headers)}`, 15, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;

    const signedIn = await requireSignIn();
    if (signedIn instanceof Response) return signedIn;
    const { user, signedInAt } = signedIn;

    const parsed = postSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    if (parsed.data.action === "send-otp") {
      const limited = await limitRequest(`passkey-recovery-otp:${user.id}`, 5, 10 * 60 * 1000);
      if (limited) return limited;
      if (Date.now() - signedInAt.getTime() > RESET_SIGN_IN_MS) {
        return apiError(403, "FRESH_SIGN_IN_REQUIRED", "Sign in again to start passkey recovery.");
      }
      if (!(await userHasPasskey(db(), user.id))) {
        return apiError(400, "BAD_REQUEST", "No passkey is enrolled on this account.");
      }
      await sendPinResetOtpEmail(db(), { userId: user.id, email: user.email });
      return Response.json({ sent: true });
    }

    if (parsed.data.action === "start") {
      const limited = await limitRequest(`passkey-recovery-start:${user.id}`, 5, 15 * 60 * 1000);
      if (limited) return limited;
      const result = await startPasskeyRecovery(db(), {
        userId: user.id,
        email: user.email,
        signedInAt,
        otp: parsed.data.otp,
      });
      if (result.ok) return Response.json(result.status);
      if (result.reason === "fresh_sign_in_required") {
        return apiError(403, "FRESH_SIGN_IN_REQUIRED", "Sign in again to start passkey recovery.");
      }
      if (result.reason === "no_passkey") {
        return apiError(400, "BAD_REQUEST", "No passkey is enrolled on this account.");
      }
      return apiError(403, "VERIFICATION_FAILED", "Invalid or expired verification code.");
    }

    const limited = await limitRequest(`passkey-recovery-complete:${user.id}`, 5, 15 * 60 * 1000);
    if (limited) return limited;
    const result = await completePasskeyRecovery(db(), {
      userId: user.id,
      signedInAt,
      newPin: parsed.data.newPin,
    });
    if (!result.ok) {
      if (result.reason === "fresh_sign_in_required") {
        return apiError(403, "FRESH_SIGN_IN_REQUIRED", result.message);
      }
      if (result.reason === "weak_pin") {
        return apiError(400, "PIN_TOO_WEAK", result.message);
      }
      return apiError(409, "CONFLICT", result.message);
    }

    const now = new Date();
    const [prefs] = await Promise.all([
      getAppLockPreferences(db(), user.id),
      recordAppLockUnlock(db(), user.id, now),
    ]);
    const expiresAtMs = now.getTime() + prefs.timeoutMinutes * 60_000;
    const cookie = signAppLockCookie(user.id, expiresAtMs, now.getTime());
    const headers = new Headers();
    headers.append("set-cookie", appLockCookieHeader(cookie, expiresAtMs));
    headers.append("set-cookie", appLockHintCookieHeader(expiresAtMs));
    return Response.json({ recovered: true, unlocked: true }, { headers });
  });
}

/**
 * DELETE /api/passkey/recovery
 * 1-click cancel: any signed-in session for this account can cancel a pending recovery immediately.
 */
export async function DELETE() {
  return guarded("passkey:recovery:delete", async () => {
    await connection();
    const signedIn = await requireSignIn();
    if (signedIn instanceof Response) return signedIn;
    await cancelPasskeyRecovery(db(), signedIn.user.id);
    return Response.json({ cancelled: true });
  });
}
