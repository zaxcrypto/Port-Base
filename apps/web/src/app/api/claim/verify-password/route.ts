import { and, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db/client";
import { payments } from "@/db/schema";
import { claimVerifyPasswordRequest, type ClaimVerifyPasswordResponse } from "@/lib/api/contract";
import { authEnv } from "@/lib/auth";
import { claimErrorResponse } from "@/lib/claim-errors";
import { claimAccountsFor, claimSession } from "@/lib/claim-sessions";
import { verifyClaimPassword } from "@/lib/claims";
import { claimCookieName } from "@/lib/cookies";
import { apiError, badRequest, guarded } from "@/lib/http";
import { linkedIdentities } from "@/lib/identities";
import { networkModeFromRequest } from "@/lib/network-mode";
import type { Platform } from "@/lib/platforms";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUserAllowingSetup } from "@/lib/session";
import { isUuid } from "@/lib/uuid";

/**
 * POST /api/claim/verify-password
 * Verifies a payment's scrypt claim password with per-payment 5-attempt lockout.
 * Requires proven platform ownership first (via OAuth `x_claim_sessions` cookie OR a linked Fazer identity)
 * matching the target payment's `(recipientPlatform, recipientAccountId)` so unauthenticated callers can never
 * test or lock out a recipient's password and users with multiple identities resolve the right account.
 */
async function handlePost(request: NextRequest) {
  const byIp = await limitRequest(`claim-pwd:${clientIp(request.headers)}`, 25);
  if (byIp) return byIp;

  const parsed = claimVerifyPasswordRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);

  const database = db();
  const networkMode = networkModeFromRequest(request);
  const verifiedAccounts: Array<{ platform: Platform; accountId: string; username?: string }> = [];

  const oauthAccount = await claimSession(
    database,
    request.cookies.get(claimCookieName(authEnv().BETTER_AUTH_URL))?.value,
  );
  if (oauthAccount) {
    // A fresh Telegram sign-in also speaks for the @username it just proved (its pseudo account ID).
    for (const a of claimAccountsFor(oauthAccount)) {
      verifiedAccounts.push({ platform: a.platform, accountId: a.accountId, username: a.username });
    }
  }

  const user = await requireUserAllowingSetup();
  if (!(user instanceof Response)) {
    const linked = await linkedIdentities(database, user.id);
    // Linked identities never expand to username pseudo IDs: their username is link-time and may be
    // stale, so a previous holder of a username could burn the current owner's password attempts.
    for (const a of linked) {
      if (!verifiedAccounts.some((v) => v.platform === a.platform && v.accountId === a.accountId)) {
        verifiedAccounts.push({ platform: a.platform, accountId: a.accountId, username: a.username });
      }
    }
  }

  if (verifiedAccounts.length === 0) {
    return apiError(401, "CLAIM_SESSION_REQUIRED", "Sign in on the social platform first to verify this payment");
  }

  if (!isUuid(parsed.data.paymentId)) {
    return apiError(404, "NOT_FOUND", "Payment not found");
  }

  const [target] = await database
    .select({
      recipientPlatform: payments.recipientPlatform,
      recipientAccountId: payments.recipientAccountId,
    })
    .from(payments)
    .where(and(eq(payments.id, parsed.data.paymentId), eq(payments.route, "escrow"), eq(payments.networkMode, networkMode)))
    .limit(1);

  const matchedAccount = target
    ? verifiedAccounts.find(
        (a) =>
          a.platform === target.recipientPlatform &&
          a.accountId === target.recipientAccountId &&
          (!parsed.data.platform || a.platform === parsed.data.platform),
      )
    : undefined;

  if (!matchedAccount) {
    return apiError(404, "NOT_FOUND", "Payment not found");
  }

  const byAccount = await limitRequest(`claim-pwd-${matchedAccount.platform}:${matchedAccount.accountId}`, 15);
  if (byAccount) return byAccount;

  const result = await verifyClaimPassword(database, {
    platform: matchedAccount.platform,
    accountId: matchedAccount.accountId,
    username: matchedAccount.username,
    paymentId: parsed.data.paymentId,
    password: parsed.data.password,
    networkMode,
  });

  if (!result.ok) {
    return claimErrorResponse(result, matchedAccount.platform);
  }

  return Response.json({
    ok: true,
    expiresInSeconds: result.expiresInSeconds,
  } satisfies ClaimVerifyPasswordResponse);
}

export async function POST(request: NextRequest) {
  return guarded("claim/verify-password", () => handlePost(request));
}
