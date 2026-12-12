import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { isTwoFactorEnabled, requireTwoFactorStepUp, setRequireInternal2fa } from "@/lib/mfa";
import { notifySafe } from "@/lib/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const bodySchema = z.object({
  requireInternal2fa: z.boolean(),
  stepUpToken: z.string().min(1).optional(),
});

/**
 * POST /api/auth/2fa/internal-policy
 * Updates whether internal Fazer activities (Fazer @username sends, own-wallet Gateway, own-wallet
 * CCTP bridges) also require 2FA step-up. Always guarded by `requireTwoFactorStepUp("2fa_manage")`.
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/internal-policy", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`mfa-internal-policy:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    if (!(await isTwoFactorEnabled(db(), user.id))) {
      return apiError(400, "BAD_REQUEST", "Enable two-factor authentication first.");
    }

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const stepUpBlocked = await requireTwoFactorStepUp(request, {
      userId: user.id,
      actionScope: "2fa_manage",
      bodyStepUpToken: parsed.data.stepUpToken,
    });
    if (stepUpBlocked) return stepUpBlocked;

    await setRequireInternal2fa(db(), user.id, parsed.data.requireInternal2fa);

    await notifySafe(db(), {
      userId: user.id,
      type: "security",
      title: parsed.data.requireInternal2fa
        ? "Internal 2FA Verification Enabled"
        : "Internal 2FA Verification Disabled",
      body: parsed.data.requireInternal2fa
        ? "2FA is now required for internal Fazer transfers, Gateway, and own-wallet bridges."
        : "2FA remains mandatory for all external transfers and security changes.",
      dedupeKey: `security:2fa-internal:${user.id}:${Date.now()}`,
    });

    return Response.json({ requireInternal2fa: parsed.data.requireInternal2fa });
  });
}
