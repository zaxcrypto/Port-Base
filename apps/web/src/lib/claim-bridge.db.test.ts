import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Address } from "viem";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { identities, payments, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { storePassword } from "./approval-password";
import { nudgeUnsubmittedPayment, resubmitThrottleMs } from "./claim-bridge";
import { createPayment, type PaymentDeps, type PaymentRail } from "./payments";

const ESCROW = "0x00000000000000000000000000000000000e5c20" as Address;
const SMALL = 5_000_000n;
const PASSWORD = "test payment phrase";
const SECRET = "claim-link-secret-for-tests-0123456789";

describeDb("nudgeUnsubmittedPayment", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
    process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "test-secret-test-secret-test-secret";
    process.env.BETTER_AUTH_URL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
    process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? "test-google-client-id";
    process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET ?? "test-google-client-secret";
  });
  afterAll(async () => {
    await t?.drop();
  });

  let n = 4100;
  async function account(xUserId?: string) {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "T", email: `${id}@example.com` });
    await storePassword(t.db, { userId: id, password: PASSWORD });
    const address = `0x${(n++).toString(16).padStart(40, "0")}` as Address;
    await t.db.insert(wallets).values({ userId: id, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(), address });
    if (xUserId) await t.db.insert(identities).values({ userId: id, platform: "x", accountId: xUserId, username: `u${xUserId}` });
    return { id, address };
  }

  const deps = (xUserId: string): PaymentDeps => ({
    escrow: ESCROW,
    lookup: async (_platform, handle) => ({ ok: true, user: { handle, userId: xUserId, name: handle, avatarUrl: null } }),
    balanceOf: async () => 1_000_000_000n,
    site: "http://localhost:3000",
    claimSecret: SECRET,
    rp: { rpId: "localhost", origin: "http://localhost:3000" },
  });

  /** A recorded but never-submitted escrow payment. */
  async function unsubmitted() {
    const sender = await account();
    const xUserId = String(n++);
    const res = await createPayment(t.db, deps(xUserId), {
      senderId: sender.id,
      platform: "x",
      handle: "someone",
      totalUnits: SMALL,
      idempotencyKey: randomUUID(),
      refundDays: 7,
      replyClaim: false,
      password: PASSWORD,
    });
    if (!res.ok) throw new Error(res.reason);
    return { paymentId: res.payment.id, sender };
  }

  function rail(result: { txId?: string; error?: Error }) {
    const calls: unknown[] = [];
    const r: PaymentRail = {
      async pay(args) {
        calls.push(args);
        if (result.error) throw result.error;
        return result.txId ?? `circle-${randomUUID()}`;
      },
      async deposit(args) {
        calls.push(args);
        if (result.error) throw result.error;
        return result.txId ?? `circle-${randomUUID()}`;
      },
    };
    return { r, calls };
  }

  it("submits a payment that never reached Circle and syncs it in the same pass", async () => {
    const { paymentId } = await unsubmitted();
    const { r, calls } = rail({ txId: "circle-nudged" });
    const sync = vi.fn(async () => {});

    await nudgeUnsubmittedPayment(t.db, paymentId, { rail: r, syncAfterSubmit: sync });

    expect(calls).toHaveLength(1);
    expect(sync).toHaveBeenCalledWith(paymentId);
    const [row] = await t.db.select().from(payments).where(eq(payments.id, paymentId));
    expect(row).toMatchObject({ status: "pending", circleTxId: "circle-nudged", failureReason: null });
  });

  it("does nothing for a payment that already has a Circle transaction", async () => {
    const { paymentId } = await unsubmitted();
    const first = rail({ txId: "circle-first" });
    await nudgeUnsubmittedPayment(t.db, paymentId, { rail: first.r, syncAfterSubmit: async () => {} });

    const second = rail({});
    await nudgeUnsubmittedPayment(t.db, paymentId, { rail: second.r, syncAfterSubmit: async () => {} });
    expect(second.calls).toHaveLength(0);
  });

  it("backs off exponentially after a failed attempt instead of hammering Circle on every poll", async () => {
    const { paymentId } = await unsubmitted();
    const failing = rail({ error: new Error("Circle timed out") });
    await nudgeUnsubmittedPayment(t.db, paymentId, { rail: failing.r, syncAfterSubmit: async () => {} });
    expect(failing.calls).toHaveLength(1);

    // An immediate second nudge - as a fast polling client would drive - must not resubmit.
    const retry = rail({});
    await nudgeUnsubmittedPayment(t.db, paymentId, { rail: retry.r, syncAfterSubmit: async () => {} });
    expect(retry.calls).toHaveLength(0);

    // Once the throttle window has passed, the nudge resubmits and heals the payment.
    await t.db.execute(sql`update payments set updated_at = now() - interval '20 seconds' where id = ${paymentId}`);
    await nudgeUnsubmittedPayment(t.db, paymentId, { rail: retry.r, syncAfterSubmit: async () => {} });
    expect(retry.calls).toHaveLength(1);
    const [row] = await t.db.select().from(payments).where(eq(payments.id, paymentId));
    expect(row.circleTxId).not.toBeNull();
  });

  it("respects an active processing lease held by another worker", async () => {
    const { paymentId } = await unsubmitted();
    await t.db.update(payments).set({ processingUntil: new Date(Date.now() + 60_000) }).where(eq(payments.id, paymentId));

    const { r, calls } = rail({});
    await nudgeUnsubmittedPayment(t.db, paymentId, { rail: r, syncAfterSubmit: async () => {} });
    expect(calls).toHaveLength(0);
  });

  it("fails the payment outright on a permanent submission error rather than retrying for days", async () => {
    const { paymentId } = await unsubmitted();
    const intentBindingError = new Error(
      "Intent binding unverified on Arc Testnet at 0x00000000000000000000000000000000000e5c20: depositIntentNonce does not exist on the deployment.",
    );
    intentBindingError.name = "IntentBindingUnverifiedError";
    const { r, calls } = rail({ error: intentBindingError });

    await nudgeUnsubmittedPayment(t.db, paymentId, { rail: r, syncAfterSubmit: async () => {} });

    expect(calls).toHaveLength(1);
    const [row] = await t.db.select().from(payments).where(eq(payments.id, paymentId));
    expect(row).toMatchObject({ status: "failed", circleTxId: null, submitAttempts: 1 });
    expect(row.failureReason).toContain("Intent binding unverified");

    // The failure is final: no amount of polling ever submits this payment again.
    const again = rail({});
    await nudgeUnsubmittedPayment(t.db, paymentId, { rail: again.r, syncAfterSubmit: async () => {} });
    expect(again.calls).toHaveLength(0);
  });

  it("grows the resubmit throttle exponentially and caps it", () => {
    expect(resubmitThrottleMs(1)).toBe(15_000);
    expect(resubmitThrottleMs(2)).toBe(30_000);
    expect(resubmitThrottleMs(3)).toBe(60_000);
    expect(resubmitThrottleMs(4)).toBe(120_000);
    expect(resubmitThrottleMs(8)).toBe(120_000);
  });
});
