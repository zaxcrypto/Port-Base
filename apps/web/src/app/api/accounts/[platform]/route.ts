import { connection, type NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import type { LinkedAccountResponse } from "@/lib/api/contract";
import { MOCK, mockMode } from "@/lib/api/mocks";
import { ensureUserGoogleIdentity } from "@/lib/google";
import { approvalErrorResponse } from "@/lib/approval-errors";
import { verifyApproval } from "@/lib/approvals";
import { authEnv } from "@/lib/auth";
import { apiError, mockResponse } from "@/lib/http";
import { stepUpRp } from "@/lib/step-up";
import { linkedIdentity, unlinkIdentity } from "@/lib/identities";
import { isPlatform } from "@/lib/platforms";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

export const maxDuration = 10;

const unknown = () => apiError(404, "NOT_FOUND", "Fazer doesn't know that platform");

/** The signed-in user's linked account on the platform, or `{ account: null }`. Response: `linkedAccountResponse`. */
export async function GET(_request: NextRequest, ctx: RouteContext<"/api/accounts/[platform]">) {
  await connection();
  const { platform } = await ctx.params;
  if (!isPlatform(platform)) return unknown();
  if (mockMode()) return mockResponse({ status: 200, body: MOCK.linked[platform] });

  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`account-read:${platform}:${user.id}`, 60);
  if (limited) return limited;
  if (platform === "google") {
    const googleAcct = await ensureUserGoogleIdentity(db(), user.id);
    return Response.json({ account: googleAcct } satisfies LinkedAccountResponse);
  }
  return Response.json({ account: await linkedIdentity(db(), user.id, platform) } satisfies LinkedAccountResponse);
}

const unlinkSchema = z.object({
  passkeyAssertion: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
});

/**
 * Unlink the account. The record is kept for the audit trail. Response: `{ account: null }`.
 * Unlinking cuts the identity payments route through, so a hijacked session alone must never be
 * enough: exactly like the privacy toggles, it needs an approval bound to this exact platform.
 */
export async function DELETE(request: NextRequest, ctx: RouteContext<"/api/accounts/[platform]">) {
  const { platform } = await ctx.params;
  if (!isPlatform(platform)) return unknown();
  if (platform === "google") {
    return apiError(400, "BAD_REQUEST", "Your Google sign-in email cannot be unlinked");
  }
  if (mockMode()) return mockResponse({ status: 200, body: { account: null } satisfies LinkedAccountResponse });

  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`account-unlink:${platform}:${user.id}`, 10);
  if (limited) return limited;

  // The approval client's first probe round carries no credentials at all: an empty or missing
  // body parses as "no approval yet" and answers APPROVAL_REQUIRED, which starts the ceremony.
  const parsed = unlinkSchema.safeParse((await request.json().catch(() => null)) ?? {});
  if (!parsed.success) return apiError(400, "BAD_REQUEST", "Approval required to unlink");

  const approved = await verifyApproval(db(), {
    userId: user.id,
    action: { type: "account_unlink", platform },
    approval: { passkeyAssertion: parsed.data.passkeyAssertion, password: parsed.data.password },
    rp: stepUpRp(authEnv().BETTER_AUTH_URL),
  });
  if (!approved.ok) return approvalErrorResponse(approved, "change");

  await unlinkIdentity(db(), user.id, platform);
  return Response.json({ account: null } satisfies LinkedAccountResponse);
}
