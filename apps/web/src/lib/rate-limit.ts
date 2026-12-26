import { isIPv4, isIPv6 } from "node:net";
import { and, eq, lt, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { rateLimits } from "@/db/schema";
import { apiError } from "./http";
import { log } from "./log";
import { mockMode } from "./mock-mode";

let lastFallbackWarnMs = 0;

/**
 * Fixed-window rate limits in Postgres, so they hold across every server instance. The increment is a
 * single upsert, so concurrent requests are counted exactly.
 */
export async function rateLimit(
  db: Database,
  key: string,
  p: { limit: number; windowMs: number; now?: Date },
): Promise<{ ok: true } | { ok: false; retryAfterSeconds: number }> {
  const now = p.now ?? new Date();
  const windowStart = new Date(Math.floor(now.getTime() / p.windowMs) * p.windowMs);

  try {
    const [row] = await db
      .insert(rateLimits)
      .values({ key, windowStart, count: 1 })
      .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + 1` } })
      .returning({ count: rateLimits.count });

    // Prune old windows now and then, so the table stays small.
    if (Math.random() < 0.01) await db.delete(rateLimits).where(lt(rateLimits.windowStart, new Date(now.getTime() - 24 * 60 * 60 * 1000)));

    if (row.count <= p.limit) return { ok: true };
    return {
      ok: false,
      retryAfterSeconds: Math.max(1, Math.ceil((windowStart.getTime() + p.windowMs - now.getTime()) / 1000)),
    };
  } catch {
    // Store hiccup (down db, cold deploy): fall back to a bounded per-instance in-memory window
    // so the limiter still throttles and a failed counter never takes a route down with it.
    // One warn per 60s per instance so an outage cannot spike the logs.
    if (now.getTime() - lastFallbackWarnMs > 60_000) {
      lastFallbackWarnMs = now.getTime();
      log.warn("rate limit store unavailable; using per-instance fallback");
    }
    return memoryWindow(key, p.limit, now.getTime(), windowStart.getTime(), p.windowMs);
  }
}

/**
 * The header with the caller's address: on Vercel, x-real-ip is identical to x-forwarded-for, which
 * Vercel overwrites with the true client IP and never forwards external values for - it cannot be
 * spoofed by the client (except on Enterprise "Trusted Proxy" setups). Caveat: if another proxy/CDN
 * is ever put in front of Vercel, x-real-ip becomes THAT proxy's IP and per-IP limits collapse
 * (see docs/runbooks/mainnet-hot-key-custody.md). Better Auth's limiter reads the same header (auth.ts).
 */
export const CLIENT_IP_HEADER = "x-real-ip";

/**
 * Who a per-IP rate limit counts: the caller's IPv4 address, or the /64 network of an IPv6 one, since a
 * subscriber usually holds a whole /64 (Better Auth groups them the same way). "unknown" without the header.
 */
export function clientIp(headers: Headers): string {
  const ip = headers.get(CLIENT_IP_HEADER)?.trim() ?? "";
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return "unknown";
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)?.[1];
  return mapped && isIPv4(mapped) ? mapped : ipv6Network(ip);
}

/** The /64 network of a valid IPv6 address, written out in full: "2001:0db8:0001:0002::/64". */
function ipv6Network(ip: string): string {
  const [head = "", tail] = ip.toLowerCase().split("%")[0].split("::");
  // An embedded IPv4 address (a.b.c.d) stands for two groups.
  const groups = (part: string) => (part ? part.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g])) : []);
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const all = [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  const network = all.slice(0, 4).map((g) => g.padStart(4, "0"));
  return `${network.join(":")}::/64`;
}

/** The 429 response, with Retry-After. */
export function rateLimited(retryAfterSeconds: number): Response {
  const res = apiError(429, "RATE_LIMITED", "Too many requests. Try again shortly.");
  res.headers.set("retry-after", String(retryAfterSeconds));
  return res;
}

/**
 * For route handlers: null when the request may go ahead, or the 429 to return.
 *   const limited = await limitRequest(`send:${user.id}`, 20);
 *   if (limited) return limited;
 */
export async function limitRequest(
  key: string,
  limit: number,
  windowMs = 60_000,
  opts?: { storage?: "db" | "memory" },
): Promise<Response | null> {
  if (opts?.storage === "memory" || mockMode()) {
    const nowMs = Date.now();
    const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
    const result = memoryWindow(key, limit, nowMs, windowStartMs, windowMs);
    return result.ok ? null : rateLimited(result.retryAfterSeconds);
  }
  const { db } = await import("@/db/client");
  const result = await rateLimit(db(), key, { limit, windowMs });
  return result.ok ? null : rateLimited(result.retryAfterSeconds);
}

/**
 * Read-only counterpart to limitRequest: reports whether the current fixed window is already at or
 * past `limit` without incrementing the counter. Used by endpoints that only count failures (so
 * success traffic never burns the budget).
 */
export async function peekRateLimit(key: string, limit: number, windowMs = 60_000): Promise<Response | null> {
  const { db } = await import("@/db/client");
  const now = new Date();
  try {
    return await peekRateLimitDb(db(), key, limit, windowMs, now);
  } catch {
    // Mirror the memoryWindow fallback read-only: over-limit in-memory buckets still throttle.
    const windowStart = Math.floor(now.getTime() / windowMs) * windowMs;
    const cur = memoryBuckets.get(key);
    if (cur && cur.windowStart === windowStart && cur.count >= limit) {
      return rateLimited(Math.max(1, Math.ceil((cur.windowStart + windowMs - now.getTime()) / 1000)));
    }
    return null;
  }
}

/** The read-only peek against an injected database handle (what peekRateLimit wraps). */
export async function peekRateLimitDb(
  database: Database,
  key: string,
  limit: number,
  windowMs = 60_000,
  now: Date = new Date(),
): Promise<Response | null> {
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const [row] = await database
    .select({ count: rateLimits.count })
    .from(rateLimits)
    .where(and(eq(rateLimits.key, key), eq(rateLimits.windowStart, windowStart)))
    .limit(1);
  const count = row?.count ?? 0;
  if (count >= limit) {
    return rateLimited(Math.max(1, Math.ceil((windowStart.getTime() + windowMs - now.getTime()) / 1000)));
  }
  return null;
}

/** Per-instance fallback windows, keyed by bucket+window start; entries die with their window. */
const memoryBuckets = new Map<string, { count: number; windowStart: number }>();

function memoryWindow(
  key: string,
  limit: number,
  nowMs: number,
  windowStartMs: number,
  windowMs: number,
): { ok: true } | { ok: false; retryAfterSeconds: number } {
  if (memoryBuckets.size >= 10_000) {
    for (const [k, v] of memoryBuckets) {
      if (v.windowStart + windowMs * 2 < nowMs) memoryBuckets.delete(k);
    }
    while (memoryBuckets.size >= 10_000) {
      const oldestKey = memoryBuckets.keys().next().value;
      if (oldestKey === undefined) break;
      memoryBuckets.delete(oldestKey);
    }
  }
  const cur = memoryBuckets.get(key);
  const count = cur && cur.windowStart === windowStartMs ? cur.count + 1 : 1;
  memoryBuckets.set(key, { count, windowStart: windowStartMs });
  if (count <= limit) return { ok: true };
  return {
    ok: false,
    retryAfterSeconds: Math.max(1, Math.ceil((windowStartMs + windowMs - nowMs) / 1000)),
  };
}
