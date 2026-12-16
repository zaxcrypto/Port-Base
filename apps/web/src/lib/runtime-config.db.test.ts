import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { describeDb, freshDatabase } from "@/db/testing";
import { appRuntimeConfig, betaAccessCodes, users } from "@/db/schema";
import { mainnetBetaGateRequired, redeemBetaCode, resetBetaAccessCacheForTests } from "./beta-access";
import {
  getRuntimeConfig,
  resetRuntimeConfigCacheForTests,
  resolveRuntimeDefaultNetworkMode,
  writeRuntimeConfig,
} from "./runtime-config";
import { getSettings } from "./settings";

async function insertUser(database: Awaited<ReturnType<typeof freshDatabase>>["db"], id: string, email: string) {
  await database.insert(users).values({ id, name: id, email, emailVerified: true });
}

describeDb("runtime config", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    t = await freshDatabase();
    for (const key of ["PRIVATE_BETA_ENABLED", "BETA_ADMIN_EMAILS", "BETA_ACCESS_CODES", "NEXT_PUBLIC_DEFAULT_NETWORK_MODE"]) {
      saved[key] = process.env[key];
    }
    process.env.PRIVATE_BETA_ENABLED = "true";
    process.env.BETA_ADMIN_EMAILS = "admin@example.com";
    process.env.BETA_ACCESS_CODES = "";
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE = "";
  });
  afterAll(async () => {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await t?.drop();
  });
  beforeEach(async () => {
    resetBetaAccessCacheForTests();
    resetRuntimeConfigCacheForTests();
    await t.db.delete(appRuntimeConfig);
  });

  it("falls back to env resolution when no runtime row exists", async () => {
    const config = await getRuntimeConfig(t.db);
    expect(config.defaultNetworkMode).toBeNull();
    expect(config.mainnetAccessMode).toBeNull();
    expect(await resolveRuntimeDefaultNetworkMode(t.db)).toBe("testnet");
  });

  it("mainnetAccessMode public opens the mainnet gate with no grant, admin, or wallet", async () => {
    await insertUser(t.db, "u-open", "open@example.com");
    expect(await mainnetBetaGateRequired(t.db, { id: "u-open", email: "open@example.com" })).toBe(true);

    await writeRuntimeConfig(t.db, { mainnetAccessMode: "public" });
    expect(await mainnetBetaGateRequired(t.db, { id: "u-open", email: "open@example.com" })).toBe(false);
  });

  it("mainnetAccessMode private is authoritative even when the env master switch is off", async () => {
    // The DB value wins over the env in both directions: an admin who deliberately re-gates
    // mainnet from /admin must never be silently overridden by a stale deployment variable.
    process.env.PRIVATE_BETA_ENABLED = "false";
    try {
      await writeRuntimeConfig(t.db, { mainnetAccessMode: "private" });
      await insertUser(t.db, "u-regate", "regate@example.com");
      expect(await mainnetBetaGateRequired(t.db, { id: "u-regate", email: "regate@example.com" })).toBe(true);
    } finally {
      process.env.PRIVATE_BETA_ENABLED = "true";
    }
  });

  it("clearing mainnetAccessMode to null returns resolution to the env master switch", async () => {
    await insertUser(t.db, "u-clear", "clear@example.com");
    await writeRuntimeConfig(t.db, { mainnetAccessMode: "public" });
    expect(await mainnetBetaGateRequired(t.db, { id: "u-clear", email: "clear@example.com" })).toBe(false);
    await writeRuntimeConfig(t.db, { mainnetAccessMode: null });
    expect(await mainnetBetaGateRequired(t.db, { id: "u-clear", email: "clear@example.com" })).toBe(true);
  });

  it("runtime defaultNetworkMode governs what rowless new users resolve through getSettings", async () => {
    await insertUser(t.db, "u-new", "new@example.com");
    expect((await getSettings(t.db, "u-new")).selectedNetworkMode).toBe("testnet");

    await writeRuntimeConfig(t.db, { defaultNetworkMode: "mainnet" });
    expect((await getSettings(t.db, "u-new")).selectedNetworkMode).toBe("mainnet");

    await writeRuntimeConfig(t.db, { defaultNetworkMode: "testnet" });
    expect((await getSettings(t.db, "u-new")).selectedNetworkMode).toBe("testnet");
  });

  it("runtime defaultNetworkMode falls back to the exact lowercase env opt-in when unset", async () => {
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE = "mainnet";
    try {
      expect(await resolveRuntimeDefaultNetworkMode(t.db)).toBe("mainnet");
      // An explicit runtime value still wins over the env fallback.
      await writeRuntimeConfig(t.db, { defaultNetworkMode: "testnet" });
      expect(await resolveRuntimeDefaultNetworkMode(t.db)).toBe("testnet");
    } finally {
      process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE = "";
    }
  });

  it("writes invalidate the cache synchronously so enforcement flips take effect at once", async () => {
    await insertUser(t.db, "u-flip", "flip@example.com");
    expect(await mainnetBetaGateRequired(t.db, { id: "u-flip", email: "flip@example.com" })).toBe(true);
    // Two reads in a row hit the cache; the write in between must still be honored immediately.
    expect(await mainnetBetaGateRequired(t.db, { id: "u-flip", email: "flip@example.com" })).toBe(true);
    await writeRuntimeConfig(t.db, { mainnetAccessMode: "public" });
    expect(await mainnetBetaGateRequired(t.db, { id: "u-flip", email: "flip@example.com" })).toBe(false);
    await writeRuntimeConfig(t.db, { mainnetAccessMode: "private" });
    expect(await mainnetBetaGateRequired(t.db, { id: "u-flip", email: "flip@example.com" })).toBe(true);
  });

  it("the beta code lifecycle: create, redeem, revoke, and redemption refusal after revoke", async () => {
    await insertUser(t.db, "u-redeem", "redeem@example.com");
    // The admin create path inserts normalized; redemption accepts any casing.
    await t.db.insert(betaAccessCodes).values({ code: "fazer-testcode1", maxUses: 1 });
    const redeemed = await redeemBetaCode(t.db, { id: "u-redeem", email: "redeem@example.com" }, "  FAZER-TestCode1  ");
    expect(redeemed.ok).toBe(true);
    expect(await mainnetBetaGateRequired(t.db, { id: "u-redeem", email: "redeem@example.com" })).toBe(false);

    // A second user cannot redeem the spent single-use code.
    await insertUser(t.db, "u-redeem2", "redeem2@example.com");
    const spent = await redeemBetaCode(t.db, { id: "u-redeem2", email: "redeem2@example.com" }, "fazer-testcode1");
    expect(spent.ok).toBe(false);

    // After revocation, an otherwise valid unused code no longer redeems.
    await t.db.insert(betaAccessCodes).values({ code: "fazer-revokable", maxUses: 100 });
    await t.db.delete(betaAccessCodes);
    const revoked = await redeemBetaCode(t.db, { id: "u-redeem2", email: "redeem2@example.com" }, "fazer-revokable");
    expect(revoked.ok).toBe(false);
  });

  it("a public mainnet access mode never strands users who passed the private gate", async () => {
    // Grants are never revoked by the toggle: a granted user passes in private mode, and everyone
    // passes in public mode, so flipping back and forth can never lock a legitimate user out.
    await insertUser(t.db, "u-stable", "stable@example.com");
    await t.db.insert(betaAccessCodes).values({ code: "fazer-stable", maxUses: 1 });
    await redeemBetaCode(t.db, { id: "u-stable", email: "stable@example.com" }, "fazer-stable");
    await writeRuntimeConfig(t.db, { mainnetAccessMode: "public" });
    expect(await mainnetBetaGateRequired(t.db, { id: "u-stable", email: "stable@example.com" })).toBe(false);
    await writeRuntimeConfig(t.db, { mainnetAccessMode: "private" });
    expect(await mainnetBetaGateRequired(t.db, { id: "u-stable", email: "stable@example.com" })).toBe(false);
  });
});
