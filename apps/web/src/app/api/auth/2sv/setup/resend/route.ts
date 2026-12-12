import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { sendMessageBody, telegramBotToken, telegramSendMessage } from "@/lib/telegram";
import { createTwoStepOtp, getLiveSetupToken } from "@/lib/two-step";

/**
 * POST /api/auth/2sv/setup/resend
 * Sends a fresh 6-digit Telegram OTP for the user's in-flight setup/re-link token (the deep link was
 * already opened, so the bot captured which Telegram account to message). Expires the earlier code.
 */
export async function POST() {
  return guarded("auth/2sv/setup/resend", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`2sv-setup-resend:${user.id}`, 5, 10 * 60 * 1000);
    if (limited) return limited;

    const token = await getLiveSetupToken(db(), user.id);
    if (!token || !token.consumedAt || !token.telegramUserId) {
      return apiError(400, "BAD_REQUEST", "Open the Telegram link first - the bot hasn't met your account yet.");
    }

    const { otp, expiresAt } = await createTwoStepOtp(db(), {
      userId: user.id,
      telegramUserId: token.telegramUserId,
      purpose: token.purpose,
      setupTokenId: token.id,
    });

    const sent = await telegramSendMessage(
      telegramBotToken(),
      sendMessageBody(
        token.telegramUserId,
        `Your Fazer verification code: ${otp}\n\nIt expires in 5 minutes. Enter it on Fazer to finish ${token.purpose === "relink" ? "re-linking your Telegram" : "setting up Two-Step Verification"}.\n\nNever share this code. Fazer will never ask for it in chat.`,
      ),
    );
    if (!sent.sent) {
      log.error("Telegram refused the 2SV resend OTP", { status: sent.status });
      return apiError(503, "INTERNAL", "Couldn't reach Telegram just now. Try again in a moment.");
    }

    return Response.json({ sent: true, expiresAt: expiresAt.toISOString() });
  });
}
