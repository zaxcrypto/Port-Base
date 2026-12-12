import { connection } from "next/server";
import { db } from "@/db/client";
import type { LinkedAccountsResponse } from "@/lib/api/contract";
import { MOCK, mockMode } from "@/lib/api/mocks";
import { ensureUserGoogleIdentity } from "@/lib/google";
import { mockResponse } from "@/lib/http";
import { linkedIdentity } from "@/lib/identities";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

export const maxDuration = 10;

/**
 * All of the signed-in user's linked accounts in one read - the connected-accounts drawer used to
 * fan this out as five parallel `/api/accounts/[platform]` calls. Response: `linkedAccountsResponse`.
 */
export async function GET() {
  await connection();
  if (mockMode()) {
    return mockResponse({
      status: 200,
      body: {
        accounts: {
          x: MOCK.linked.x.account,
          github: MOCK.linked.github.account,
          discord: MOCK.linked.discord.account,
          telegram: MOCK.linked.telegram.account,
          google: MOCK.linked.google.account,
        },
      } satisfies LinkedAccountsResponse,
    });
  }
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`account-read:all:${user.id}`, 60);
  if (limited) return limited;

  const database = db();
  const [x, github, discord, telegram, google] = await Promise.all([
    linkedIdentity(database, user.id, "x"),
    linkedIdentity(database, user.id, "github"),
    linkedIdentity(database, user.id, "discord"),
    linkedIdentity(database, user.id, "telegram"),
    ensureUserGoogleIdentity(database, user.id),
  ]);
  return Response.json({ accounts: { x, github, discord, telegram, google } } satisfies LinkedAccountsResponse);
}
