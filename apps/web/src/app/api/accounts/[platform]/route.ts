import { connection, type NextRequest } from "next/server";
import { db } from "@/db/client";
import type { LinkedAccountResponse } from "@/lib/api/contract";
import { MOCK, mockMode } from "@/lib/api/mocks";
import { ensureUserGoogleIdentity } from "@/lib/google";
import { apiError, mockResponse } from "@/lib/http";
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

/** Unlink the account. The record is kept for the audit trail. Response: `{ account: null }`. */
export async function DELETE(_request: NextRequest, ctx: RouteContext<"/api/accounts/[platform]">) {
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
  await unlinkIdentity(db(), user.id, platform);
  return Response.json({ account: null } satisfies LinkedAccountResponse);
}
