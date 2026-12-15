import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { describeDb, freshDatabase } from "@/db/testing";
import { clearWalletBalanceCacheForTests, getWalletBalanceSnapshot } from "./wallet-balance-cache";
import {
  deleteWalletLkgSnapshotsForUser,
  readWalletLkgSnapshot,
  resetWalletLkgTableReadyForTests,
  writeWalletLkgSnapshot,
} from "./wallet-lkg-store";

describeDb("wallet LKG store", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });
  beforeEach(() => {
    clearWalletBalanceCacheForTests();
    resetWalletLkgTableReadyForTests();
  });

  async function rawRow(userId: string, mode: string) {
    const raw = await t.db.execute(sql`
      SELECT balance, multichain_json FROM wallet_balance_snapshots
      WHERE user_id = ${userId} AND network_mode = ${mode} LIMIT 1
    `);
    const rows = (raw as unknown as { rows?: unknown[] }).rows ?? (raw as unknown as unknown[]);
    return (rows as { balance: string; multichain_json: Record<string, { usdc: number; gas: number }> }[])[0];
  }

  it("round-trips a multichain snapshot through Postgres with no in-memory help", async () => {
    await writeWalletLkgSnapshot(t.db, {
      userId: "u-lkg",
      mode: "testnet",
      walletAddress: "0xabc0000000000000000000000000000000000001",
      balance: "20.0",
      multichain: { arc: { usdc: 20, gas: 1 }, base: { usdc: 4, gas: 0.2 } },
      readAt: 1733000000000,
    });
    // Drop memory so the read must come from Postgres - the cold-instance path.
    clearWalletBalanceCacheForTests();
    const lkg = await readWalletLkgSnapshot(t.db, "u-lkg", "testnet", "0xabc0000000000000000000000000000000000001");
    expect(lkg).not.toBeNull();
    expect(lkg!.balance).toBe("20.0");
    expect(lkg!.multichain.arc).toEqual({ usdc: 20, gas: 1 });
    expect(lkg!.multichain.base).toEqual({ usdc: 4, gas: 0.2 });
  });

  it("never overwrites a rich multichain map with an empty balance-only write", async () => {
    await writeWalletLkgSnapshot(t.db, {
      userId: "u-lkg-preserve",
      mode: "testnet",
      walletAddress: "0xabc0000000000000000000000000000000000001",
      balance: "20.0",
      multichain: { arc: { usdc: 20, gas: 1 }, base: { usdc: 4, gas: 0.2 } },
    });
    // A REST /api/wallet read on a cold instance writes the fresh balance with no multichain
    // payload of its own: the persisted chain rows must survive that write intact.
    clearWalletBalanceCacheForTests();
    await writeWalletLkgSnapshot(t.db, {
      userId: "u-lkg-preserve",
      mode: "testnet",
      walletAddress: "0xabc0000000000000000000000000000000000001",
      balance: "21.5",
    });
    const row = await rawRow("u-lkg-preserve", "testnet");
    expect(row.balance).toBe("21.5");
    expect(row.multichain_json.base).toEqual({ usdc: 4, gas: 0.2 });
    expect(row.multichain_json.arc).toEqual({ usdc: 20, gas: 1 });
  });

  it("applies a genuinely richer multichain map over an older one", async () => {
    await writeWalletLkgSnapshot(t.db, {
      userId: "u-lkg-richer",
      mode: "testnet",
      walletAddress: "0xabc0000000000000000000000000000000000001",
      balance: "20.0",
      multichain: { arc: { usdc: 20, gas: 1 } },
    });
    clearWalletBalanceCacheForTests();
    await writeWalletLkgSnapshot(t.db, {
      userId: "u-lkg-richer",
      mode: "testnet",
      walletAddress: "0xabc0000000000000000000000000000000000001",
      balance: "20.0",
      multichain: { arc: { usdc: 20, gas: 1 }, base: { usdc: 4, gas: 0.2 } },
    });
    const row = await rawRow("u-lkg-richer", "testnet");
    expect(row.multichain_json.base).toEqual({ usdc: 4, gas: 0.2 });
  });

  it("deleteWalletLkgSnapshotsForUser removes the persisted rows", async () => {
    await writeWalletLkgSnapshot(t.db, {
      userId: "u-lkg-delete",
      mode: "testnet",
      walletAddress: "0xabc0000000000000000000000000000000000001",
      balance: "20.0",
      multichain: { arc: { usdc: 20, gas: 1 } },
    });
    clearWalletBalanceCacheForTests();
    await deleteWalletLkgSnapshotsForUser(t.db, "u-lkg-delete");
    const lkg = await readWalletLkgSnapshot(t.db, "u-lkg-delete", "testnet", "0xabc0000000000000000000000000000000000001");
    expect(lkg).toBeNull();
    // And no in-memory resurrection happened as a side effect.
    expect(getWalletBalanceSnapshot("u-lkg-delete", "testnet")).toBeNull();
  });
});
