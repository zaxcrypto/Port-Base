import { connection } from "next/server";
import { db } from "@/db/client";
import { profilePrivacyRequest } from "@/lib/api/contract";
import { mockMode } from "@/lib/api/mocks";
import { approvalErrorResponse } from "@/lib/approval-errors";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded, mockResponse } from "@/lib/http";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { linkedIdentity } from "@/lib/identities";
import { setProfilePrivacy, setWalletPublic } from "@/lib/profiles";
import { invalidateXProfilePublicCacheSafe } from "@/lib/x-profile-cache";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { verifyApproval } from "@/lib/approvals";
import { stepUpRp } from "@/lib/step-up";

/**
 * Switch the account public ↔ private. Both directions need an approval bound to exactly this
 * change (a passkey step-up on `profile_privacy`, or the password): going private hides the wallet
 * and activity, going public exposes them again. Body: `profilePrivacyRequest`.
 * Response: `{ isPrivate }`.
 */
async function handlePut(request: Request) {
  await connection();
  const mocked = mockMode();
  const user = mocked ? null : await requireUser();
  if (user instanceof Response) return user;
  if (user) {
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;
    const limited = await limitRequest(`profile-privacy:${user.id}`, 20);
    if (limited) return limited;
  }

  const parsed = profilePrivacyRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  if (mocked || !user) {
    return mockResponse({
      status: 200,
      body: parsed.data.walletPublic !== undefined ? { walletPublic: parsed.data.walletPublic } : { isPrivate: parsed.data.isPrivate },
    });
  }

  const { isPrivate, walletPublic, passkeyAssertion, password } = parsed.data;

  if (walletPublic !== undefined) {
    // The public wallet toggle is approval-gated exactly like account privacy, bound to the
    // direction asked for.
    const approved = await verifyApproval(db(), {
      userId: user.id,
      action: { type: "wallet_privacy", walletPublic },
      approval: { passkeyAssertion, password },
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });
    if (!approved.ok) return approvalErrorResponse(approved, "change");
    const updated = await setWalletPublic(db(), { userId: user.id, walletPublic });
    if (!updated) return apiError(404, "NOT_FOUND", "Claim your Fazer ID first");
    return Response.json({ walletPublic: updated.walletPublic });
  }

  const wantPrivate = isPrivate === true;
  const approved = await verifyApproval(db(), {
    userId: user.id,
    action: { type: "profile_privacy", isPrivate: wantPrivate },
    approval: { passkeyAssertion, password },
    rp: stepUpRp(authEnv().BETTER_AUTH_URL),
  });
  if (!approved.ok) return approvalErrorResponse(approved, "change");

  const updated = await setProfilePrivacy(db(), { userId: user.id, isPrivate: wantPrivate });
  if (!updated) return apiError(404, "NOT_FOUND", "Claim your Fazer ID first");
  // Privacy flips whether the X profile's linked addresses publish: refresh its cached answer.
  const xIdent = await linkedIdentity(db(), user.id, "x").catch(() => null);
  if (xIdent) invalidateXProfilePublicCacheSafe({ handle: xIdent.username, xUserId: xIdent.accountId });
  return Response.json({ isPrivate: updated.isPrivate });
}

export async function PUT(request: Request) {
  return guarded("profile/privacy", () => handlePut(request));
}
