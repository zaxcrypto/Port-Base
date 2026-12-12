import { connection } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { userMfaSettings } from "@/db/schema";
import { apiError, badRequest, guarded } from "@/lib/http";
import {
  hashMfaPassword,
  requireTwoFactorStepUp,
  validateMfaPassword,
} from "@/lib/mfa";
import { notifySafe } from "@/lib/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const bodySchema = z.object({
  password: z.string().min(8).max(128),
  stepUpToken: z.string().min(1).optional(),
});

/**
 * POST /api/auth/2fa/security-password
 * Sets or updates the user's 2FA Security Password (guarded by requireTwoFactorStepUp when 2FA is active).
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/security-password", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`mfa-pw-set:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const stepUpBlocked = await requireTwoFactorStepUp(request, {
      userId: user.id,
      actionScope: "2fa_manage",
      bodyStepUpToken: parsed.data.stepUpToken,
    });
    if (stepUpBlocked) return stepUpBlocked;

    const problem = validateMfaPassword(parsed.data.password);
    if (problem) return apiError(400, "PASSWORD_TOO_WEAK", problem);

    const now = new Date();
    const hash = await hashMfaPassword(parsed.data.password);
    await db()
      .update(userMfaSettings)
      .set({ securityPasswordHash: hash, securityPasswordSetAt: now, updatedAt: now })
      .where(eq(userMfaSettings.userId, user.id));

    await notifySafe(db(), {
      userId: user.id,
      type: "security",
      title: "2FA Security Password Updated",
      body: "Your 2FA security password was updated.",
      dedupeKey: `security:2fa-pw:${user.id}:${now.getTime()}`,
    });

    return Response.json({ updated: true });
  });
}
