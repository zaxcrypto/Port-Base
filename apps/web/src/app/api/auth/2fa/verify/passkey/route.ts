import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded } from "@/lib/http";
import {
  MFA_ACTION_SCOPES,
  markSessionMfaVerified,
  mintMfaStepUpToken,
} from "@/lib/mfa";
import { verifyMfaPasskeyAssertion } from "@/lib/mfa-passkey";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { refreshSessionFreshness, requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";

const bodySchema = z.object({
  mode: z.enum(["login", "step-up"]).default("login"),
  actionScope: z.enum(MFA_ACTION_SCOPES).optional(),
  assertion: z.union([z.string().min(1), z.record(z.string(), z.unknown())]),
});

/**
 * POST /api/auth/2fa/verify/passkey
 * Verifies a WebAuthn passkey assertion for login unlock or step-up token minting.
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/verify/passkey", async () => {
    await connection();
    const ip = clientIp(request.headers);
    const [ipLimit, authSession, rawBody] = await Promise.all([
      limitRequest(`mfa-verify-ip:${ip}`, 30, 15 * 60 * 1000),
      requireAuthSessionAllowUnverifiedMfa(),
      request.json().catch(() => null),
    ]);
    if (ipLimit) return ipLimit;
    if (authSession instanceof Response) return authSession;

    const limited = await limitRequest(`mfa-verify:${authSession.user.id}`, 15, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(rawBody);
    if (!parsed.success) return badRequest(parsed.error);

    if (parsed.data.mode === "step-up" && !parsed.data.actionScope) {
      return apiError(400, "BAD_REQUEST", "actionScope is required for step-up verification.");
    }

    const result = await verifyMfaPasskeyAssertion(db(), {
      userId: authSession.user.id,
      mode: parsed.data.mode,
      actionScope: parsed.data.actionScope,
      assertion: parsed.data.assertion,
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });

    if (!result.ok) {
      return apiError(401, "PASSKEY_INVALID", "Passkey verification failed. Please try again.");
    }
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
        method: "passkey",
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
