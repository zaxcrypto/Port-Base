import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { payments, xClaimMentions, xMentions } from "@/db/schema";

/**
 * The cron route is called by the scheduler with `Authorization: Bearer <CRON_SECRET>`. The comparison
 * is constant-time, and a missing or short secret refuses every request instead of opening the route.
 */
export function cronAuthorized(header: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 32 || !header?.startsWith("Bearer ")) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(header.slice("Bearer ".length)), digest(secret));
}

export type CronPhase<T> = ({ ok: true } & T) | { ok: false; error: string };

/**
 * One cron phase: a failure lands in the pass report as `{ ok: false, error }` instead of throwing,
 * so one flaky step (a dead RPC tier, a webhook timeout) can't 503 the whole pass and the phases
 * that matter for money - relaying claims and refunds - always run.
 */
export async function runPhase<T extends object>(fn: () => Promise<T>): Promise<CronPhase<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 500) : String(error) };
  }
}

/**
 * The fast idle exit: one query across everything the pass could work on - payments awaiting submit
 * or riding escrow, X mentions still queued or mid-claim. True means the pass may return before it
 * touches an RPC, Circle or X at all. The first five minutes of every hour always run a full pass
 * anyway, so a system that looks idle still gets a sweep (and its indexer repair) hourly.
 */
export async function cronIdle(db: Database, now = new Date()): Promise<boolean> {
  if (now.getUTCMinutes() < 5) return false;
  const { rows } = await db.execute<{ active: boolean }>(sql`
    select exists(select 1 from ${payments} where ${payments.status} in ('pending', 'held'))
        or exists(select 1 from ${xMentions} where ${xMentions.status} = 'pending')
        or exists(select 1 from ${xClaimMentions} where ${xClaimMentions.status} in ('pending', 'claiming'))
      as active`);
  return !rows[0]?.active;
}
