import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { chain } from "@/lib/chain";
import { cronAuthorized } from "@/lib/cron";
import { mockMode } from "@/lib/api/mocks";
import { clientIp, limitRequest } from "@/lib/rate-limit";

const HEALTH_CACHE_TTL_MS = 10_000;
let cachedHealth: { at: number; ok: boolean } | null = null;

/**
 * Liveness + pooler warm. The scheduler that hits this (see vercel.json) keeps the
 * Supabase transaction pooler from going cold enough for a user's first real query to die
 * mid-handler, the `select 1` is the whole point, not the response.
 */
export async function GET(request?: Request) {
  await connection();
  // Mock mode runs without a database at all (end-to-end fixtures), so the probe would always fail.
  if (mockMode()) return Response.json({ ok: true, chainId: chain.id, db: "mock" });

  const isCron = request ? cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET) : false;
  if (!isCron && request) {
    const limited = await limitRequest(`health:${clientIp(request.headers)}`, 30);
    if (limited) return limited;
  }

  const now = Date.now();
  if (!isCron && cachedHealth && now - cachedHealth.at < HEALTH_CACHE_TTL_MS) {
    return Response.json(
      { ok: cachedHealth.ok, chainId: chain.id, db: cachedHealth.ok ? "up" : "down" },
      { status: cachedHealth.ok ? 200 : 503 },
    );
  }

  try {
    await db().execute(sql`select 1`);
    cachedHealth = { at: now, ok: true };
    return Response.json({ ok: true, chainId: chain.id, db: "up" });
  } catch {
    cachedHealth = { at: now, ok: false };
    return Response.json({ ok: false, chainId: chain.id, db: "down" }, { status: 503 });
  }
}
