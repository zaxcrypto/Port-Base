import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { relayerGasReservations, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import {
  ARC_DAILY_FREE_LIMIT,
  getArcDailyQuota,
  releaseArcDailySlot,
  reserveArcDailySlot,
} from "./arc-quota";
import {
  consumeRelayerGas,
  getActiveReservedRelayerWei,
  releaseRelayerGas,
} from "./relayer-engine";

type Fresh = Awaited<ReturnType<typeof freshDatabase>>;

describeDb("arc-quota & relayer-reservations", () => {
  let t: Fresh;

  beforeAll(async () => {
    t = await freshDatabase();
  });

  afterAll(async () => {
    await t?.drop();
  });

  async function createUser() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "Quota User", email: `${id}@example.com` });
    return id;
  }

  it("enforces exactly 50 free Arc slots per user per UTC day under concurrency and falls back cleanly on #51+", async () => {
    const userId = await createUser();
    const now = new Date("2026-11-23T12:00:00.000Z");

    const initial = await getArcDailyQuota(t.db, userId, now);
    expect(initial).toEqual({
      dayUtc: "2026-11-23",
      used: 0,
      limit: ARC_DAILY_FREE_LIMIT,
      remaining: 50,
      isFreeAvailable: true,
    });

    // Fire 60 concurrent reservations -> exactly 50 must succeed as sponsored, 10 must return sponsored: false
    const results = await Promise.all(
      Array.from({ length: 60 }, () => reserveArcDailySlot(t.db, userId, now)),
    );
    const sponsoredCount = results.filter((r) => r.sponsored).length;
    const paidFallbackCount = results.filter((r) => !r.sponsored).length;
    expect(sponsoredCount).toBe(50);
    expect(paidFallbackCount).toBe(10);

    const capped = await getArcDailyQuota(t.db, userId, now);
    expect(capped.used).toBe(50);
    expect(capped.remaining).toBe(0);
    expect(capped.isFreeAvailable).toBe(false);

    // Releasing one slot makes 1 free slot available again
    await releaseArcDailySlot(t.db, userId, "2026-11-23", now);
    const afterRelease = await getArcDailyQuota(t.db, userId, now);
    expect(afterRelease.remaining).toBe(1);
    expect(afterRelease.isFreeAvailable).toBe(true);

    // Next UTC day starts fresh at 0/50
    const nextDay = new Date("2026-11-24T00:00:01.000Z");
    const fresh = await getArcDailyQuota(t.db, userId, nextDay);
    expect(fresh.used).toBe(0);
    expect(fresh.remaining).toBe(50);
  });

  it("sums active non-expired relayer gas reservations and frees consumed/released/expired ones", async () => {
    const userId = await createUser();
    const now = new Date();
    const future = new Date(now.getTime() + 600_000);
    const past = new Date(now.getTime() - 60_000);

    const [r1, r2] = await t.db
      .insert(relayerGasReservations)
      .values([
        {
          chainId: "monad",
          userId,
          kind: "bridge_source",
          idempotencyKey: randomUUID(),
          reservedWei: 100_000_000_000_000_000n,
          status: "active",
          expiresAt: future,
        },
        {
          chainId: "monad",
          userId,
          kind: "crypto_send",
          idempotencyKey: randomUUID(),
          reservedWei: 50_000_000_000_000_000n,
          status: "active",
          expiresAt: future,
        },
        {
          chainId: "monad",
          userId,
          kind: "crypto_send",
          idempotencyKey: randomUUID(),
          reservedWei: 999_000_000_000_000_000n,
          status: "active",
          expiresAt: past, // expired, must not count
        },
      ])
      .returning({ id: relayerGasReservations.id });

    expect(await getActiveReservedRelayerWei("monad", t.db, now)).toBe(150_000_000_000_000_000n);

    await consumeRelayerGas(
      r1.id,
      { actualWei: 80_000_000_000_000_000n, actualCostCents: 1 },
      t.db,
    );
    expect(await getActiveReservedRelayerWei("monad", t.db, now)).toBe(50_000_000_000_000_000n);

    await releaseRelayerGas(r2.id, t.db);
    expect(await getActiveReservedRelayerWei("monad", t.db, now)).toBe(0n);
  });
});
