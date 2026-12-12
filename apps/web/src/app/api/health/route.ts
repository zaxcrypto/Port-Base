import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { chain } from "@/lib/chain";
import { mockMode } from "@/lib/api/mocks";

/**
 * Liveness + pooler warm. Vercel Cron hits this every 5 minutes (see vercel.json) so the
 * Supabase transaction pooler never goes cold enough for a user's first real query to die
 * mid-handler, the `select 1` is the whole point, not the response.
 */
export async function GET() {
  await connection();
  // Mock mode runs without a database at all (end-to-end fixtures), so the probe would always fail.
  if (mockMode()) return Response.json({ ok: true, chainId: chain.id, db: "mock" });
  try {
    await db().execute(sql`select 1`);
    return Response.json({ ok: true, chainId: chain.id, db: "up" });
  } catch {
    return Response.json({ ok: false, chainId: chain.id, db: "down" }, { status: 503 });
  }
}
