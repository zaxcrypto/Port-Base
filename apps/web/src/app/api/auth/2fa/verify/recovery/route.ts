import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { badRequest, guarded } from "@/lib/http";
import {
  markSessionMfaVerified,
  mfaVerifyErrorResponse,
  verifyAndConsumeRecoveryCode,
} from "@/lib/mfa";
import { notifySafe } from "@/lib/notifications";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";

const bodySchema = z.object({
  code: z.string().trim().min(6).max(24),
});

/**
 * POST /api/auth/2fa/verify/recovery
 * Consumes a one-time recovery code to unlock a 2FA-gated login session.
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/verify/recovery", async () => {
    await connection();
    const authSession = await requireAuthSessionAllowUnverifiedMfa();
    if (authSession instanceof Response) return authSession;

    const ip = clientIp(request.headers);
    const ipLimit = await limitRequest(`mfa-verify-ip:${ip}`, 15, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;
    const userLimit = await limitRequest(`mfa-verify-recovery:${authSession.user.id}`, 10, 15 * 60 * 1000);
    if (userLimit) return userLimit;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const result = await verifyAndConsumeRecoveryCode(db(), {
      userId: authSession.user.id,
      code: parsed.data.code,
    });
    if (!result.ok) return mfaVerifyErrorResponse(result);

    await markSessionMfaVerified(db(), authSession.session.id);
    await notifySafe(db(), {
      userId: authSession.user.id,
      type: "security",
      title: "2FA Recovery Code Used",
      body: `A one-time recovery code was used to sign in. ${result.remaining} codes remaining.`,
      dedupeKey: `security:2fa-recovery:${authSession.user.id}:${Date.now()}`,
    });

    return Response.json({
      verified: true,
      mode: "login",
      recoveryCodesRemaining: result.remaining,
    });
  });
}
