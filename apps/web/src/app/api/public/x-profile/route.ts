import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { getXProfilePublic, normalizeXHandle, normalizeXUserId } from "@/lib/x-profile-public";

export const maxDuration = 10;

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
    const limited = await limitRequest(`public-x-profile:${ip}`, 30, 60 * 1000);
    if (limited) {
      const nowMs = Date.now();
      if (nowMs - lastRateLimitWarnMs > 60_000) {
        lastRateLimitWarnMs = nowMs;
        log.warn("public x-profile rate limited", { route: "public-x-profile" });
      }
      return limited;
    }
    const globalLimited = await limitRequest("public-x-profile-global", 600, 60 * 1000);
    if (globalLimited) return globalLimited;

    // Strict param allowlist: unknown or repeated keys are rejected so `?handle=x&rand=123`
    // can never bypass the CDN cache for scraping.
    const url = new URL(request.url);
    const allowedParams = new Set(["handle", "xUserId"]);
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

    const payload = await getXProfilePublic(db(), handle, { xUserId });
    return Response.json(payload, {
      headers: {
        "cache-control": "public, s-maxage=15, stale-while-revalidate=30",
      },
    });
  });
}
