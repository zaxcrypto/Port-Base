import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import {
  isStepUpMethodAllowedForScope,
  MFA_ACTION_SCOPES,
  markSessionMfaVerified,
  mfaVerifyErrorResponse,
  mintMfaStepUpToken,
  verifyUserTotp,
} from "@/lib/mfa";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { refreshSessionFreshness, requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";

const bodySchema = z.object({
  mode: z.enum(["login", "step-up"]).default("login"),
  actionScope: z.enum(MFA_ACTION_SCOPES).optional(),
  code: z.string().trim().min(6).max(12),
});

/**
 * POST /api/auth/2fa/verify/totp
 * Verifies a 6-digit Google Authenticator TOTP code (with replay protection & rate limits).
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/verify/totp", async () => {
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

    if (parsed.data.mode === "step-up") {
      if (!parsed.data.actionScope) {
        return apiError(400, "BAD_REQUEST", "actionScope is required for step-up verification.");
      }
      if (!isStepUpMethodAllowedForScope(parsed.data.actionScope, "totp")) {
        return apiError(
          403,
          "FORBIDDEN",
          "Google Authenticator cannot approve this action on its own. Use your Passkey, 6-digit Payment PIN, or password.",
        );
      }
    }

    const result = await verifyUserTotp(db(), {
      userId: authSession.user.id,
      code: parsed.data.code,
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
      method: "totp",
    });

    return Response.json({
      verified: true,
      mode: "step-up",
      stepUpToken: stepUp.token,
      expiresAt: stepUp.expiresAt.toISOString(),
    });
  });
}
