import { db } from "@/db/client";
import { passkeyGrantRequest, type PasskeyGrantResponse } from "@/lib/api/contract";
import { mockMode, mockPasskeyGrant } from "@/lib/api/mocks";
import { approvalErrorResponse } from "@/lib/approval-errors";
import { isPinResetEnrollmentRestricted } from "@/lib/approval-password";
import { grantPasskeyChange } from "@/lib/approvals";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded, mockResponse } from "@/lib/http";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { verifyTwoFactorStepUp } from "@/lib/mfa";
import { refreshSessionFreshness, requireSessionAllowingSetup } from "@/lib/session";
import { requireBetaAccess } from "@/lib/beta-access";
import { stepUpRp } from "@/lib/step-up";
import { limitRequest } from "@/lib/rate-limit";

/**
 * Approves adding or removing a passkey in the next few minutes: Better Auth's passkey routes check for
 * this (auth.ts), since a passkey approves payments as the password does. Body: `passkeyGrantRequest`.
 * Response: `passkeyGrantResponse`.
 */
async function handlePost(request: Request) {
  const mocked = mockMode();
  const authSession = mocked ? null : await requireSessionAllowingSetup();
  if (authSession instanceof Response) return authSession;
  const user = authSession?.user ?? null;
  const [limited, raw] = await Promise.all([
    user ? limitRequest(`passkey-grant:${user.id}`, 10) : Promise.resolve(null),
    request.json().catch(() => null),
  ]);
  if (limited) return limited;

  const parsed = passkeyGrantRequest.safeParse(raw);
  if (!parsed.success) return badRequest(parsed.error);
  if (mocked || !user) return mockResponse(mockPasskeyGrant(parsed.data));

  // Adding the first passkey is onboarding step 3: the beta gate closes it until an invite
  // code passes. Later passkey management is unaffected - those users already hold wallets.
  const betaBlock = await requireBetaAccess(db(), user);
  if (betaBlock) return betaBlock;

  // A passkey approves everything a session can do, so granting changes to it is a
  // security-management mutation: locked sessions stay out of it like every other read/write.
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  // A passkey is the strongest credential there is: while an email-code PIN reset's 24h window is
  // open, no new passkey may be enrolled or removed, or the reset becomes a permanent lockout.
  if (await isPinResetEnrollmentRestricted(db(), user.id)) {
    return apiError(
      403,
      "FORBIDDEN",
      "Passkey changes are paused for 24 hours after an email-code PIN reset. This protects your account if someone else requested the reset.",
    );
  }

  const mfa = await verifyTwoFactorStepUp(request, {
    userId: user.id,
    actionScope: "security",
    bodyStepUpToken: typeof (raw as { stepUpToken?: unknown } | null)?.stepUpToken === "string"
      ? (raw as { stepUpToken: string }).stepUpToken
      : undefined,
  });
  if (!mfa.ok) return mfa.response;

  const granted = await grantPasskeyChange(db(), {
    userId: user.id,
    approval: {
      ...parsed.data,
      ...(mfa.verified ? { verifiedMfaMethod: mfa.method } : {}),
    },
    rp: stepUpRp(authEnv().BETTER_AUTH_URL),
  });
  if (!granted.ok) return approvalErrorResponse(granted, "change");
  if (authSession) await refreshSessionFreshness(db(), authSession.session.id);
  return Response.json({ expiresAt: granted.expiresAt.toISOString() } satisfies PasskeyGrantResponse);
}

export async function POST(request: Request) {
  return guarded("passkey-grant", () => handlePost(request));
}
