import { and, eq, lt, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { arcDailyUserQuota } from "@/db/schema";
import { parseNetworkMode, type NetworkMode } from "./network-mode";

export const ARC_DAILY_FREE_LIMIT = 50;

export interface ArcQuotaStatus {
  dayUtc: string;
  used: number;
  limit: number;
  remaining: number;
  isFreeAvailable: boolean;
}

export interface ArcSlotReservation {
  dayUtc: string;
  /** True when this action claimed one of the 50 free sponsored Arc slots for today. */
  sponsored: boolean;
  usedCount: number;
  limit: number;
}

export function utcDayString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Reads the user's current UTC-day free Arc transaction usage without modifying it. */
export async function getArcDailyQuota(
  database: Database,
  userId: string,
  now: Date = new Date(),
  limit: number = ARC_DAILY_FREE_LIMIT,
  inputMode?: NetworkMode,
): Promise<ArcQuotaStatus> {
  const mode = parseNetworkMode(inputMode);
  const dayUtc = utcDayString(now);
  const [row] = await database
    .select({ usedCount: arcDailyUserQuota.usedCount })
    .from(arcDailyUserQuota)
    .where(and(eq(arcDailyUserQuota.userId, userId), eq(arcDailyUserQuota.networkMode, mode), eq(arcDailyUserQuota.dayUtc, dayUtc)))
    .limit(1);

  const used = Math.min(limit, Math.max(0, row?.usedCount ?? 0));
  const remaining = Math.max(0, limit - used);
  return {
    dayUtc,
    used,
    limit,
    remaining,
    isFreeAvailable: remaining > 0,
  };
}

/**
 * Atomically claims 1 free Arc transaction slot for `(userId, dayUtc)` if `used_count < limit`.
 * When the user has already reached 50/50 today, returns `{ sponsored: false }` without incrementing
 * past 50, the caller seamlessly falls back to recovering exact Arc gas (~$0.004 USDC, 0% Fazer fee).
 */
export async function reserveArcDailySlot(
  database: Database,
  userId: string,
  now: Date = new Date(),
  limit: number = ARC_DAILY_FREE_LIMIT,
  inputMode?: NetworkMode,
): Promise<ArcSlotReservation> {
  const mode = parseNetworkMode(inputMode);
  const dayUtc = utcDayString(now);
  const rows = await database
    .insert(arcDailyUserQuota)
    .values({
      userId,
      networkMode: mode,
      dayUtc,
      usedCount: 1,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [arcDailyUserQuota.userId, arcDailyUserQuota.networkMode, arcDailyUserQuota.dayUtc],
      set: {
        usedCount: sql`${arcDailyUserQuota.usedCount} + 1`,
        updatedAt: now,
      },
      where: sql`${arcDailyUserQuota.usedCount} < ${limit}`,
    })
    .returning({ usedCount: arcDailyUserQuota.usedCount });

  if (rows.length > 0) {
    return {
      dayUtc,
      sponsored: true,
      usedCount: rows[0].usedCount,
      limit,
    };
  }

  return {
    dayUtc,
    sponsored: false,
    usedCount: limit,
    limit,
  };
}

/** Releases a reserved free Arc slot if pre-broadcast validation fails before any tx hits the chain. */
export async function releaseArcDailySlot(
  database: Database,
  userId: string,
  dayUtc: string,
  now: Date = new Date(),
  inputMode?: NetworkMode,
): Promise<void> {
  const mode = parseNetworkMode(inputMode);
  await database
    .update(arcDailyUserQuota)
    .set({
      usedCount: sql`greatest(${arcDailyUserQuota.usedCount} - 1, 0)`,
      updatedAt: now,
    })
    .where(and(eq(arcDailyUserQuota.userId, userId), eq(arcDailyUserQuota.networkMode, mode), eq(arcDailyUserQuota.dayUtc, dayUtc)));

  if (Math.random() < 0.02) {
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await database.delete(arcDailyUserQuota).where(lt(arcDailyUserQuota.dayUtc, sevenDaysAgo)).catch(() => {});
  }
}
