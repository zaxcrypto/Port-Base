import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { limitRequest } from "@/lib/rate-limit";
import { requireVerifiedSession } from "@/lib/session";
import { sendMessageBody, telegramBotToken, telegramSendMessage } from "@/lib/telegram";
import { alertTwoStepEvent } from "@/lib/two-step-alerts";
import {
  createTwoStepOtp,
  disableTwoStep,
  getTwoStepStatus,
  twoStepVerifyErrorResponse,
  verifyTwoStepLoginPassword,
  verifyTwoStepOtp,
} from "@/lib/two-step";

const bodySchema = z.object({
  password: z.string().min(1).max(128),
  otp: z.string().regex(/^[0-9]{6}$/).optional(),
  stepUpToken: z.string().min(1).optional(),
});

/**
 * POST /api/auth/2sv/disable
 * Turns Two-Step Verification off - a Tier 3 security change needing BOTH factors: the current login
 * password plus a fresh Telegram OTP to the bound account. Two phases in one endpoint: without `otp`
 * it verifies the password and sends the code; with `otp` it verifies both and disables, invalidating
 * every other session.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/disable", async () => {
    await connection();
    const authSession = await requireVerifiedSession();
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;

    const limited = await limitRequest(`2sv-disable:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const status = await getTwoStepStatus(db(), user.id);
    if (!status.enabled) return apiError(400, "BAD_REQUEST", "Two-Step Verification is not enabled on this account.");

    // The current password gates both phases - a hijacked session alone can never disable 2SV.
    const passwordCheck = await verifyTwoStepLoginPassword(db(), { userId: user.id, password: parsed.data.password });
    if (!passwordCheck.ok) return twoStepVerifyErrorResponse(passwordCheck);

    if (!parsed.data.otp) {
      if (!status.telegramUserId) {
        return apiError(400, "BAD_REQUEST", "No Telegram account is linked, so 2SV can't be disabled safely. Re-link Telegram first.");
      }
      const { otp, expiresAt } = await createTwoStepOtp(db(), {
        userId: user.id,
        telegramUserId: status.telegramUserId,
        purpose: "disable",
      });
      const sent = await telegramSendMessage(
        telegramBotToken(),
        sendMessageBody(
          status.telegramUserId,
          `Your Fazer code to DISABLE Two-Step Verification: ${otp}\n\nIt expires in 5 minutes. If you did not ask to disable, your account may be compromised - open Fazer Settings and review your sessions.\n\nNever share this code. Fazer will never ask for it in chat.`,
        ),
      );
      if (!sent.sent) {
        log.error("Telegram refused the 2SV disable OTP", { status: sent.status });
        return apiError(503, "INTERNAL", "Couldn't reach Telegram just now. Try again in a moment.");
      }
      return Response.json({ otpSent: true, expiresAt: expiresAt.toISOString() });
    }

    const otpCheck = await verifyTwoStepOtp(db(), { userId: user.id, purpose: "disable", otp: parsed.data.otp });
    if (!otpCheck.ok) return twoStepVerifyErrorResponse(otpCheck);

    await disableTwoStep(db(), { userId: user.id, currentSessionId: authSession.session.id });

    await alertTwoStepEvent(db(), {
      userId: user.id,
      email: user.email,
      telegramUserId: status.telegramUserId,
      botToken: telegramBotToken(),
      event: "disabled",
    });

    return Response.json({ enabled: false });
  });
}
