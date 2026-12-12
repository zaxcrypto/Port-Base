import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { encodeEventTopics, encodeAbiParameters, type Address, type Hex } from "viem";
import { afterAll, beforeAll, expect, it } from "vitest";
import { identities, payments, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { storePassword } from "./approval-password";
import { escrowAbi } from "./escrow";
import { createPayment, MAX_SUBMIT_ATTEMPTS, processPayment, type PaymentDeps, type PaymentRail } from "./payments";
import { runPaymentWorker, syncPayment, type ChainLog, type TrackingDeps } from "./tracking";

const ESCROW = "0x00000000000000000000000000000000000e5c20" as Address;
const OTHER_CONTRACT = "0x0000000000000000000000000000000000000bad" as Address;
const HASH = `0x${"77".repeat(32)}` as Hex;
const BLOCK_TIME = new Date("2026-10-10T07:00:00.000Z");
// Every payment a sender initiates authenticates, so test senders carry this password to approve with.
const SENDER_PW = "sender-approval-phrase";

describeDb("payment tracking", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
    // createPayment reaches authEnv() down the claim/session chain; provision exactly what
    // production always has. Intentional divergence from the fork (its copy fails on its own env validation).
    process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "test-secret-test-secret-test-secret";
    process.env.BETTER_AUTH_URL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
    process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? "test-google-client-id";
    process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET ?? "test-google-client-secret";
  });
  afterAll(async () => {
    await t?.drop();
  });

  let n = 5000;
  async function account(xUserId?: string) {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "T", email: `${id}@example.com` });
    await storePassword(t.db, { userId: id, password: SENDER_PW });
    const address = `0x${(n++).toString(16).padStart(40, "0")}` as Address;
    await t.db.insert(wallets).values({ userId: id, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address });
    if (xUserId) await t.db.insert(identities).values({ userId: id, platform: "x", accountId: xUserId, username: `u${xUserId}` });
    return { id, address };
  }

  const sendDeps = (xUserId: string): PaymentDeps => ({
    escrow: ESCROW,
    lookup: async (_platform, handle) => ({ ok: true, user: { handle, userId: xUserId, name: handle, avatarUrl: null } }),
    balanceOf: async () => 1_000_000_000n,
    site: "http://localhost:3000",
    claimSecret: "claim-link-secret-for-tests-0123456789",
    rp: { rpId: "localhost", origin: "http://localhost:3000" },
  });

  const okRail: PaymentRail = { pay: async () => `circle-${randomUUID()}`, deposit: async () => `circle-${randomUUID()}` };

  /** A submitted payment: recorded, then handed to Circle. */
  async function submitted(kind: "direct" | "escrow") {
    const sender = await account();
    const xUserId = String(n++);
    const recipient = kind === "direct" ? await account(xUserId) : null;
    const res = await createPayment(t.db, sendDeps(xUserId), { senderId: sender.id, platform: "x", handle: "someone", totalUnits: 5_000_000n, idempotencyKey: randomUUID(), refundDays: 7, replyClaim: false, password: SENDER_PW });
    if (!res.ok) throw new Error(res.reason);
    await processPayment(t.db, res.payment.id, okRail);
    const [row] = await t.db.select().from(payments).where(eq(payments.id, res.payment.id));
    return { row, sender, recipient };
  }

  /** A week after the block, the refund time every test payment here asks for. */
  const WEEK_AFTER_BLOCK = BigInt(BLOCK_TIME.getTime() / 1000 + 7 * 24 * 60 * 60);

  function depositedLog(p: { depositId: bigint; sender: Address; amount: bigint; fee: bigint; recipient: Hex; token: Address; refundAt?: bigint; address?: Address }): ChainLog {
    return {
      address: p.address ?? ESCROW,
      topics: encodeEventTopics({ abi: escrowAbi, eventName: "Deposited", args: { depositId: p.depositId, sender: p.sender, token: p.token } }) as Hex[],
      data: encodeAbiParameters(
        [{ type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }],
        [p.amount, p.fee, p.recipient, p.refundAt ?? WEEK_AFTER_BLOCK],
      ),
    };
  }

  function paidLog(p: { sender: Address; to: Address; amount: bigint; fee: bigint; token: Address }): ChainLog {
    return {
      address: ESCROW,
      topics: encodeEventTopics({ abi: escrowAbi, eventName: "Paid", args: { sender: p.sender, to: p.to, token: p.token } }) as Hex[],
      data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [p.amount, p.fee]),
    };
  }

  function deps(over: { state?: string; txHash?: Hex; errorReason?: string; status?: "success" | "reverted"; logs?: ChainLog[]; noReceipt?: boolean } = {}): TrackingDeps {
    return {
      escrow: ESCROW,
      circleTx: async () => ({ state: over.state ?? "COMPLETE", txHash: over.txHash ?? HASH, errorReason: over.errorReason }),
      receipt: async () => (over.noReceipt ? null : { status: over.status ?? "success", logs: over.logs ?? [], blockNumber: 100n }),
      blockTime: async () => BLOCK_TIME,
    };
  }

  const reload = async (id: string) => (await t.db.select().from(payments).where(eq(payments.id, id)))[0];

  it("marks an escrow payment held once its Deposited event matches, with the on-chain deposit ID and expiry", async () => {
    const { row, sender } = await submitted("escrow");
    const log = depositedLog({ depositId: 42n, sender: sender.address, amount: row.amountUnits - row.feeUnits, fee: row.feeUnits, recipient: row.escrowRecipientKey as Hex, token: row.tokenAddress as Address });
    await syncPayment(t.db, row.id, deps({ logs: [log] }));
    const after = await reload(row.id);
    expect(after).toMatchObject({ status: "held", escrowDepositId: 42n, txHash: HASH });
    expect(after.expiresAt?.getTime()).toBe(Number(WEEK_AFTER_BLOCK) * 1000);
  });

  it("does not accept a deposit whose refund time isn't the one the payment asked for", async () => {
    const { row, sender } = await submitted("escrow");
    const log = depositedLog({
      depositId: 43n,
      sender: sender.address,
      amount: row.amountUnits - row.feeUnits,
      fee: row.feeUnits,
      recipient: row.escrowRecipientKey as Hex,
      token: row.tokenAddress as Address,
      refundAt: WEEK_AFTER_BLOCK + 24n * 60n * 60n,
    });
    await syncPayment(t.db, row.id, deps({ logs: [log] }));
    expect(await reload(row.id)).toMatchObject({ status: "pending", escrowDepositId: null });
  });

  it("marks a direct payment completed once its Paid event matches", async () => {
    const { row, sender, recipient } = await submitted("direct");
    const log = paidLog({ sender: sender.address, to: recipient!.address, amount: row.amountUnits - row.feeUnits, fee: row.feeUnits, token: row.tokenAddress as Address });
    await syncPayment(t.db, row.id, deps({ logs: [log] }));
    expect(await reload(row.id)).toMatchObject({ status: "completed", txHash: HASH });
  });

  it("leaves a payment pending while Circle is still working on it", async () => {
    const { row } = await submitted("escrow");
    for (const state of ["INITIATED", "QUEUED", "SENT", "CLEARED", "STUCK"]) {
      await syncPayment(t.db, row.id, deps({ state }));
      expect((await reload(row.id)).status, state).toBe("pending");
    }
  });

  it("waits for Circle to confirm, even if a matching receipt is already visible", async () => {
    const { row, sender } = await submitted("escrow");
    const log = depositedLog({ depositId: 11n, sender: sender.address, amount: row.amountUnits - row.feeUnits, fee: row.feeUnits, recipient: row.escrowRecipientKey as Hex, token: row.tokenAddress as Address });
    await syncPayment(t.db, row.id, deps({ state: "SENT", logs: [log] }));
    expect(await reload(row.id)).toMatchObject({ status: "pending", escrowDepositId: null });
    await syncPayment(t.db, row.id, deps({ state: "CONFIRMED", logs: [log] }));
    expect((await reload(row.id)).status).toBe("held");
  });

  it("waits when Circle reports success but the receipt is not visible yet", async () => {
    const { row } = await submitted("escrow");
    await syncPayment(t.db, row.id, deps({ noReceipt: true }));
    expect((await reload(row.id)).status).toBe("pending");
  });

  it("marks the payment failed when Circle fails, denies or cancels it", async () => {
    for (const state of ["FAILED", "DENIED", "CANCELLED"]) {
      const { row } = await submitted("escrow");
      await syncPayment(t.db, row.id, deps({ state, errorReason: "INSUFFICIENT_NATIVE_TOKEN" }));
      expect(await reload(row.id), state).toMatchObject({ status: "failed", failureReason: `Circle ${state}: INSUFFICIENT_NATIVE_TOKEN` });
    }
  });

  it("marks the payment failed when the transaction reverted on-chain", async () => {
    const { row } = await submitted("escrow");
    await syncPayment(t.db, row.id, deps({ status: "reverted" }));
    expect(await reload(row.id)).toMatchObject({ status: "failed", failureReason: "Transaction reverted on-chain" });
  });

  it("never trusts an event that does not match the payment: wrong amount, fee, recipient, sender or contract", async () => {
    const { row, sender } = await submitted("escrow");
    const good = { depositId: 7n, sender: sender.address, amount: row.amountUnits - row.feeUnits, fee: row.feeUnits, recipient: row.escrowRecipientKey as Hex, token: row.tokenAddress as Address };
    const bad = [
      depositedLog({ ...good, amount: good.amount + 1n }),
      depositedLog({ ...good, fee: good.fee + 1n }),
      depositedLog({ ...good, recipient: `0x${"00".repeat(32)}` }),
      depositedLog({ ...good, sender: "0x000000000000000000000000000000000000dead" }),
      depositedLog({ ...good, address: OTHER_CONTRACT }),
    ];
    for (const log of bad) {
      await syncPayment(t.db, row.id, deps({ logs: [log] }));
      const after = await reload(row.id);
      expect(after.status).toBe("pending");
      expect(after.escrowDepositId).toBeNull();
      expect(after.failureReason).toBe("No matching on-chain event for this payment");
    }
  });

  it("does nothing to a payment that is already final", async () => {
    const { row, sender } = await submitted("escrow");
    const log = depositedLog({ depositId: 9n, sender: sender.address, amount: row.amountUnits - row.feeUnits, fee: row.feeUnits, recipient: row.escrowRecipientKey as Hex, token: row.tokenAddress as Address });
    await syncPayment(t.db, row.id, deps({ logs: [log] }));
    await syncPayment(t.db, row.id, deps({ state: "FAILED" }));
    expect((await reload(row.id)).status).toBe("held");
  });

  it("gives up on a payment Circle keeps rejecting, so it stops holding the user's balance and limit", async () => {
    const sender = await account();
    const res = await createPayment(t.db, sendDeps("8888"), { senderId: sender.id, platform: "x", handle: "someone", totalUnits: 5_000_000n, idempotencyKey: randomUUID(), refundDays: 7, replyClaim: false, password: SENDER_PW });
    if (!res.ok) throw new Error(res.reason);
    const failing: PaymentRail = {
      pay: async () => {
        throw new Error("Circle rejected");
      },
      deposit: async () => {
        throw new Error("Circle rejected");
      },
    };
    for (let i = 1; i < MAX_SUBMIT_ATTEMPTS; i++) {
      await processPayment(t.db, res.payment.id, failing);
      expect((await reload(res.payment.id)).status).toBe("pending");
    }
    await processPayment(t.db, res.payment.id, failing);
    expect(await reload(res.payment.id)).toMatchObject({ status: "failed", submitAttempts: MAX_SUBMIT_ATTEMPTS, failureReason: "Circle rejected" });
  });

  it("runs one worker pass: submits unsubmitted payments, syncs submitted ones, and reports stuck ones", async () => {
    const sender = await account();
    const fresh = await createPayment(t.db, sendDeps("9999"), { senderId: sender.id, platform: "x", handle: "someone", totalUnits: 1_000_000n, idempotencyKey: randomUUID(), refundDays: 7, replyClaim: false, password: SENDER_PW });
    if (!fresh.ok) throw new Error(fresh.reason);
    const old = new Date(Date.now() - 30 * 60 * 1000);
    await t.db.update(payments).set({ createdAt: old }).where(eq(payments.id, fresh.payment.id));

    const submittedIds: string[] = [];
    const rail: PaymentRail = {
      pay: async () => "circle-x",
      deposit: async () => (submittedIds.push("deposit"), `circle-${randomUUID()}`),
    };
    const report = await runPaymentWorker(t.db, { rail, tracking: deps({ state: "SENT" }), now: new Date() });
    expect(submittedIds.length).toBeGreaterThanOrEqual(1);
    expect(report.submitted).toBeGreaterThanOrEqual(1);
    expect(report.stuck).toContain(fresh.payment.id);
    expect((await reload(fresh.payment.id)).circleTxId).toMatch(/^circle-/);
  });
});
