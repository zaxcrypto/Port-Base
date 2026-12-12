import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import {
  checkTwoStepRecoveryProof,
  getTwoStepStatus,
  twoStepVerifyErrorResponse,
} from "@/lib/two-step";

const bodySchema = z
  .object({
    otp: z.string().regex(/^[0-9]{6}$/).optional(),
    recoveryCode: z.string().min(6).max(64).optional(),
  })
  .refine((v) => typeof v.otp === "string" || typeof v.recoveryCode === "string", {
    message: "A Telegram code or the backup recovery code is required.",
  });

/**
 * POST /api/auth/2sv/reset/check
 * Confirms a recovery proof (Telegram OTP or backup recovery code) is correct WITHOUT consuming it,
 * so the forgot-password flow can verify the code before showing the new-password step. Failures cost
 * the same attempts/lockout as the reset itself, and the reset re-verifies and consumes - this route
 * grants nothing beyond a yes/no answer.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/reset/check", async () => {
    await connection();
    const authSession = await requireAuthSessionAllowUnverifiedMfa();
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;

    const ip = clientIp(request.headers);
    const ipLimit = await limitRequest(`2sv-reset-ip:${ip}`, 10, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;
    const limited = await limitRequest(`2sv-reset:${user.id}`, 8, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const status = await getTwoStepStatus(db(), user.id);
    if (!status.enabled) return apiError(400, "BAD_REQUEST", "Two-Step Verification is not enabled on this account.");

    const result = await checkTwoStepRecoveryProof(db(), {
      userId: user.id,
      otp: parsed.data.otp,
      recoveryCode: parsed.data.recoveryCode,
    });
    if (!result.ok) return twoStepVerifyErrorResponse(result);

    return Response.json({ ok: true });
  });
}
