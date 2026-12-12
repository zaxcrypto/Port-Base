import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { bridgeTransfers, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { eq } from "drizzle-orm";
import {
  findBridgeTransferByKey,
  insertPendingBridgeBurn,
  MAX_MINT_ATTEMPTS,
  mintRetryDelayMs,
  recordMintAttemptError,
  reservedRelayerGasWei,
} from "./bridge-policy";

describeDb("bridge transfer idempotency", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  let n = 0;
  async function account() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: `u${++n}`, email: `${id}@example.com` });
    await t.db.insert(wallets).values({
      userId: id,
      circleWalletId: randomUUID(),
      circleIdempotencyKey: randomUUID(),
      address: `0x${n.toString(16).padStart(40, "0")}`,
    });
    return id;
  }

  const base = (userId: string) => ({
    userId,
    idempotencyKey: randomUUID(),
    burnTxHash: `pending:${randomUUID()}`,
    sourceChain: "base" as const,
    destChain: "arc" as const,
    amountUnits: 5_000_000n,
    recipient: "0x1111111111111111111111111111111111111111",
    isManualClaim: false,
    reservedGasWei: 1_000_000n,
  });

  it("inserts a pending row then reports 'duplicate' for the same (user, key)", async () => {
    const userId = await account();
    const p = base(userId);
    const first = await insertPendingBridgeBurn(t.db, p);
    expect(first).not.toBe("duplicate");
    if (first === "duplicate") return;
    expect(first.status).toBe("burned");
    expect(first.reservedGasWei).toBe(1_000_000n);

    expect(await insertPendingBridgeBurn(t.db, p)).toBe("duplicate");
    const found = await findBridgeTransferByKey(t.db, userId, p.idempotencyKey);
    expect(found?.burnTxHash).toBe(p.burnTxHash);
  });

  it("lets a different user reuse the same key", async () => {
    const [a, b] = [await account(), await account()];
    const key = randomUUID();
    const first = await insertPendingBridgeBurn(t.db, { ...base(a), idempotencyKey: key });
    const second = await insertPendingBridgeBurn(t.db, { ...base(b), idempotencyKey: key });
    expect(first).not.toBe("duplicate");
    expect(second).not.toBe("duplicate");
  });

  it("counts in-flight auto-mint reservations only", async () => {
    const userId = await account();
    await insertPendingBridgeBurn(t.db, { ...base(userId), destChain: "polygon", reservedGasWei: 3n });
    await insertPendingBridgeBurn(t.db, {
      ...base(userId),
      destChain: "polygon",
      reservedGasWei: 5n,
      isManualClaim: true,
    });
    await insertPendingBridgeBurn(t.db, { ...base(userId), destChain: "unichain", reservedGasWei: 7n });

    // 3n auto + 7n on another chain; manual rows never reserve.
    expect(await reservedRelayerGasWei("polygon", t.db)).toBe(3n);
    expect(await reservedRelayerGasWei("unichain", t.db)).toBe(7n);
  });

  it("backs off mint attempts and fails the transfer after the cap", async () => {
    const userId = await account();
    const inserted = await insertPendingBridgeBurn(t.db, base(userId));
    if (inserted === "duplicate") throw new Error("unexpected duplicate");
    await t.db
      .update(bridgeTransfers)
      .set({ burnTxHash: `0x${"ab".repeat(32)}` })
      .where(eq(bridgeTransfers.burnTxHash, inserted.burnTxHash));

    const row = (await findBridgeTransferByKey(t.db, userId, inserted.idempotencyKey!))!;

    await recordMintAttemptError(row, "rpc timeout", t.db);
    const after1 = (await findBridgeTransferByKey(t.db, userId, inserted.idempotencyKey!))!;
    expect(after1.status).toBe("burned");
    expect(after1.mintAttempts).toBe(1);
    expect(after1.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    expect(after1.nextAttemptAt!.getTime() - Date.now()).toBeLessThanOrEqual(
      mintRetryDelayMs(1) + 5_000,
    );
    // Infra errors (RPC/DB/HTTP) are never stored raw, the user sees a friendly string.
    expect(after1.errorMessage).toBe("Temporary error, retrying automatically");

    await t.db
      .update(bridgeTransfers)
      .set({ mintAttempts: MAX_MINT_ATTEMPTS - 1 })
      .where(eq(bridgeTransfers.burnTxHash, after1.burnTxHash));
    const nearCap = (await findBridgeTransferByKey(t.db, userId, inserted.idempotencyKey!))!;
    await recordMintAttemptError(nearCap, "still failing", t.db);
    const done = (await findBridgeTransferByKey(t.db, userId, inserted.idempotencyKey!))!;
    expect(done.status).toBe("failed");
    expect(done.errorMessage).toContain("still failing");
  });
});
