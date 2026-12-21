import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { cryptoTransfers, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import {
  findCryptoTransfer,
  insertPendingCryptoTransfer,
  markCryptoTransferCompleted,
  markCryptoTransferFailed,
  runCryptoSend,
} from "./crypto-transfers";

describeDb("crypto transfers record", () => {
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
    await t.db
      .insert(wallets)
      .values({ userId: id, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address: `0x${n.toString(16).padStart(40, "0")}` });
    return id;
  }

  const base = (userId: string) => ({
    userId,
    idempotencyKey: randomUUID(),
    chain: "base",
    fromAddress: "0x1111111111111111111111111111111111111111",
    toAddress: "0x2222222222222222222222222222222222222222",
    amountUnits: 5_000_000n,
  });

  it("inserts a pending row then reports 'duplicate' for the same (user, key)", async () => {
    const userId = await account();
    const p = base(userId);
    const first = await insertPendingCryptoTransfer(t.db, p);
    expect(first).not.toBe("duplicate");
    if (first === "duplicate") return;
    expect(first.status).toBe("pending");
    expect(first.txHash).toBeNull();

    expect(await insertPendingCryptoTransfer(t.db, p)).toBe("duplicate");
    const found = await findCryptoTransfer(t.db, userId, p.idempotencyKey);
    expect(found?.id).toBe(first.id);
  });

  it("lets a different user reuse the same key", async () => {
    const [a, b] = [await account(), await account()];
    const key = randomUUID();
    const first = await insertPendingCryptoTransfer(t.db, { ...base(a), idempotencyKey: key });
    const second = await insertPendingCryptoTransfer(t.db, { ...base(b), idempotencyKey: key });
    expect(first).not.toBe("duplicate");
    expect(second).not.toBe("duplicate");
  });

  it("marks a row completed with its tx hash, or failed with a trimmed message", async () => {
    const userId = await account();
    const done = await insertPendingCryptoTransfer(t.db, base(userId));
    if (done === "duplicate") throw new Error("unexpected duplicate");
    await markCryptoTransferCompleted(t.db, done.id, `0x${"cd".repeat(32)}`);
    await markCryptoTransferFailed(t.db, done.id, "late failure");
    await markCryptoTransferCompleted(t.db, done.id, `0x${"ef".repeat(32)}`);
    expect((await findCryptoTransfer(t.db, userId, done.idempotencyKey))?.status).toBe("completed");
    expect((await findCryptoTransfer(t.db, userId, done.idempotencyKey))?.txHash).toBe(`0x${"cd".repeat(32)}`);

    const failed = await insertPendingCryptoTransfer(t.db, base(userId));
    if (failed === "duplicate") throw new Error("unexpected duplicate");
    await markCryptoTransferFailed(t.db, failed.id, `  ${"x".repeat(500)}  `);
    const row = await findCryptoTransfer(t.db, userId, failed.idempotencyKey);
    expect(row?.status).toBe("failed");
    expect(row?.errorMessage?.length).toBeLessThanOrEqual(200);
  });

  it("rejects a zero amount at the database", async () => {
    const userId = await account();
    await expect(
      insertPendingCryptoTransfer(t.db, { ...base(userId), amountUnits: 0n }),
    ).rejects.toThrow(/Failed query|amount_positive|check constraint/);
    // A failed attempt must not leave a row the dedupe would mistake for in-flight.
    const count = await t.db.select().from(cryptoTransfers);
    expect(count.every((r) => r.amountUnits > 0n)).toBe(true);
  });

  it("sends once for a retried key and replays the same tx hash", async () => {
    const userId = await account();
    const p = { ...base(userId), idempotencyKey: randomUUID() };
    const calls = { reserve: 0, release: 0, send: 0 };
    const deps = {
      reserve: async () => {
        calls.reserve++;
        return { ok: true as const, reserved: true, dayUtc: "2026-10-10" };
      },
      release: async () => {
        calls.release++;
      },
      send: async () => {
        calls.send++;
        return `0x${"ef".repeat(32)}`;
      },
    };

    const first = await runCryptoSend(t.db, p, deps);
    const second = await runCryptoSend(t.db, p, deps);
    expect(first).toEqual({ kind: "sent", txHash: `0x${"ef".repeat(32)}` });
    expect(second).toEqual({ kind: "replay", txHash: `0x${"ef".repeat(32)}`, feeMode: "sponsored", gasFeeUnits: 0n });
    expect(calls).toEqual({ reserve: 1, release: 0, send: 1 });
    for (const changed of [{ amountUnits: 1n }, { tokenSymbol: "ETH" }, { tokenDecimals: 18 },
      { chain: "arc" }, { toAddress: p.fromAddress }]) {
      expect(await runCryptoSend(t.db, { ...p, ...changed }, deps)).toEqual({ kind: "conflict" });
    }
    expect(calls).toEqual({ reserve: 1, release: 0, send: 1 });
  });

  it("submits once across concurrent mainnet requests and releases losing reservations", async () => {
    const p = { ...base(await account()), networkMode: "mainnet" as const };
    let reserved = 0;
    let submissions = 0;
    const results = await Promise.all(Array.from({ length: 8 }, () => runCryptoSend(t.db, p, {
      reserve: async () => {
        reserved++;
        return { ok: true, reserved: true, dayUtc: "2026-12-21" };
      },
      release: async () => { reserved--; },
      send: async () => { submissions++; return `0x${"ab".repeat(32)}`; },
    })));
    expect(results.filter((result) => result.kind === "sent")).toHaveLength(1);
    expect(submissions).toBe(1);
    expect(reserved).toBe(1);
    expect(await findCryptoTransfer(t.db, p.userId, p.idempotencyKey, "testnet")).toBeNull();
  });

  it("answers 'pending' for an in-flight key without reserving or sending", async () => {
    const userId = await account();
    const p = base(userId);
    const row = await insertPendingCryptoTransfer(t.db, p);
    if (row === "duplicate") throw new Error("unexpected duplicate");

    const calls = { reserve: 0, send: 0 };
    const outcome = await runCryptoSend(t.db, p, {
      reserve: async () => {
        calls.reserve++;
        return { ok: true, reserved: true, dayUtc: "2026-10-10" };
      },
      release: async () => {},
      send: async () => {
        calls.send++;
        return "0xhash";
      },
    });
    expect(outcome).toEqual({ kind: "pending" });
    expect(calls).toEqual({ reserve: 0, send: 0 });
  });

  it("marks the row failed and releases the reservation when the chain send throws", async () => {
    const userId = await account();
    const p = base(userId);
    const calls = { release: 0 };
    await expect(
      runCryptoSend(t.db, p, {
        reserve: async () => ({ ok: true as const, reserved: true, dayUtc: "2026-10-10" }),
        release: async () => {
          calls.release++;
        },
        send: async () => {
          throw new Error("Circle blew up");
        },
      }),
    ).rejects.toThrow("Circle blew up");
    expect(calls.release).toBe(1);
    const row = await findCryptoTransfer(t.db, userId, p.idempotencyKey);
    expect(row?.status).toBe("failed");
    expect(row?.errorMessage).toBe("Circle blew up");
  });

  it("never inserts or sends when the spend check denies", async () => {
    const userId = await account();
    const p = base(userId);
    const outcome = await runCryptoSend(t.db, p, {
      reserve: async () => ({
        ok: false as const,
        reason: "over_daily_limit" as const,
        dailyLimit: 1n,
        spentToday: 1n,
      }),
      release: async () => {
        throw new Error("must not release");
      },
      send: async () => {
        throw new Error("must not send");
      },
    });
    expect(outcome.kind).toBe("denied");
    expect(await findCryptoTransfer(t.db, userId, p.idempotencyKey)).toBeNull();
  });
});
