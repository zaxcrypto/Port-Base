import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded } from "@/lib/http";
import { MFA_ACTION_SCOPES } from "@/lib/mfa";
import { createMfaPasskeyChallenge } from "@/lib/mfa-passkey";
import { limitRequest } from "@/lib/rate-limit";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";

const bodySchema = z.object({
  mode: z.enum(["login", "step-up"]).default("login"),
  actionScope: z.enum(MFA_ACTION_SCOPES).optional(),
});

/**
 * POST /api/auth/2fa/verify/passkey/options
 * Generates WebAuthn assertion options for either Login 2FA unlock (allowed while mfa_verified=false)
 * or Step-Up 2FA proof minting.
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/verify/passkey/options", async () => {
    await connection();
    const authSession = await requireAuthSessionAllowUnverifiedMfa();
    if (authSession instanceof Response) return authSession;

    const [limited, raw] = await Promise.all([
      limitRequest(`mfa-pk-opt:${authSession.user.id}`, 20, 15 * 60 * 1000),
      request.json().catch(() => ({})),
    ]);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    if (parsed.data.mode === "step-up" && !parsed.data.actionScope) {
      return apiError(400, "BAD_REQUEST", "actionScope is required for step-up verification.");
    }

    const res = await createMfaPasskeyChallenge(db(), {
      userId: authSession.user.id,
      mode: parsed.data.mode,
      actionScope: parsed.data.actionScope,
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });

    if (!res.ok) {
      return apiError(400, "PASSKEY_NOT_REGISTERED", "No passkey is registered on this account.");
    }

    return Response.json({ options: res.options });
  });
}
