import { and, eq, gt, sql } from "drizzle-orm";
import { connection } from "next/server";
import { db, type Database } from "@/db/client";
import { payments } from "@/db/schema";
import { apiError, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { cachedLookupAccount } from "@/lib/lookup-cache";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { getCachedXProfilePublic } from "@/lib/x-profile-cache";
import { getXProfilePublic, normalizeXHandle, normalizeXUserId } from "@/lib/x-profile-public";

export const maxDuration = 10;

/**
 * Cheap existence probe for a handle the extension sees by name only (no xUserId): any live,
 * unexpired, non-private escrow waiting on this handle means the paid X lookup is worth the
 * call so we can resurface the numeric user ID and render the waiting payments.
 */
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
        sql`lower(${payments.recipientHandle}) = ${handle}`,
        eq(payments.route, "escrow"),
        sql`${payments.status} in ('pending', 'held')`,
        eq(payments.networkMode, networkMode),
        eq(payments.isPrivate, false),
        gt(payments.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** One rate-limit warn per instance per minute, so a flood of 429s cannot itself spam the logs. */
let lastRateLimitWarnMs = 0;

/**
 * GET /api/public/x-profile?handle=<x_handle>
 * The unauthenticated read behind the browser extension's X profile widget: whether the handle is
 * linked to Fazer, its public wallet addresses when linked, and the waiting payments our DB holds
 * for it. DB-only indexed reads - never live RPC. `200` responses are silent in the server logs;
 * only the rate limit (deduped) and unexpected 5xx failures (via `guarded`) ever write a line.
 */
export async function GET(request: Request) {
  return guarded("public-x-profile", async () => {
    await connection();

    const ip = clientIp(request.headers);
    const limited = await limitRequest(`public-x-profile:${ip}`, 60, 60 * 1000);
    if (limited) {
      const nowMs = Date.now();
      if (nowMs - lastRateLimitWarnMs > 60_000) {
        lastRateLimitWarnMs = nowMs;
        log.warn("public x-profile rate limited", { route: "public-x-profile" });
      }
      return limited;
    }
    const globalLimited = await limitRequest("public-x-profile-global", 12_000, 60 * 1000);
    if (globalLimited) return globalLimited;

    // Strict param allowlist: unknown or repeated keys are rejected so `?handle=x&rand=123`
    // can never bypass the CDN cache for scraping.
    const url = new URL(request.url);
    const allowedParams = new Set(["handle", "xUserId", "networkMode"]);
    const counts = new Map<string, number>();
    for (const key of url.searchParams.keys()) counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const [key, count] of counts) {
      if (!allowedParams.has(key) || count > 1) return apiError(400, "BAD_REQUEST", "Unexpected query parameter");
    }

    const handle = normalizeXHandle(url.searchParams.get("handle"));
    if (!handle) return apiError(400, "BAD_REQUEST", "Invalid X handle");

    const rawXUserId = url.searchParams.get("xUserId");
    const xUserId = rawXUserId === null ? null : normalizeXUserId(rawXUserId);
    if (rawXUserId !== null && !xUserId) return apiError(400, "BAD_REQUEST", "Invalid X user ID");

    const rawNetworkMode = url.searchParams.get("networkMode");
    const networkMode = rawNetworkMode === "testnet" ? "testnet" : rawNetworkMode === "mainnet" || rawNetworkMode === null ? "mainnet" : null;
    if (networkMode === null) return apiError(400, "BAD_REQUEST", "Invalid networkMode");

    const payload = await getCachedXProfilePublic({ networkMode, handle, xUserId }, async () => {
      let loaded = await getXProfilePublic(db(), handle, { xUserId, networkMode });
      // Unlinked handle with nothing pending by handle alone: one indexed existence check, then a
      // cached paid lookup only when escrow candidates exist, so @handle -> userId lets the widget
      // surface the waiting payments the first pass could not join.
      if (!xUserId && !loaded.connected && loaded.pendingCount === 0) {
        const hasCandidate = await hasPublicWaitingEscrowForXHandle(db(), handle, networkMode);
        if (hasCandidate) {
          const lookup = await cachedLookupAccount("x", handle);
          if (lookup.ok) {
            loaded = await getXProfilePublic(db(), handle, { xUserId: lookup.user.userId, networkMode });
          }
        }
      }
      return loaded;
    });
    const bypassEdgeCache = request.headers.get("cache-control")?.toLowerCase().includes("no-cache") === true;
    if (bypassEdgeCache) {
      return Response.json(payload, {
        headers: {
          "cache-control": "private, no-store",
          vary: "Cache-Control",
        },
      });
    }
    return Response.json(payload, {
      headers: {
        "cache-control": "public, max-age=15, s-maxage=60, stale-while-revalidate=300",
        vary: "Cache-Control",
      },
    });
  });
}
