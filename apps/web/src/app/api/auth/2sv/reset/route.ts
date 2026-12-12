import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { PIN_RESET_COOLDOWN_MS } from "@/lib/approval-password";
import { approvalPasswords } from "@/db/schema";
import { eq } from "drizzle-orm";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { telegramBotToken } from "@/lib/telegram";
import { alertTwoStepEvent } from "@/lib/two-step-alerts";
import {
  getTwoStepStatus,
  hashTwoStepPassword,
  invalidateOtherSessions,
  markSessionTwoStepVerified,
  resetTwoStepWithBackupCode,
  resetTwoStepWithOtp,
  TWO_STEP_PASSWORD_MAX_LENGTH,
  TWO_STEP_PASSWORD_MIN_LENGTH,
  twoStepPasswordProblem,
  twoStepVerifyErrorResponse,
} from "@/lib/two-step";

const bodySchema = z
  .object({
    password: z.string().min(TWO_STEP_PASSWORD_MIN_LENGTH).max(TWO_STEP_PASSWORD_MAX_LENGTH),
    hint: z.string().max(200).optional(),
    otp: z.string().regex(/^[0-9]{6}$/).optional(),
    recoveryCode: z.string().min(6).max(64).optional(),
  })
  .refine((v) => typeof v.otp === "string" || typeof v.recoveryCode === "string", {
    message: "A Telegram code or the backup recovery code is required.",
  });

/**
 * POST /api/auth/2sv/reset
 * The forgotten-password reset: a fresh Telegram recovery OTP (primary) or the one-time backup
 * recovery code (fallback when Telegram is lost) - NEVER email. Sets the new password, rotates the
 * backup code (answered exactly once), clears the lockout, freezes outbound transfers for 24 hours
 * (as a Payment PIN reset does), invalidates every other session, and alerts email + Telegram + inbox.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/reset", async () => {
    await connection();
    const authSession = await requireAuthSessionAllowUnverifiedMfa();
    if (authSession instanceof Response) return authSession;
    const user = authSession.user;

    const ip = clientIp(request.headers);
    const ipLimit = await limitRequest(`2sv-reset-ip:${ip}`, 10, 15 * 60 * 1000);
    if (ipLimit) return ipLimit;
    const limited = await limitRequest(`2sv-reset:${user.id}`, 8, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const problem = twoStepPasswordProblem(parsed.data.password);
    if (problem) return apiError(400, "BAD_REQUEST", problem);

    const status = await getTwoStepStatus(db(), user.id);
    if (!status.enabled) return apiError(400, "BAD_REQUEST", "Two-Step Verification is not enabled on this account.");

    const passwordHash = await hashTwoStepPassword(parsed.data.password);
    const hint = parsed.data.hint;

    const result = parsed.data.otp
      ? await resetTwoStepWithOtp(db(), { userId: user.id, otp: parsed.data.otp, passwordHash, passwordHint: hint })
      : await resetTwoStepWithBackupCode(db(), { userId: user.id, code: parsed.data.recoveryCode!, passwordHash, passwordHint: hint });

    if (!result.ok) return twoStepVerifyErrorResponse(result);

    // Whoever resets and proves recovery control passes the gate on this session; everyone else is out.
    await markSessionTwoStepVerified(db(), authSession.session.id);
    await invalidateOtherSessions(db(), user.id, authSession.session.id);

    // Same blast radius as a Payment PIN reset: outbound transfers freeze for 24 hours.
    const cooldownUntil = new Date(Date.now() + PIN_RESET_COOLDOWN_MS);
    // Upsert: people without a Payment PIN have no row yet, and an update-only write would freeze
    // nothing for them. A NULL hash means "no password set" everywhere the row is read (0058).
    await db()
      .insert(approvalPasswords)
      .values({ userId: user.id, hash: null, outboundCooldownUntil: cooldownUntil })
      .onConflictDoUpdate({ target: approvalPasswords.userId, set: { outboundCooldownUntil: cooldownUntil } });

    await alertTwoStepEvent(db(), {
      userId: user.id,
      email: user.email,
      telegramUserId: status.telegramUserId,
      botToken: telegramBotToken(),
      event: "password_reset",
      cooldown: true,
    });

    return Response.json({ reset: true, recoveryCode: result.recoveryCode, cooldownUntil: cooldownUntil.toISOString() });
  });
}
