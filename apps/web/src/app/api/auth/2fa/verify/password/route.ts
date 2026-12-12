import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import {
  MFA_ACTION_SCOPES,
  markSessionMfaVerified,
  mfaVerifyErrorResponse,
  mintMfaStepUpToken,
  verifyUserMfaPassword,
} from "@/lib/mfa";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { refreshSessionFreshness, requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";

const bodySchema = z.object({
  mode: z.enum(["login", "step-up"]).default("login"),
  actionScope: z.enum(MFA_ACTION_SCOPES).optional(),
  password: z.string().min(1).max(128),
});

/**
 * POST /api/auth/2fa/verify/password
 * Verifies the user's 2FA Security Password for login unlock or step-up token minting.
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/verify/password", async () => {
    await connection();
    const authSession = await requireAuthSessionAllowUnverifiedMfa();
    if (authSession instanceof Response) return authSession;

    const ip = clientIp(request.headers);
    const ipLimit = await limitRequest(`mfa-verify-ip:${ip}`, 20, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;
    const userLimit = await limitRequest(`mfa-verify:${authSession.user.id}`, 15, 15 * 60 * 1000);
    if (userLimit) return userLimit;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    if (parsed.data.mode === "step-up" && !parsed.data.actionScope) {
      return apiError(400, "BAD_REQUEST", "actionScope is required for step-up verification.");
    }

    const result = await verifyUserMfaPassword(db(), {
      userId: authSession.user.id,
      password: parsed.data.password,
    });
    if (!result.ok) return mfaVerifyErrorResponse(result);
    await refreshSessionFreshness(db(), authSession.session.id);

    if (parsed.data.mode === "login") {
      await markSessionMfaVerified(db(), authSession.session.id);
      return Response.json({ verified: true, mode: "login" });
    }

    const stepUp = await mintMfaStepUpToken(db(), {
      userId: authSession.user.id,
      actionScope: parsed.data.actionScope!,
      method: "password",
    });

    return Response.json({
      verified: true,
      mode: "step-up",
      stepUpToken: stepUp.token,
      expiresAt: stepUp.expiresAt.toISOString(),
    });
  });
}
