import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireVerifiedSession } from "@/lib/session";
import { telegramBotToken } from "@/lib/telegram";
import { alertTwoStepEvent } from "@/lib/two-step-alerts";
import {
  getTwoStepStatus,
  regenerateTwoStepBackupCode,
  twoStepVerifyErrorResponse,
  verifyTwoStepLoginPassword,
} from "@/lib/two-step";

const bodySchema = z.object({
  password: z.string().min(1).max(128),
});

/**
 * POST /api/auth/2sv/backup-code
 * Rotates the one-time backup recovery code behind the current login password; the plaintext is
 * answered exactly once and only its hash is stored. Any previously saved code dies immediately.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/backup-code", async () => {
    await connection();
    const authSession = await requireVerifiedSession();
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;

    const limited = await limitRequest(`2sv-backup-code:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const status = await getTwoStepStatus(db(), user.id);
    if (!status.enabled) return apiError(400, "BAD_REQUEST", "Two-Step Verification is not enabled on this account.");

    const check = await verifyTwoStepLoginPassword(db(), { userId: user.id, password: parsed.data.password });
    if (!check.ok) return twoStepVerifyErrorResponse(check);

    const recoveryCode = await regenerateTwoStepBackupCode(db(), { userId: user.id });

    await alertTwoStepEvent(db(), {
      userId: user.id,
      email: user.email,
      telegramUserId: status.telegramUserId,
      botToken: telegramBotToken(),
      event: "backup_code_regenerated",
    });

    return Response.json({ recoveryCode });
  });
}
