import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { approvalErrorResponse } from "@/lib/approval-errors";
import { approvalStatus, isPinResetEnrollmentRestricted } from "@/lib/approval-password";
import { verifyApproval } from "@/lib/approvals";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded } from "@/lib/http";
import { completeTwoFactorEnrollment } from "@/lib/mfa";
import { notifySafe } from "@/lib/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { requireVerifiedSession } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";

const bodySchema = z.object({
  securityPassword: z.string().min(8).max(128).optional(),
  preferredMethod: z.enum(["passkey", "totp", "password"]).optional(),
  approvalPassword: z.string().min(1).max(128).optional(),
  passkeyAssertion: z.string().min(1).optional(),
});

/** How recently an account with no payment credential at all must have signed in with Google to enable 2FA. */
const ENROLL_FRESH_SIGN_IN_MS = 24 * 60 * 60 * 1000;

/**
 * POST /api/auth/2fa/enroll/complete
 * Atomically enables 2FA once Step 1 (TOTP verified) + Step 2 (Passkey or Security Password) are
 * satisfied, and returns 8 one-time recovery codes (shown once).
 *
 * Enabling 2FA also creates a payment-approval credential (the security password answers Tier 2
 * step-ups), so completion must prove the account's existing credential: the Payment PIN, approval
 * password or a passkey - never TOTP, the very factor being enrolled. Without any of those (a fresh
 * account), only a Google sign-in from the last 24 hours qualifies. Already-enabled accounts are
 * refused outright: re-completing enrollment must never rewrite the security password or rotate the
 * recovery codes behind the owner's back.
 */
export async function POST(request: Request) {
  return guarded("auth/2fa/enroll/complete", async () => {
    await connection();
    const authSession = await requireVerifiedSession();
    if (authSession instanceof Response) return authSession;

    const limited = await limitRequest(`mfa-enroll-complete:${authSession.user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return badRequest(parsed.error);

    if (await isPinResetEnrollmentRestricted(db(), authSession.user.id)) {
      return apiError(
        403,
        "FORBIDDEN",
        "Two-factor setup is paused for 24 hours after an email-code PIN reset. This protects your account if someone else requested the reset.",
      );
    }

    // The existing-credential proof: whatever already approves payments must bless the enrollment,
    // or a hijacked session could bootstrap its own security password into payment-approval power.
    const status = await approvalStatus(db(), authSession.user.id);
    const hasApprovalCredential = status.password || status.passkeys > 0;
    if (hasApprovalCredential) {
      const approved = await verifyApproval(db(), {
        userId: authSession.user.id,
        action: { type: "two_factor_setup" },
        approval: {
          passkeyAssertion: parsed.data.passkeyAssertion,
          password: parsed.data.approvalPassword,
        },
        rp: stepUpRp(authEnv().BETTER_AUTH_URL),
      });
      if (!approved.ok) return approvalErrorResponse(approved, "change");
    } else {
      const signedInAt = authSession.session.viaTelegram === true ? new Date(0) : new Date(authSession.session.createdAt);
      if (Date.now() - signedInAt.getTime() > ENROLL_FRESH_SIGN_IN_MS) {
        return apiError(403, "FRESH_SIGN_IN_REQUIRED", "Sign in with Google again to finish turning on two-factor authentication.");
      }
    }

    const result = await completeTwoFactorEnrollment(db(), {
      userId: authSession.user.id,
      sessionId: authSession.session.id,
      securityPassword: parsed.data.securityPassword,
      preferredMethod: parsed.data.preferredMethod,
    });

    if (!result.ok) {
      if (result.reason === "already_enabled") {
        return apiError(409, "CONFLICT", result.message);
      }
      return apiError(400, "BAD_REQUEST", result.message);
    }

    await notifySafe(db(), {
      userId: authSession.user.id,
      type: "security",
      title: "Two-Factor Authentication Enabled",
      body: "2FA is now active for sign-in and all outbound fund transfers.",
      dedupeKey: `security:2fa-enabled:${authSession.user.id}:${Date.now()}`,
    });

    return Response.json({
      enabled: true,
      recoveryCodes: result.recoveryCodes,
    });
  });
}
