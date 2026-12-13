import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { apiError, badRequest, guarded } from "@/lib/http";
import { approvalErrorResponse } from "@/lib/approval-errors";
import { approvalStatus, isPinResetEnrollmentRestricted } from "@/lib/approval-password";
import { verifyApproval } from "@/lib/approvals";
import { authEnv } from "@/lib/auth";
import { stepUpRp } from "@/lib/step-up";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { telegramBotUsername } from "@/lib/telegram";
import {
  createTwoStepSetupToken,
  getTwoStepStatus,
  twoStepVerifyErrorResponse,
  verifyTwoStepLoginPassword,
} from "@/lib/two-step";

const bodySchema = z.object({
  password: z.string().min(1).max(128),
  approval: z
    .object({
      passkeyAssertion: z.string().min(1).optional(),
      password: z.string().min(1).max(128).optional(),
    })
    .optional(),
});

/**
 * POST /api/auth/2sv/relink/start
 * Re-links the Telegram account used for recovery: verifies the current login password, then mints a
 * fresh single-use deep-link token. Completion shares the setup/complete endpoint - the token's
 * "relink" purpose keeps the existing password and backup code and only rebinds Telegram.
 */
export async function POST(request: Request) {
  return guarded("auth/2sv/relink/start", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`2sv-relink-start:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const status = await getTwoStepStatus(db(), user.id);
    if (!status.enabled) return apiError(400, "BAD_REQUEST", "Two-Step Verification is not enabled on this account.");

    if (await isPinResetEnrollmentRestricted(db(), user.id)) {
      return apiError(
        403,
        "FORBIDDEN",
        "Two-Step Verification re-linking is paused for 24 hours after an email-code PIN reset. This protects your account if someone else requested the reset.",
      );
    }

    const check = await verifyTwoStepLoginPassword(db(), { userId: user.id, password: parsed.data.password });
    if (!check.ok) return twoStepVerifyErrorResponse(check);

    // Re-linking hands every future recovery code to a new Telegram account, so the login password
    // alone isn't enough when the account has a stronger approval factor: a stolen session plus a
    // phished password must still not suffice. Accounts with neither passkey nor Payment PIN (only
    // possible for pre-hardening enrollees) keep the password-only check rather than being stuck.
    const approvals = await approvalStatus(db(), user.id);
    if (approvals.password || approvals.passkeys > 0) {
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
    }

    const botUsername = telegramBotUsername();
    if (!botUsername) return apiError(503, "NOT_IMPLEMENTED", "Telegram recovery isn't configured on this deployment.");

    const { token, expiresAt } = await createTwoStepSetupToken(db(), {
      userId: user.id,
      purpose: "relink",
    });

    return Response.json({
      deepLink: `https://t.me/${botUsername}?start=2sv_${token}`,
      expiresAt: expiresAt.toISOString(),
    });
  });
}
