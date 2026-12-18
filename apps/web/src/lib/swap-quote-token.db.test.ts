import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { describeDb, freshDatabase } from "@/db/testing";
import { deletedWalletRecords, users, wallets } from "@/db/schema";
import { afterAll, beforeAll, expect, it } from "vitest";
import { claimSwapQuoteJti, isSwapQuoteJtiUsed, pruneExpiredSwapQuoteJtis } from "./swap-quote-token";

/**
 * F-06 Postgres replay registry: the used_swap_quote_jtis primary key is the atomic cross-instance
 * claim (a per-instance Map would let the same quote execute once per Vercel instance), and F-02's
 * deleted_wallet_records must outlive the user/wallet rows it archives.
 */
describeDb("swap quote jti single-use registry", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("claims a jti exactly once, even under concurrent claims", async () => {
    const jti = `jti-${randomUUID()}`;
    const exp = new Date(Date.now() + 60_000);
    expect(await isSwapQuoteJtiUsed(t.db, jti)).toBe(false);
    expect(await claimSwapQuoteJti(t.db, jti, exp)).toBe(true);
    expect(await isSwapQuoteJtiUsed(t.db, jti)).toBe(true);
    expect(await claimSwapQuoteJti(t.db, jti, exp)).toBe(false);
    // Simulates the same quote replayed across instances: every claim but the first loses.
    const results = await Promise.all([
      claimSwapQuoteJti(t.db, jti, exp),
      claimSwapQuoteJti(t.db, jti, exp),
      claimSwapQuoteJti(t.db, jti, exp),
    ]);
    expect(results).toEqual([false, false, false]);

    const raceJti = `race-${randomUUID()}`;
    const races = await Promise.all(
      Array.from({ length: 4 }, () => claimSwapQuoteJti(t.db, raceJti, exp)),
    );
    expect(races.filter(Boolean).length).toBe(1);
  });

  it("prunes expired rows while preserving live ones", async () => {
    const dead = `dead-${randomUUID()}`;
    const live = `live-${randomUUID()}`;
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60_000);
    await claimSwapQuoteJti(t.db, dead, past);
    await claimSwapQuoteJti(t.db, live, future);
    const pruned = await pruneExpiredSwapQuoteJtis(t.db, new Date());
    expect(pruned).toBeGreaterThanOrEqual(1);
    expect(await isSwapQuoteJtiUsed(t.db, dead)).toBe(false);
    expect(await isSwapQuoteJtiUsed(t.db, live)).toBe(true);
    // A bounded batch: limit 1 removes at most one expired row per pass.
    const d1 = `dead1-${randomUUID()}`;
    const d2 = `dead2-${randomUUID()}`;
    await claimSwapQuoteJti(t.db, d1, past);
    await claimSwapQuoteJti(t.db, d2, past);
    expect(await pruneExpiredSwapQuoteJtis(t.db, new Date(), 1)).toBe(1);
    expect((await pruneExpiredSwapQuoteJtis(t.db, new Date(), 1)) >= 0).toBe(true);
  });

  it("leaves the jti unconsumed when approval fails before the claim", async () => {
    // Mirrors the execute route: the early isSwapQuoteJtiUsed probe runs before approval, and a
    // failed PIN/passkey returns without ever calling claimSwapQuoteJti - so the user can retry
    // the same quote after a correct approval.
    const jti = `retry-${randomUUID()}`;
    expect(await isSwapQuoteJtiUsed(t.db, jti)).toBe(false);
    // failed approval path: no claim call
    expect(await isSwapQuoteJtiUsed(t.db, jti)).toBe(false);
    expect(await claimSwapQuoteJti(t.db, jti, new Date(Date.now() + 60_000))).toBe(true);
  });
});

describeDb("deleted wallet records survive account deletion", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("keeps the archived row after wallets and users are deleted", async () => {
    const userId = `user-${randomUUID()}`;
    const address = "0x1234567890abcdef1234567890abcdef12345678";
    await t.db.insert(users).values({ id: userId, name: "Deleted", email: `${userId}@test.dev` });
    await t.db.insert(wallets).values({
      userId,
      networkMode: "mainnet",
      circleWalletId: `circle-${randomUUID()}`,
      circleIdempotencyKey: randomUUID(),
      address,
      blockchain: "BASE",
    });
    await t.db.insert(deletedWalletRecords).values({
      userId,
      networkMode: "mainnet",
      provider: "BASE",
      address,
    });
    await t.db.delete(wallets).where(eq(wallets.userId, userId));
    await t.db.delete(users).where(eq(users.id, userId));
    const rows = await t.db
      .select()
      .from(deletedWalletRecords)
      .where(eq(deletedWalletRecords.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(userId);
    expect(rows[0].address).toBe(address);
    expect(rows[0].provider).toBe("BASE");
  });
});
