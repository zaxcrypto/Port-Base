import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { describeDb, freshDatabase } from "@/db/testing";
import { betaAccessCodes, users, wallets } from "@/db/schema";
import {
  mainnetBetaGateRequired,
  redeemBetaCode,
  resetBetaAccessCacheForTests,
} from "./beta-access";

async function insertUser(database: Awaited<ReturnType<typeof freshDatabase>>["db"], id: string, email: string) {
  await database.insert(users).values({ id, name: id, email, emailVerified: true });
}

describeDb("private beta access", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    t = await freshDatabase();
    for (const key of ["PRIVATE_BETA_ENABLED", "BETA_ADMIN_EMAILS", "BETA_ACCESS_CODES"]) {
      saved[key] = process.env[key];
    }
    process.env.PRIVATE_BETA_ENABLED = "true";
    process.env.BETA_ADMIN_EMAILS = "0xzaxcrypto@gmail.com,devpersonal007@gmail.com";
    process.env.BETA_ACCESS_CODES = "shared-invite-1";
  });
  afterAll(async () => {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await t?.drop();
  });
  beforeEach(() => {
    resetBetaAccessCacheForTests();
  });

  it("holds a fresh non-admin user and releases admins, granted users, and pre-gate mainnet wallets", async () => {
    await insertUser(t.db, "u-fresh", "fresh@example.com");
    await insertUser(t.db, "u-admin", "0xZaxCrypto@gmail.com");
    await insertUser(t.db, "u-grand", "grand@example.com");
    await t.db.insert(wallets).values({
      userId: "u-grand",
      networkMode: "mainnet",
      circleWalletId: "circle-grand",
      circleIdempotencyKey: crypto.randomUUID(),
      address: "0x" + "ab".repeat(20),
      blockchain: "BASE",
    });

    expect(await mainnetBetaGateRequired(t.db, { id: "u-fresh", email: "fresh@example.com" })).toBe(true);
    // Admin bypass matches case-insensitively and via the users-row email for id-only callers.
    expect(await mainnetBetaGateRequired(t.db, { id: "u-admin", email: "0xZaxCrypto@gmail.com" })).toBe(false);
    expect(await mainnetBetaGateRequired(t.db, { id: "u-admin" })).toBe(false);
    // The grandfather rule: a pre-gate mainnet wallet row passes with no grant at all, so no
    // existing user is ever locked out of mainnet funds they already hold.
    expect(await mainnetBetaGateRequired(t.db, { id: "u-grand", email: "grand@example.com" })).toBe(false);
  });

  it("a testnet-only wallet does not pass the mainnet gate", async () => {
    // Testnet rows exist precisely because the holder never unlocked mainnet: counting them
    // would make the whole gate meaningless, since testnet provisioning is open to everyone.
    await insertUser(t.db, "u-testnet-only", "tonly@example.com");
    await t.db.insert(wallets).values({
      userId: "u-testnet-only",
      networkMode: "testnet",
      circleWalletId: "circle-tonly",
      circleIdempotencyKey: crypto.randomUUID(),
      address: "0x" + "cd".repeat(20),
      blockchain: "ARC-TESTNET",
    });
    expect(await mainnetBetaGateRequired(t.db, { id: "u-testnet-only", email: "tonly@example.com" })).toBe(true);
  });

  it("is inert while the master switch is off", async () => {
    process.env.PRIVATE_BETA_ENABLED = "false";
    try {
      await insertUser(t.db, "u-open", "open@example.com");
      expect(await mainnetBetaGateRequired(t.db, { id: "u-open", email: "open@example.com" })).toBe(false);
    } finally {
      process.env.PRIVATE_BETA_ENABLED = "true";
    }
  });

  it("redeems an env code case-insensitively and persists the grant across reads", async () => {
    await insertUser(t.db, "u-env", "env@example.com");
    expect(await mainnetBetaGateRequired(t.db, { id: "u-env", email: "env@example.com" })).toBe(true);

    const result = await redeemBetaCode(t.db, { id: "u-env" }, "  SHARED-INVITE-1  ");
    expect(result).toEqual({ ok: true });

    resetBetaAccessCacheForTests();
    expect(await mainnetBetaGateRequired(t.db, { id: "u-env", email: "env@example.com" })).toBe(false);
    const [row] = await t.db.select().from(users).where(eq(users.id, "u-env"));
    expect(row.betaAccessGrantedAt).not.toBeNull();
    // Env codes are multi-use: a second user redeems the same one.
    await insertUser(t.db, "u-env-2", "env2@example.com");
    expect((await redeemBetaCode(t.db, { id: "u-env-2" }, "shared-invite-1")).ok).toBe(true);
  });

  it("spends a single-use DB code exactly once, even across users", async () => {
    await t.db.insert(betaAccessCodes).values({ code: "single-use-9", maxUses: 1 });
    await insertUser(t.db, "u-single-1", "s1@example.com");
    await insertUser(t.db, "u-single-2", "s2@example.com");

    expect((await redeemBetaCode(t.db, { id: "u-single-1" }, "Single-Use-9")).ok).toBe(true);
    expect((await redeemBetaCode(t.db, { id: "u-single-2" }, "single-use-9")).ok).toBe(false);
    const [code] = await t.db.select().from(betaAccessCodes).where(eq(betaAccessCodes.code, "single-use-9"));
    expect(code.usedCount).toBe(1);
    // The failed redemption must not have granted anything.
    const [second] = await t.db.select().from(users).where(eq(users.id, "u-single-2"));
    expect(second.betaAccessGrantedAt).toBeNull();
  });

  it("honors maxUses on multi-use DB codes and rejects expired ones", async () => {
    await t.db.insert(betaAccessCodes).values({ code: "multi-2", maxUses: 2 });
    await t.db.insert(betaAccessCodes).values({
      code: "expired-1",
      maxUses: 5,
      expiresAt: new Date(Date.now() - 60_000),
    });
    for (const id of ["u-m1", "u-m2", "u-m3", "u-x1"]) {
      await insertUser(t.db, id, `${id}@example.com`);
    }
    expect((await redeemBetaCode(t.db, { id: "u-m1" }, "multi-2")).ok).toBe(true);
    expect((await redeemBetaCode(t.db, { id: "u-m2" }, "multi-2")).ok).toBe(true);
    expect((await redeemBetaCode(t.db, { id: "u-m3" }, "multi-2")).ok).toBe(false);
    expect((await redeemBetaCode(t.db, { id: "u-x1" }, "expired-1")).ok).toBe(false);
  });

  it("matches DB codes case-insensitively even when stored mixed-case", async () => {
    // An admin typing Invite-Team-7 into the table must not lock out the holder of invite-team-7.
    await t.db.insert(betaAccessCodes).values({ code: "Invite-Team-7", maxUses: 1 });
    await insertUser(t.db, "u-mixed", "mixed@example.com");
    expect((await redeemBetaCode(t.db, { id: "u-mixed" }, "  INVITE-TEAM-7  ")).ok).toBe(true);
  });

  it("rejects invalid codes without touching the user row", async () => {
    await insertUser(t.db, "u-bad", "bad@example.com");
    expect((await redeemBetaCode(t.db, { id: "u-bad" }, "not-a-real-code")).ok).toBe(false);
    expect((await redeemBetaCode(t.db, { id: "u-bad" }, "")).ok).toBe(false);
    const [row] = await t.db.select().from(users).where(eq(users.id, "u-bad"));
    expect(row.betaAccessGrantedAt).toBeNull();
    expect(await mainnetBetaGateRequired(t.db, { id: "u-bad", email: "bad@example.com" })).toBe(true);
  });

  it("a single-use DB code cannot be overspent under concurrent redemption", async () => {
    await t.db.insert(betaAccessCodes).values({ code: "race-1", maxUses: 1 });
    const ids = ["u-r1", "u-r2", "u-r3", "u-r4", "u-r5", "u-r6"];
    for (const id of ids) await insertUser(t.db, id, `${id}@example.com`);
    const results = await Promise.all(ids.map((id) => redeemBetaCode(t.db, { id }, "race-1")));
    expect(results.filter((r) => r.ok).length).toBe(1);
    const [code] = await t.db.select().from(betaAccessCodes).where(eq(betaAccessCodes.code, "race-1"));
    expect(code.usedCount).toBe(1);
  });
});
