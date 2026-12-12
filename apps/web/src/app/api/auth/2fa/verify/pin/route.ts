import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import {
  MFA_ACTION_SCOPES,
  markSessionMfaVerified,
  mfaVerifyErrorResponse,
  mintMfaStepUpToken,
  verifyUserMfaPin,
} from "@/lib/mfa";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { refreshSessionFreshness, requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";

const bodySchema = z.object({
  mode: z.enum(["login", "step-up"]).default("login"),
  actionScope: z.enum(MFA_ACTION_SCOPES).optional(),
  pin: z.string().regex(/^\d{6}$/, "PIN must be exactly 6 digits."),
});

/**
 * POST /api/auth/2fa/verify/pin
 * Verifies the user's 6-digit Payment PIN for 2FA login unlock or step-up token minting.
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/verify/pin", async () => {
    await connection();
    const ip = clientIp(request.headers);
    const [authSession, ipLimit, rawBody] = await Promise.all([
      requireAuthSessionAllowUnverifiedMfa(),
      limitRequest(`mfa-verify-ip:${ip}`, 20, 15 * 60 * 1000),
      request.json().catch(() => null),
    ]);
    if (ipLimit) return ipLimit;
    if (authSession instanceof Response) return authSession;

    const userLimit = await limitRequest(`mfa-verify:${authSession.user.id}`, 15, 15 * 60 * 1000);
    if (userLimit) return userLimit;

    const parsed = bodySchema.safeParse(rawBody);
    if (!parsed.success) return badRequest(parsed.error);

    if (parsed.data.mode === "step-up" && !parsed.data.actionScope) {
      return apiError(400, "BAD_REQUEST", "actionScope is required for step-up verification.");
    }

    const result = await verifyUserMfaPin(db(), {
      userId: authSession.user.id,
      pin: parsed.data.pin,
      mode: parsed.data.mode,
    });
    if (!result.ok) return mfaVerifyErrorResponse(result);
    if (parsed.data.mode === "login") {
      await Promise.all([
        refreshSessionFreshness(db(), authSession.session.id),
        markSessionMfaVerified(db(), authSession.session.id),
      ]);
      return Response.json({ verified: true, mode: "login" });
    }

    const [, stepUp] = await Promise.all([
      refreshSessionFreshness(db(), authSession.session.id),
      mintMfaStepUpToken(db(), {
        userId: authSession.user.id,
        actionScope: parsed.data.actionScope!,
        method: "pin",
      }),
    ]);

    return Response.json({
      verified: true,
      mode: "step-up",
      stepUpToken: stepUp.token,
      expiresAt: stepUp.expiresAt.toISOString(),
    });
  });
}
