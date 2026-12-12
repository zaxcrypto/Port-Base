import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireVerifiedSession } from "@/lib/session";
import { telegramBotToken } from "@/lib/telegram";
import { alertTwoStepEvent } from "@/lib/two-step-alerts";
import {
  changeTwoStepPassword,
  getTwoStepStatus,
  hashTwoStepPassword,
  invalidateOtherSessions,
  TWO_STEP_PASSWORD_MAX_LENGTH,
  TWO_STEP_PASSWORD_MIN_LENGTH,
  twoStepPasswordProblem,
  twoStepVerifyErrorResponse,
  verifyTwoStepLoginPassword,
} from "@/lib/two-step";

const bodySchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(TWO_STEP_PASSWORD_MIN_LENGTH).max(TWO_STEP_PASSWORD_MAX_LENGTH).optional(),
  hint: z.string().max(200).optional(),
});

/**
 * POST /api/auth/2sv/password
 * Changes the login password (and optionally the hint). The current password must verify - as with
 * Telegram, changing the cloud password is impossible from a hijacked session alone. Every other
 * session is invalidated so a stolen-password session dies with the change.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/password", async () => {
    await connection();
    const authSession = await requireVerifiedSession();
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;

    const limited = await limitRequest(`2sv-password:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    // A new password is optional: omitting it changes only the hint, but never without the current one.
    if (parsed.data.newPassword) {
      const problem = twoStepPasswordProblem(parsed.data.newPassword);
      if (problem) return apiError(400, "BAD_REQUEST", problem);
    }
    if (!parsed.data.newPassword && parsed.data.hint === undefined) {
      return apiError(400, "BAD_REQUEST", "Nothing to change - send a new password, a hint, or both.");
    }

    const status = await getTwoStepStatus(db(), user.id);
    if (!status.enabled) return apiError(400, "BAD_REQUEST", "Two-Step Verification is not enabled on this account.");

    const check = await verifyTwoStepLoginPassword(db(), { userId: user.id, password: parsed.data.currentPassword });
    if (!check.ok) return twoStepVerifyErrorResponse(check);

    await changeTwoStepPassword(db(), {
      userId: user.id,
      ...(parsed.data.newPassword ? { passwordHash: await hashTwoStepPassword(parsed.data.newPassword) } : {}),
      ...(parsed.data.hint !== undefined ? { passwordHint: parsed.data.hint } : {}),
    });
    await invalidateOtherSessions(db(), user.id, authSession.session.id);

    await alertTwoStepEvent(db(), {
      userId: user.id,
      email: user.email,
      telegramUserId: status.telegramUserId,
      botToken: telegramBotToken(),
      event: "password_changed",
    });

    return Response.json({ changed: true });
  });
}
