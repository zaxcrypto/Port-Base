import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";

const multicallMock = vi.fn();
const notifySafeMock = vi.fn(async (...args: unknown[]) => {
  void args;
});
const notifySenderRefundedMock = vi.fn(async (...args: unknown[]) => {
  void args;
});

vi.mock("@/lib/chain", () => ({
  chain: { id: 5042002, name: "Arc Testnet" },
  chainForMode: () => ({ id: 5042002, name: "Arc Testnet" }),
  formatUsdcCommas: (u: bigint) => (Number(u) / 1e6).toFixed(2),
  publicClient: () => ({ multicall: multicallMock }),
  publicClientForMode: () => ({ multicall: multicallMock }),
}));

vi.mock("@/lib/env", () => ({
  escrowEnv: () => ({
    ESCROW_ADDRESS: "0x1111111111111111111111111111111111111111",
  }),
}));

vi.mock("@/lib/log", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

vi.mock("@/lib/notifications", () => ({
  notifySafe: (...args: unknown[]) => notifySafeMock(...args),
}));

vi.mock("@/lib/telegram-claim", () => ({
  notifySenderRefunded: (...args: unknown[]) => notifySenderRefundedMock(...args),
}));

import { loadRefunds, REFUNDED_HISTORY_CAP } from "./refunds";

const ESCROW = "0x1111111111111111111111111111111111111111" as Address;
const SENDER = "0x2222222222222222222222222222222222222222" as Address;
const escrows = { escrow: ESCROW };

function heldRow(over: Record<string, unknown> = {}) {
  return {
    id: "pay_1",
    senderUserId: "user_1",
    route: "escrow",
    status: "held",
    amountUnits: 6_090_000_000n,
    feeUnits: 48_000_000n,
    recipientPlatform: "x",
    recipientAccountId: "123",
    recipientHandle: "alice",
    escrowAddress: ESCROW,
    escrowDepositId: 7n,
    expiresAt: new Date(Date.now() - 5 * 60_000),
    txHash: "0xdep",
    refundTxHash: null,
    refundCircleTxId: null,
    createdAt: new Date(Date.now() - 24 * 3600_000),
    updatedAt: new Date(Date.now() - 60_000),
    ...over,
  };
}

const refundedRow = (id: string, over: Record<string, unknown> = {}) =>
  heldRow({ id, status: "refunded", refundTxHash: `0xtx-${id}`, ...over });

/**
 * Fake drizzle client - select() calls resolve in the order loadRefunds issues them:
 * 1) held rows  2) refunded rows  3) refunded COUNT  4) identities→profiles lookup.
 * Every chain node is awaitable so all query shapes resolve.
 */
function fakeDb(selectResults: unknown[][]) {
  const queue = [...selectResults];
  const select = vi.fn(() => {
    const result = queue.shift() ?? [];
    const chain: Record<string, unknown> = {};
    for (const k of ["from", "where", "innerJoin", "orderBy", "groupBy"]) {
      chain[k] = () => chain;
    }
    chain.limit = () => chain;
    chain.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(onF, onR);
    return chain;
  });
  const where = vi.fn(async () => {});
  const set = vi.fn(() => ({ where }));
  const update = vi.fn(() => ({ set }));
  return { select, update, set, where };
}

const deposit = (status: number, refundAtSec: number) => ({
  status: "success" as const,
  result: { sender: SENDER, createdAt: 0n, status, token: "0x0", refundAt: BigInt(refundAtSec), amount: 0n, fee: 0n, recipient: "0x0" },
});

const past = () => Math.floor(Date.now() / 1000) - 3600;
const future = () => Math.floor(Date.now() / 1000) + 3 * 24 * 3600;

describe("loadRefunds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("buckets ready/waiting/refunded and reports accurate unfiltered summary", async () => {
    const rows = [
      heldRow({ id: "pay_ready" }),
      heldRow({ id: "pay_pending", expiresAt: new Date((future() - 60) * 1000) }),
    ];
    multicallMock.mockResolvedValueOnce([deposit(1, past()), deposit(1, future())]);
    const db = fakeDb([rows, [refundedRow("pay_refunded")], [{ count: 1 }], []]);

    const res = await loadRefunds(db as never, "user_1", { escrows, status: "all" });

    const byId = Object.fromEntries(res.items.map((i) => [i.id, i]));
    expect(byId.pay_ready.bucket).toBe("ready");
    expect(byId.pay_pending.bucket).toBe("waiting");
    expect(byId.pay_refunded.bucket).toBe("refunded");
    expect(res.summary).toMatchObject({
      readyCount: 1,
      waitingCount: 1,
      refundedCount: 1,
      allCount: 3,
      readyTotalUsdc: "6042.00",
      waitingTotalUsdc: "6042.00",
    });
    expect(res.readyItems.map((r) => r.id)).toEqual(["pay_ready"]);
    // One multicall covered both held rows; no per-row RPC calls.
    expect(multicallMock).toHaveBeenCalledTimes(1);
    expect(res.readyItems[0].senderAddress).toBe(SENDER);
    expect(res.readyItems[0].depositId).toBe("7");
  });

  it("auto status picks ready when any exist, else all", async () => {
    multicallMock.mockResolvedValueOnce([deposit(1, past())]);
    let res = await loadRefunds(fakeDb([[heldRow()], [], [{ count: 0 }], []]) as never, "user_1", { escrows });
    expect(res.appliedStatus).toBe("ready");

    res = await loadRefunds(fakeDb([[], [refundedRow("pay_r")], [{ count: 1 }], []]) as never, "user_1", { escrows });
    expect(res.appliedStatus).toBe("all");
  });

  it("self-heals a stale held row when the chain reports Refunded and shows it as refunded", async () => {
    // The refunded SELECT runs after healing, so the freshly settled row comes back
    // in the refunded window - mimic that post-heal read with an already-refunded row.
    const db = fakeDb([[heldRow()], [refundedRow("pay_1")], [{ count: 1 }], []]);
    multicallMock.mockResolvedValueOnce([deposit(3, past())]);

    const res = await loadRefunds(db as never, "user_1", { escrows, status: "all" });

    expect(res.readyItems).toEqual([]);
    expect(res.summary.refundedCount).toBe(1);
    expect(res.items.map((i) => i.bucket)).toEqual(["refunded"]);
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(db.set).toHaveBeenCalledWith({ status: "refunded" });
    expect(notifySenderRefundedMock).toHaveBeenCalledTimes(1);
  });

  it("self-heals a stale held row when the chain reports Claimed and drops it from refunds", async () => {
    const db = fakeDb([[heldRow()], [], [{ count: 0 }], []]);
    multicallMock.mockResolvedValueOnce([deposit(2, past())]);

    const res = await loadRefunds(db as never, "user_1", { escrows, status: "all" });

    expect(res.items).toEqual([]);
    expect(res.summary).toMatchObject({ readyCount: 0, waitingCount: 0, refundedCount: 0 });
    expect(db.set).toHaveBeenCalledWith({ status: "claimed" });
  });

  it("treats the 60s margin: a deposit whose window opened <60s ago is still waiting", async () => {
    const justOpened = Math.floor(Date.now() / 1000) - 30; // refundAt 30s ago < 60s margin
    const db = fakeDb([[heldRow()], [], [{ count: 0 }], []]);
    multicallMock.mockResolvedValueOnce([deposit(1, justOpened)]);

    const res = await loadRefunds(db as never, "user_1", { escrows, status: "all" });

    expect(res.readyItems).toEqual([]);
    expect(res.items.map((i) => i.bucket)).toEqual(["waiting"]);
  });

  it("never marks a row ready when on-chain verification fails (RPC trouble → waiting)", async () => {
    const db = fakeDb([[heldRow()], [], [{ count: 0 }], []]);
    multicallMock.mockRejectedValueOnce(new Error("fetch failed"));

    const res = await loadRefunds(db as never, "user_1", { escrows, status: "all" });

    expect(res.readyItems).toEqual([]);
    expect(res.items.map((i) => i.bucket)).toEqual(["waiting"]);
    expect(db.update).not.toHaveBeenCalled();
  });

  it("skips the multicall entirely when nothing is held", async () => {
    const db = fakeDb([[], [refundedRow("pay_1")], [{ count: 1 }], []]);
    const res = await loadRefunds(db as never, "user_1", { escrows, status: "refunded" });
    expect(multicallMock).not.toHaveBeenCalled();
    expect(res.items).toHaveLength(1);
    expect(res.items[0].refundTxHash).toBe("0xtx-pay_1");
    expect(res.items[0].bucket).toBe("refunded");
  });

  it("resolves the recipient's Fazer username from linked identities", async () => {
    const db = fakeDb([
      [heldRow()],
      [],
      [{ count: 0 }],
      [{ platform: "x", accountId: "123", username: "alice_fazer" }],
    ]);
    multicallMock.mockResolvedValueOnce([deposit(1, past())]);

    const res = await loadRefunds(db as never, "user_1", { escrows });
    expect(res.readyItems[0].fazerUsername).toBe("alice_fazer");
  });

  /* ---------------- pagination ---------------- */

  it("paginates refunded history 10-by-10 with hasMore/nextOffset", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => refundedRow(`r_${i}`));
    let db = fakeDb([[], rows.slice(0, 100), [{ count: 25 }], []]);
    let res = await loadRefunds(db as never, "user_1", { escrows, status: "refunded", limit: 10, offset: 0 });
    expect(res.items).toHaveLength(10);
    expect(res.pagination).toEqual({ hasMore: true, nextOffset: 10 });

    db = fakeDb([[], rows.slice(0, 100), [{ count: 25 }], []]);
    res = await loadRefunds(db as never, "user_1", { escrows, status: "refunded", limit: 10, offset: 20 });
    expect(res.items).toHaveLength(5);
    expect(res.pagination).toEqual({ hasMore: false, nextOffset: 25 });
  });

  it("clamps limit to the max page size", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => refundedRow(`r_${i}`));
    const db = fakeDb([[], rows, [{ count: 25 }], []]);
    const res = await loadRefunds(db as never, "user_1", { escrows, status: "refunded", limit: 50 });
    expect(res.items).toHaveLength(20); // 50 clamps to REFUNDS_MAX_LIMIT (20)
  });

  /* ---------------- 100-item rolling cap ---------------- */

  it("caps refunded history at the newest 100 while ready/waiting are never capped", async () => {
    expect(REFUNDED_HISTORY_CAP).toBe(100);
    const refunded = Array.from({ length: 100 }, (_, i) => refundedRow(`r_${i}`));
    const held = [
      heldRow({ id: "pay_ready" }),
      heldRow({ id: "pay_wait", expiresAt: new Date((future() - 60) * 1000) }),
    ];
    multicallMock.mockResolvedValueOnce([deposit(1, past()), deposit(1, future())]);
    // 105 refunded rows exist (count says 105) but only the newest 100 come back.
    const db = fakeDb([held, refunded, [{ count: 105 }], []]);

    const res = await loadRefunds(db as never, "user_1", { escrows, status: "all", limit: 20 });

    expect(res.summary.refundedCount).toBe(100); // capped, not 105
    expect(res.summary.readyCount).toBe(1); // ready never dropped
    expect(res.summary.waitingCount).toBe(1); // waiting never dropped
    expect(res.summary.allCount).toBe(102);
    // The window itself holds at most 100 rows → paging through it stays finite.
    expect(res.items).toHaveLength(20);
  });

  /* ---------------- server-side q + platforms on held rows ---------------- */

  it("filters held rows by q (handle / account id / claim code / deposit id)", async () => {
    const rows = [
      heldRow({ id: "p_a", recipientHandle: "alice" }),
      heldRow({ id: "p_b", recipientHandle: "bob", recipientAccountId: "999" }),
    ];
    multicallMock.mockResolvedValueOnce([deposit(1, past()), deposit(1, past())]);
    let db = fakeDb([rows, [], [{ count: 0 }], []]);
    let res = await loadRefunds(db as never, "user_1", { escrows, status: "ready", q: "alice" });
    expect(res.items.map((i) => i.id)).toEqual(["p_a"]);

    multicallMock.mockResolvedValueOnce([deposit(1, past()), deposit(1, past())]);
    db = fakeDb([rows.map((r) => ({ ...r })), [], [{ count: 0 }], []]);
    res = await loadRefunds(db as never, "user_1", { escrows, status: "ready", q: "999" });
    expect(res.items.map((i) => i.id)).toEqual(["p_b"]);
  });

  it("filters held rows by selected platforms", async () => {
    const rows = [
      heldRow({ id: "p_x", recipientPlatform: "x" }),
      heldRow({ id: "p_tg", recipientPlatform: "telegram", recipientAccountId: "42" }),
    ];
    multicallMock.mockResolvedValueOnce([deposit(1, past()), deposit(1, past())]);
    const db = fakeDb([rows, [], [{ count: 0 }], []]);

    const res = await loadRefunds(db as never, "user_1", { escrows, status: "ready", platforms: ["telegram"] });
    expect(res.items.map((i) => i.id)).toEqual(["p_tg"]);
  });
});
