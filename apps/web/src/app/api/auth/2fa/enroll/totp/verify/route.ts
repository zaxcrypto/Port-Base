import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { verifyPendingTotpSetup } from "@/lib/mfa";
import { limitRequest } from "@/lib/rate-limit";
import { refreshSessionFreshness, requireSession } from "@/lib/session";

const bodySchema = z.object({
  code: z.string().trim().min(6).max(12),
});

/**
 * POST /api/auth/2fa/enroll/totp/verify
 * Verifies the 6-digit Google Authenticator code for Step 1 of 2FA enrollment.
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/enroll/totp/verify", async () => {
    await connection();
    const authSession = await requireSession();
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;

    const limited = await limitRequest(`mfa-enroll-verify:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const result = await verifyPendingTotpSetup(db(), user.id, parsed.data.code);
    if (!result.ok) {
      if (result.reason === "not_started") {
        return apiError(400, "BAD_REQUEST", "Start authenticator setup first.");
      }
      if (result.reason === "replayed") {
        return apiError(401, "MFA_INVALID_CODE", "This code was already used. Wait for the next code.");
      }
      return apiError(401, "MFA_INVALID_CODE", "Invalid 6-digit code. Check your authenticator app and try again.");
    }

    await refreshSessionFreshness(db(), authSession.session.id);
    return Response.json({ verified: true });
  });
}
