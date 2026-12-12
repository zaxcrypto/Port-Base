import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { sendMessageBody, telegramBotToken, telegramSendMessage } from "@/lib/telegram";
import { createTwoStepOtp, getTwoStepStatus } from "@/lib/two-step";

/**
 * POST /api/auth/2sv/forgot
 * The "Forgot password?" escape at the login gate: sends a fresh 5-minute 6-digit recovery OTP to the
 * bound Telegram account through the bot. Reachable while 2SV-pending - the Telegram account IS the
 * authentication factor here, exactly as Telegram's own cloud password recovery works. There is
 * deliberately NO email path: a compromised mailbox must never reset this password.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/forgot", async () => {
    await connection();
    const ipLimit = await limitRequest(`2sv-forgot-ip:${clientIp(request.headers)}`, 15, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;
    const authSession = await requireAuthSessionAllowUnverifiedMfa();
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;

    const limited = await limitRequest(`2sv-forgot:${user.id}`, 5, 15 * 60 * 1000);
    if (limited) return limited;

    const status = await getTwoStepStatus(db(), user.id);
    if (!status.enabled) return apiError(400, "BAD_REQUEST", "Two-Step Verification is not enabled on this account.");
    if (!status.telegramUserId) {
      return apiError(400, "BAD_REQUEST", "No Telegram account is linked. Use your backup recovery code instead.");
    }

    const { otp, expiresAt } = await createTwoStepOtp(db(), {
      userId: user.id,
      telegramUserId: status.telegramUserId,
      purpose: "recovery",
    });

    const sent = await telegramSendMessage(
      telegramBotToken(),
      sendMessageBody(
        status.telegramUserId,
        `Your Fazer password recovery code: ${otp}\n\nIt expires in 5 minutes. Enter it on the Fazer sign-in screen to reset your Two-Step Verification password.\n\nNever share this code. Fazer will never ask for it in chat.`,
      ),
    );
    if (!sent.sent) {
      log.error("Telegram refused the 2SV recovery OTP", { status: sent.status });
      return apiError(503, "INTERNAL", "Couldn't reach Telegram just now. Try again in a moment, or use your backup recovery code.");
    }

    return Response.json({ sent: true, expiresAt: expiresAt.toISOString(), telegramUsername: status.telegramUsername });
  });
}
