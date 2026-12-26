import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import {
  disableTwoFactor,
  isTwoFactorEnabled,
  mfaVerifyErrorResponse,
  requireTwoFactorStepUp,
  verifyAndConsumeRecoveryCode,
  verifyUserTotp,
} from "@/lib/mfa";
import { notifySafe } from "@/lib/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { refreshSessionFreshness, requireVerifiedSession } from "@/lib/session";

const bodySchema = z
  .object({
    totpCode: z.string().trim().min(6).max(12).optional(),
    recoveryCode: z.string().trim().min(6).max(32).optional(),
    stepUpToken: z.string().min(1).optional(),
  })
  .refine((v) => Boolean(v.totpCode || v.recoveryCode), {
    message: "Provide an authenticator code or a recovery code.",
  });

/**
 * POST /api/auth/2fa/disable
 * Disables 2FA after fresh step-up verification AND fresh TOTP code verification, and
 * invalidates all other active sessions.
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/disable", async () => {
    await connection();
    const authSession = await requireVerifiedSession();
    if (authSession instanceof Response) return authSession;
    const userId = authSession.user.id;

    const limited = await limitRequest(`mfa-disable:${userId}`, 5, 15 * 60 * 1000);
    if (limited) return limited;

    if (!(await isTwoFactorEnabled(db(), userId))) {
      return apiError(400, "BAD_REQUEST", "Two-factor authentication is not enabled.");
    }

    // Disabling 2FA is a security-posture downgrade: a locked session must never reach it,
    // exactly like the settings and passkey surfaces the lock already guards.
    const lockBlock = await requireAppLockReadAccess(db(), request, userId);
    if (lockBlock) return lockBlock;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const stepUpBlocked = await requireTwoFactorStepUp(request, {
      userId,
      actionScope: "2fa_manage",
      bodyStepUpToken: parsed.data.stepUpToken,
    });
    if (stepUpBlocked) return stepUpBlocked;

    const factorCheck = parsed.data.totpCode
      ? await verifyUserTotp(db(), { userId, code: parsed.data.totpCode })
      : await verifyAndConsumeRecoveryCode(db(), { userId, code: parsed.data.recoveryCode! });
    if (!factorCheck.ok) return mfaVerifyErrorResponse(factorCheck);

    await refreshSessionFreshness(db(), authSession.session.id);
    await disableTwoFactor(db(), {
      userId,
      currentSessionId: authSession.session.id,
    });

    await notifySafe(db(), {
      userId,
      type: "security",
      title: "Two-Factor Authentication Disabled",
      body: "2FA was disabled and all other active sessions were signed out.",
      dedupeKey: `security:2fa-disabled:${userId}:${Date.now()}`,
    });

    return Response.json({ enabled: false });
  });
}
