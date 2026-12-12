import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { completeTwoFactorEnrollment } from "@/lib/mfa";
import { notifySafe } from "@/lib/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { requireVerifiedSession } from "@/lib/session";

const bodySchema = z.object({
  securityPassword: z.string().min(8).max(128).optional(),
  preferredMethod: z.enum(["passkey", "totp", "password"]).optional(),
});

/**
 * POST /api/auth/2fa/enroll/complete
 * Atomically enables 2FA once Step 1 (TOTP verified) + Step 2 (Passkey or Security Password) are
 * satisfied, and returns 8 one-time recovery codes (shown once).
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/enroll/complete", async () => {
    await connection();
    const authSession = await requireVerifiedSession();
    if (authSession instanceof Response) return authSession;

    const limited = await limitRequest(`mfa-enroll-complete:${authSession.user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return badRequest(parsed.error);

    const result = await completeTwoFactorEnrollment(db(), {
      userId: authSession.user.id,
      sessionId: authSession.session.id,
      securityPassword: parsed.data.securityPassword,
      preferredMethod: parsed.data.preferredMethod,
    });

    if (!result.ok) {
      return apiError(400, "BAD_REQUEST", result.message);
    }

    await notifySafe(db(), {
      userId: authSession.user.id,
      type: "security",
      title: "Two-Factor Authentication Enabled",
      body: "2FA is now active for sign-in and all outbound fund transfers.",
      dedupeKey: `security:2fa-enabled:${authSession.user.id}:${Date.now()}`,
    });

    return Response.json({
      enabled: true,
      recoveryCodes: result.recoveryCodes,
    });
  });
}
