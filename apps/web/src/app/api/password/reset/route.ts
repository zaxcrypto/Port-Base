import { db } from "@/db/client";
import { MOCK, mockMode, mockStartReset } from "@/lib/api/mocks";
import { approvalStatus, cancelReset, startReset } from "@/lib/approval-password";
import { approvalsBody } from "@/lib/approvals";
import { apiError, guarded, mockResponse } from "@/lib/http";
import { notifySafe } from "@/lib/notifications";
import { requireSignIn, requireUser } from "@/lib/session";
import { clientIp, limitRequest } from "@/lib/rate-limit";

/**
 * Starts replacing a forgotten password with no passkey to approve it. It needs a Google sign-in from the
 * last few minutes, and the new password can be set a day later (PUT /api/password), so whoever owns the
 * Google account has time to see the reset and cancel it. Response: `approvalsResponse`.
 */
async function handlePost(request: Request) {
  if (mockMode()) return mockResponse(mockStartReset());
  const ipLimit = await limitRequest(`password-reset-ip:${clientIp(request.headers)}`, 20);
  if (ipLimit) return ipLimit;
  const signedIn = await requireSignIn();
  if (signedIn instanceof Response) return signedIn;
  const limited = await limitRequest(`password-reset:${signedIn.user.id}`, 10);
  if (limited) return limited;

  const started = await startReset(db(), { userId: signedIn.user.id, signedInAt: signedIn.signedInAt });
  if (!started.ok) {
    return started.reason === "fresh_sign_in_required"
      ? apiError(403, "FRESH_SIGN_IN_REQUIRED", "Sign in with Google again to reset your password")
      : apiError(409, "PASSWORD_NOT_SET", "You haven't set a password yet");
  }
  await notifySafe(db(), {
    userId: signedIn.user.id,
    type: "security",
    title: "Password Reset Started",
    body: "A 24-hour approval password reset was requested. Cancel it in Settings if this wasn't you.",
    dedupeKey: `security:password-reset-start:${signedIn.user.id}:${started.resetAfter.toISOString()}`,
  });
  return Response.json(approvalsBody(await approvalStatus(db(), signedIn.user.id)));
}

/** Cancels a reset under way, keeping the current password. Response: `approvalsResponse`. */
async function handleDelete(request: Request) {
  if (mockMode()) return mockResponse({ status: 200, body: MOCK.approvals });
  const ipLimit = await limitRequest(`password-reset-ip:${clientIp(request.headers)}`, 20);
  if (ipLimit) return ipLimit;
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`password-reset:${user.id}`, 10);
  if (limited) return limited;

  await cancelReset(db(), user.id);
  await notifySafe(db(), {
    userId: user.id,
    type: "security",
    title: "Password Reset Cancelled",
    body: "Your pending approval password reset was cancelled.",
    dedupeKey: `security:password-reset-cancel:${user.id}:${Date.now()}`,
  });
  return Response.json(approvalsBody(await approvalStatus(db(), user.id)));
}

export async function POST(request: Request) {
  return guarded("password-reset", () => handlePost(request));
}

export async function DELETE(request: Request) {
  return guarded("password-reset", () => handleDelete(request));
}
