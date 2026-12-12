import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { isTwoFactorEnabled, requireTwoFactorStepUp, storeRecoveryCodes } from "@/lib/mfa";
import { notifySafe } from "@/lib/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const bodySchema = z.object({
  stepUpToken: z.string().min(1).optional(),
});

/**
 * POST /api/auth/2fa/recovery-codes/regenerate
 * Replaces all existing recovery codes with 8 fresh single-use codes (requires step-up 2FA).
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/recovery-codes/regenerate", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`mfa-rc-regen:${user.id}`, 5, 15 * 60 * 1000);
    if (limited) return limited;

    if (!(await isTwoFactorEnabled(db(), user.id))) {
      return apiError(400, "BAD_REQUEST", "Two-factor authentication is not enabled.");
    }

    const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
    const stepUpBlocked = await requireTwoFactorStepUp(request, {
      userId: user.id,
      actionScope: "2fa_manage",
      bodyStepUpToken: parsed.success ? parsed.data.stepUpToken : undefined,
    });
    if (stepUpBlocked) return stepUpBlocked;

    const recoveryCodes = await storeRecoveryCodes(db(), user.id);
    await notifySafe(db(), {
      userId: user.id,
      type: "security",
      title: "2FA Recovery Codes Regenerated",
      body: "Your previous recovery codes were invalidated and 8 new codes were generated.",
      dedupeKey: `security:2fa-rc-regen:${user.id}:${Date.now()}`,
    });

    return Response.json({ recoveryCodes });
  });
}
