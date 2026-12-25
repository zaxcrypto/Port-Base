import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { connection, type NextRequest } from "next/server";
import { db, type Database } from "@/db/client";
import { payments } from "@/db/schema";
import type { ClaimCheckResponse } from "@/lib/api/contract";
import { mockClaimCheck, mockMode } from "@/lib/api/mocks";
import { nudgeClaimSettlement, nudgePendingDeposits } from "@/lib/claim-bridge";
import { CLAIM_CHECK_PAGE_SIZE, decodeClaimCursor, listClaimableEnrichedPage } from "@/lib/claims";
import { apiError, guarded, mockResponse } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { cachedLookupAccount } from "@/lib/lookup-cache";
import {
  atHandle,
  cleanUsername,
  HANDLE_PATTERNS,
  isPlatform,
  isPlatformTemporarilyDisabled,
  PLATFORM_INFO,
  type Platform,
} from "@/lib/platforms";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { findDotsRecipient } from "@/lib/recipients";
import { currentUser } from "@/lib/session";
import { telegramBotUsername } from "@/lib/telegram";

async function hasPublicWaitingEscrowForXHandle(
  database: Database,
  handle: string,
  networkMode: "mainnet" | "testnet",
): Promise<boolean> {
  const rows = await database
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(
        eq(payments.recipientPlatform, "x"),
        sql`lower(${payments.recipientHandle}) = ${handle.toLowerCase()}`,
        eq(payments.route, "escrow"),
        inArray(payments.status, ["pending", "held"]),
        eq(payments.networkMode, networkMode),
        eq(payments.isPrivate, false),
        gt(payments.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

function notFound(platform: Platform, handle: string): Response {
  const extra = platform === "telegram" ? { bot: telegramBotUsername() } : undefined;
  return apiError(404, "HANDLE_NOT_FOUND", `No ${PLATFORM_INFO[platform].name} account found for ${atHandle(platform, handle)}`, extra);
}

/**
 * GET /api/claim/check?platform=<platform>&handle=<handle>
 * Looks up a recipient account on its platform and returns public escrowed payments waiting for that
 * account ID (`isPrivate = false`). Private payments remain strictly hidden until OAuth proves ownership.
 */
async function handleGet(request: NextRequest, platform: Platform, rawHandle: string) {
  await connection();
  const handle = cleanUsername(platform, rawHandle);
  const { name, handleWord } = PLATFORM_INFO[platform];
  if (!HANDLE_PATTERNS[platform].test(handle)) {
    return apiError(400, "BAD_REQUEST", `expected a ${name} ${handleWord} without @`);
  }
  if (mockMode()) return mockResponse(mockClaimCheck(platform, handle));
  if (isPlatformTemporarilyDisabled(platform)) {
    return apiError(400, "BAD_REQUEST", `${name} claims are temporarily disabled`);
  }

  const limited = await limitRequest(`claim-check:${clientIp(request.headers)}`, 20);
  if (limited) return limited;
  const globalLimited = await limitRequest("claim-check-global", 100);
  if (globalLimited) return globalLimited;

  const database = db();
  const mode = networkModeFromRequest(request);
  const sessionUser = await currentUser();
  if (!sessionUser && platform === "x") {
    const hasCandidate = await hasPublicWaitingEscrowForXHandle(database, handle, mode);
    if (!hasCandidate) {
      return notFound(platform, handle);
    }
  }

  const result = await cachedLookupAccount(platform, handle);
  if (!result.ok) {
    if (result.reason === "not_found") return notFound(platform, handle);
    return platform === "x"
      ? apiError(503, "X_UNAVAILABLE", "Couldn't check that handle with X right now. Try again in a moment.")
      : apiError(503, "SERVICE_UNAVAILABLE", `Couldn't check that ${handleWord} with ${name} right now. Try again in a moment.`);
  }

  const limitParam = request.nextUrl.searchParams.get("limit");
  const limit = limitParam === null ? CLAIM_CHECK_PAGE_SIZE : Number(limitParam);
  if (!Number.isInteger(limit) || limit < 1) {
    return apiError(400, "BAD_REQUEST", "Invalid limit");
  }
  const cursorParam = request.nextUrl.searchParams.get("cursor");
  const cursor = cursorParam === null ? null : decodeClaimCursor(cursorParam);
  if (cursorParam !== null && cursor === null) {
    return apiError(400, "BAD_REQUEST", "Invalid cursor");
  }

  const targetAccount = { platform, accountId: result.user.userId, username: result.user.handle };
  // Only authenticated first-page requests may nudge deposits or settlements, so anonymous
  // claim-check traffic cannot trigger on-chain RPC sweeps.
  if (!cursor) {
    if (sessionUser) {
      await Promise.all([
        nudgePendingDeposits(database, { account: targetAccount, networkMode: mode }),
        nudgeClaimSettlement(database),
      ]);
    }
  }

  const [onDots, page] = await Promise.all([
    findDotsRecipient(database, platform, result.user.userId),
    listClaimableEnrichedPage(database, targetAccount, { includePrivate: false, networkMode: mode, limit, cursor }),
  ]);

  return Response.json({
    profile: { ...result.user, onDots: onDots !== null },
    payments: page.payments,
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
  } satisfies ClaimCheckResponse);
}

export async function GET(request: NextRequest) {
  const platformParam = request.nextUrl.searchParams.get("platform") ?? "x";
  const handle = (request.nextUrl.searchParams.get("handle") ?? "").replace(/^@/, "").trim();
  if (!isPlatform(platformParam)) return apiError(404, "NOT_FOUND", "Fazer doesn't know that platform");
  return guarded(`claim/check/${platformParam}`, () => handleGet(request, platformParam, handle));
}
