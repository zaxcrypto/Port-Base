import type { NextRequest } from "next/server";
import { db } from "@/db/client";
import type { AccountResolveResponse } from "@/lib/api/contract";
import { isMockFixture, mockMode, mockResolve, mockResolveOn } from "@/lib/api/mocks";
import { apiError, guarded, mockResponse } from "@/lib/http";
import { isPlatformClaimConfigured, lookupAccount } from "@/lib/platform-services";
import {
  atHandle,
  cleanUsername,
  HANDLE_PATTERNS,
  isPlatform,
  isPlatformTemporarilyDisabled,
  PLATFORM_INFO,
  type Platform,
} from "@/lib/platforms";
import { limitRequest } from "@/lib/rate-limit";
import { findDotsRecipient } from "@/lib/recipients";
import { requireUser } from "@/lib/session";
import { xLookup } from "@/lib/services";
import { telegramBotUsername } from "@/lib/telegram";

/** Mock mode: the fixtures, except that locally, with an X token set, other X handles are looked up on X itself. */
async function mocked(platform: Platform, handle: string): Promise<Response> {
  switch (platform) {
    case "x": {
      if (process.env.X_BEARER_TOKEN && !isMockFixture(handle)) {
        const result = await xLookup()(handle);
        if (result.ok) return Response.json({ ...result.user, onDots: false } satisfies AccountResolveResponse);
        if (result.reason === "not_found") return apiError(404, "HANDLE_NOT_FOUND", `No X account found for @${handle}`);
      }
      return mockResponse(mockResolve(handle));
    }
    case "farcaster":
    case "github":
    case "discord":
    case "telegram":
    case "google":
      return mockResponse(mockResolveOn(platform, handle));
  }
}

/**
 * No account by that name or ID. On Telegram that means the bot hasn't met them, so the answer names the
 * bot (`bot`), which they can start.
 */
function notFound(platform: Platform, handle: string): Response {
  const extra = platform === "telegram" ? { bot: telegramBotUsername() } : undefined;
  return apiError(404, "HANDLE_NOT_FOUND", `No ${PLATFORM_INFO[platform].name} account found for ${atHandle(platform, handle)}`, extra);
}

/**
 * GET /api/resolve/[platform]?handle=jack, for the send screen's preview. Signed-in only: each lookup
 * spends the platform's API quota. Cached for a minute; the send route looks the account up again, fresh,
 * before any money moves. Response: `accountResolveResponse`.
 */
async function handleGet(platform: Platform, rawHandle: string) {
  const handle = cleanUsername(platform, rawHandle);
  const { name, handleWord } = PLATFORM_INFO[platform];
  if (!HANDLE_PATTERNS[platform].test(handle)) return apiError(400, "BAD_REQUEST", `expected a ${name} ${handleWord} without @`);
  if (mockMode()) return mocked(platform, handle);
  if (isPlatformTemporarilyDisabled(platform)) {
    return apiError(400, "BAD_REQUEST", `${name} payments are temporarily disabled`);
  }
  if (!isPlatformClaimConfigured(platform)) {
    return apiError(503, "SERVICE_UNAVAILABLE", `${name} payments aren't configured on this server yet.`);
  }
  const user = await requireUser();
  if (user instanceof Response) return user;
  // No App Lock check here on purpose: the answer is the platform's own public profile data
  // (never the signed-in user's), and the embedded focused-pay wizard must resolve the recipient
  // before any step-up happens. Money itself stays guarded downstream: execution goes through the
  // intent-bound passkey/PIN verification, which is strictly stronger than the lock's unlock proof.
  const limited = await limitRequest(`resolve:${user.id}`, 60);
  if (limited) return limited;

  const result = await lookupAccount(platform, handle);
  if (!result.ok) {
    if (result.reason === "not_found") return notFound(platform, handle);
    // X keeps the code it has always had, which the app already knows.
    return platform === "x"
      ? apiError(503, "X_UNAVAILABLE", "Couldn't check that handle with X right now. Try again in a moment.")
      : apiError(503, "SERVICE_UNAVAILABLE", `Couldn't check that ${handleWord} with ${name} right now. Try again in a moment.`);
  }
  const onDots = (await findDotsRecipient(db(), platform, result.user.userId)) !== null;
  return Response.json({ ...result.user, onDots } satisfies AccountResolveResponse);
}

export async function GET(request: NextRequest, ctx: RouteContext<"/api/resolve/[platform]">) {
  // Read before guarded: at build time this is where the route bails out of prerendering, which guarded mustn't catch.
  const handle = request.nextUrl.searchParams.get("handle") ?? "";
  const { platform } = await ctx.params;
  if (!isPlatform(platform)) return apiError(404, "NOT_FOUND", "Fazer doesn't know that platform");
  return guarded(`resolve/${platform}`, () => handleGet(platform, handle));
}
