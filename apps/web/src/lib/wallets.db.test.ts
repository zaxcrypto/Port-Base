import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { walletResponse } from "./api/contract";
import { ensureWallet, LegacyScaWalletError, walletIdempotencyKey, walletResponseFor, type UsdcReader, type WalletProvider } from "./wallets";

/** A fake Circle that behaves like the real API: the same idempotency key always returns the same wallet. */
function fakeCircle(opts: { existing?: Record<string, { id: string; address: string }>; fail?: boolean; address?: string } = {}) {
  const byKey = new Map<string, { id: string; address: string }>();
  const calls = { create: 0, find: 0 };
  const provider: WalletProvider = {
    async findUserWallet(userId) {
      calls.find++;
      return opts.existing?.[userId] ?? null;
    },
    async createUserWallet(_userId, idempotencyKey) {
      calls.create++;
      await new Promise((r) => setTimeout(r, 5));
      if (opts.fail) throw new Error("Circle is down");
      let w = byKey.get(idempotencyKey);
      if (!w) {
        w = { id: randomUUID(), address: opts.address ?? `0x${randomUUID().replaceAll("-", "").padEnd(40, "a").toUpperCase()}` };
        byKey.set(idempotencyKey, w);
      }
      return w;
    },
  };
  return { provider, calls, created: byKey };
}

describeDb("ensureWallet", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function user() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "T", email: `${id}@example.com` });
    return id;
  }

  it("creates the wallet once and stores the address in lowercase", async () => {
    const userId = await user();
    const circle = fakeCircle();
    const w = await ensureWallet(t.db, userId, circle.provider);
    expect(w.address).toMatch(/^0x[0-9a-f]{40}$/);
    const rows = await t.db.select().from(wallets).where(eq(wallets.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ circleWalletId: w.circleWalletId, address: w.address, circleIdempotencyKey: walletIdempotencyKey(userId) });
  });

  it("returns the stored wallet without calling Circle again", async () => {
    const userId = await user();
    const circle = fakeCircle();
    const first = await ensureWallet(t.db, userId, circle.provider);
    const again = await ensureWallet(t.db, userId, circle.provider);
    expect(again).toEqual(first);
    expect(circle.calls.create).toBe(1);
  });

  it("gives a user exactly one wallet when sign-ins race", async () => {
    const userId = await user();
    const circle = fakeCircle();
    const results = await Promise.all(Array.from({ length: 6 }, () => ensureWallet(t.db, userId, circle.provider)));
    expect(new Set(results.map((r) => r.circleWalletId)).size).toBe(1);
    expect(circle.created.size).toBe(1);
    expect(await t.db.select().from(wallets).where(eq(wallets.userId, userId))).toHaveLength(1);
  });

  it("adopts a wallet Circle already made for this user, instead of creating a second one", async () => {
    const userId = await user();
    const orphan = { id: "circle-orphan", address: `0x${"cd".repeat(20)}`, accountType: "EOA" };
    const circle = fakeCircle({ existing: { [userId]: orphan } });
    const w = await ensureWallet(t.db, userId, circle.provider);
    expect(w).toMatchObject({ circleWalletId: "circle-orphan", address: orphan.address });
    expect(circle.calls.create).toBe(0);
  });

  it("refuses a non-EOA wallet returned by Circle", async () => {
    const userId = await user();
    const orphan = { id: "circle-sca", address: `0x${"cd".repeat(20)}`, accountType: "SCA" };
    await expect(ensureWallet(t.db, userId, fakeCircle({ existing: { [userId]: orphan } }).provider))
      .rejects.toBeInstanceOf(LegacyScaWalletError);
    expect(await t.db.select().from(wallets).where(eq(wallets.userId, userId))).toHaveLength(0);
  });

  it("refuses a stored wallet when the provider reports a non-EOA account", async () => {
    const userId = await user();
    const circle = fakeCircle();
    const stored = await ensureWallet(t.db, userId, circle.provider);
    const provider: WalletProvider = {
      ...circle.provider,
      async validateStoredWallet(wallet) {
        expect(wallet).toEqual(stored);
        throw new LegacyScaWalletError();
      },
    };
    await expect(ensureWallet(t.db, userId, provider)).rejects.toBeInstanceOf(LegacyScaWalletError);
  });

  it("stores nothing when Circle fails", async () => {
    const userId = await user();
    await expect(ensureWallet(t.db, userId, fakeCircle({ fail: true }).provider)).rejects.toThrow(/wallet service/);
    expect(await t.db.select().from(wallets).where(eq(wallets.userId, userId))).toHaveLength(0);
  });

  it("refuses a malformed address from Circle", async () => {
    const userId = await user();
    await expect(ensureWallet(t.db, userId, fakeCircle({ address: "0x1234" }).provider)).rejects.toThrow(/address/);
    expect(await t.db.select().from(wallets).where(eq(wallets.userId, userId))).toHaveLength(0);
  });

  const chain = (decimals: number, balance: bigint): UsdcReader => ({
    async readContract({ functionName }) {
      return functionName === "decimals" ? decimals : balance;
    },
  });

  it("builds the /api/wallet body from the stored wallet and the on-chain balance", async () => {
    const userId = await user();
    const body = await walletResponseFor(t.db, userId, fakeCircle().provider, chain(6, 42_000_001n));
    expect(walletResponse.parse(body).wallet).toMatchObject({ blockchain: "BASE", balance: "42.000001" });
  });

  it("shows no balance at all if USDC's decimals are not 6", async () => {
    const userId = await user();
    await expect(walletResponseFor(t.db, userId, fakeCircle().provider, chain(18, 1n))).rejects.toThrow(/decimals/);
  });
});
