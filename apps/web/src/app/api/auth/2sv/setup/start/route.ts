import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { approvalErrorResponse } from "@/lib/approval-errors";
import { isPinResetEnrollmentRestricted } from "@/lib/approval-password";
import { verifyApproval } from "@/lib/approvals";
import { authEnv } from "@/lib/auth";
import { stepUpRp } from "@/lib/step-up";
import { requireTwoFactorStepUp } from "@/lib/mfa";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { telegramBotUsername } from "@/lib/telegram";
import {
  cleanTwoStepHint,
  createTwoStepSetupToken,
  hashTwoStepPassword,
  isTwoStepEnabled,
  TWO_STEP_PASSWORD_MAX_LENGTH,
  TWO_STEP_PASSWORD_MIN_LENGTH,
  twoStepPasswordProblem,
} from "@/lib/two-step";

const bodySchema = z.object({
  password: z.string().min(TWO_STEP_PASSWORD_MIN_LENGTH).max(TWO_STEP_PASSWORD_MAX_LENGTH),
  hint: z.string().max(200).optional(),
  stepUpToken: z.string().min(1).optional(),
  approval: z
    .object({
      passkeyAssertion: z.string().min(1).optional(),
      password: z.string().min(1).max(128).optional(),
    })
    .optional(),
});

/**
 * POST /api/auth/2sv/setup/start
 * Starts Two-Step Verification setup: validates the new login password, mints a single-use 10-minute
 * deep-link token, and answers the `https://t.me/<bot>?start=2sv_<token>` link the setup sheet renders
 * as a button (and as a QR code on desktop). The password rides on the token as a hash - 2SV is only
 * enabled once the Telegram OTP completes, so an interrupted setup never half-protects the account.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/setup/start", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`2sv-setup-start:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const problem = twoStepPasswordProblem(parsed.data.password);
    if (problem) return apiError(400, "BAD_REQUEST", problem);

    if (await isTwoStepEnabled(db(), user.id)) {
      return apiError(400, "BAD_REQUEST", "Two-Step Verification is already enabled. Manage it instead.");
    }

    if (await isPinResetEnrollmentRestricted(db(), user.id)) {
      return apiError(
        403,
        "FORBIDDEN",
        "Two-Step Verification setup is paused for 24 hours after an email-code PIN reset. This protects your account if someone else requested the reset.",
      );
    }

    // Enrollment is irreversible-by-design for the victim (no email recovery), so first-factor
    // compromise alone must never suffice: require an independent possession proof - the payment
    // PIN/password or a passkey - even when optional 2FA is off and the step-up below passes vacuously.
    const approved = await verifyApproval(db(), {
      userId: user.id,
      action: { type: "two_step_setup" },
      approval: {
        passkeyAssertion: parsed.data.approval?.passkeyAssertion,
        password: parsed.data.approval?.password,
      },
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });
    if (!approved.ok) return approvalErrorResponse(approved, "change");

    const stepUpBlocked = await requireTwoFactorStepUp(request, {
      userId: user.id,
      actionScope: "security",
      bodyStepUpToken: parsed.data.stepUpToken,
    });
    if (stepUpBlocked) return stepUpBlocked;

    const botUsername = telegramBotUsername();
    if (!botUsername) return apiError(503, "NOT_IMPLEMENTED", "Telegram recovery isn't configured on this deployment.");

    const passwordHash = await hashTwoStepPassword(parsed.data.password);
    const { token, expiresAt } = await createTwoStepSetupToken(db(), {
      userId: user.id,
      purpose: "setup",
      passwordHash,
      passwordHint: cleanTwoStepHint(parsed.data.hint),
    });

    return Response.json({
      deepLink: `https://t.me/${botUsername}?start=2sv_${token}`,
      expiresAt: expiresAt.toISOString(),
    });
  });
}
