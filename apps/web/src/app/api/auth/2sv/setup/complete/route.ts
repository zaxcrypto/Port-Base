import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireVerifiedSession } from "@/lib/session";
import { telegramBotToken } from "@/lib/telegram";
import { alertTwoStepEvent } from "@/lib/two-step-alerts";
import { completeTwoStepSetup, markSessionTwoStepVerified, twoStepVerifyErrorResponse } from "@/lib/two-step";

const bodySchema = z.object({
  otp: z.string().regex(/^[0-9]{6}$/),
});

/**
 * POST /api/auth/2sv/setup/complete
 * Finishes setup (or re-link): verifies the 6-digit Telegram OTP and, atomically with it, enables
 * 2SV with the pending password - or rebinds the Telegram account for a re-link. Answers the one-time
 * backup recovery code exactly once (only its hash is stored). Completing setup verifies the current
 * session too: whoever just set the password clearly knows it.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/setup/complete", async () => {
    await connection();
    const authSession = await requireVerifiedSession();
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;

    const limited = await limitRequest(`2sv-setup-complete:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const result = await completeTwoStepSetup(db(), { userId: user.id, otp: parsed.data.otp });
    if (!result.ok) return twoStepVerifyErrorResponse(result);

    // Whoever completes setup just proved the password they chose - the session is 2SV-verified.
    await markSessionTwoStepVerified(db(), authSession.session.id);

    await alertTwoStepEvent(db(), {
      userId: user.id,
      email: user.email,
      telegramUserId: result.telegramUserId,
      botToken: telegramBotToken(),
      event: result.purpose === "setup" ? "enabled" : "telegram_relinked",
    });

    return Response.json({
      enabled: true,
      purpose: result.purpose,
      recoveryCode: result.recoveryCode,
    });
  });
}
