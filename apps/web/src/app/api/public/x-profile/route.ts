import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { getXProfilePublic, normalizeXHandle } from "@/lib/x-profile-public";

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

    const handle = normalizeXHandle(new URL(request.url).searchParams.get("handle"));
    if (!handle) return apiError(400, "BAD_REQUEST", "Invalid X handle");

    const payload = await getXProfilePublic(db(), handle);
    return Response.json(payload, {
      headers: {
        "cache-control": "public, s-maxage=60, stale-while-revalidate=120",
      },
    });
  });
}
