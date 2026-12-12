import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { passkeys, payments, paymentVerificationIntents, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { USDC_ADDRESS } from "./chain";
import { createMfaPasskeyChallenge, verifyMfaPasskeyAssertion } from "./mfa-passkey";
import { createPayment } from "./payments";
import { softPasskey } from "./testing/webauthn";
import {
  cancelVerificationIntent, claimPendingIntentAtomically, createVerificationIntent,
  getVerificationIntentForOwner, refreshVerificationIntentSettlement,
  sanitizeVerificationIntent, verificationIntentActionScope, verificationPaymentKey,
} from "./verification-intents";

const RP = { rpId: "localhost", origin: "http://localhost:3000" };
const HASH = `0x${"ab".repeat(32)}`;

describeDb("verification intent PostgreSQL security", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => { t = await freshDatabase(); }, 60_000);
  afterAll(async () => { await t?.drop(); });

  async function owner() {
    const id = randomUUID();
    await t.db.insert(users).values({ id, name: "Test", email: `${id}@example.com` });
    return id;
  }

  async function intent(userId: string, now = new Date()) {
    const created = await createVerificationIntent(t.db, {
      userId, channel: "extension", recipientPlatform: "x", recipientHandleOrAddress: "alice",
      recipientAccountId: "12345", amount: "1", quotedFeeUnits: "0", quotedDebitUnits: "1000000",
      quotedReceiveUnits: "1000000", quotedSponsored: true,
    }, now);
    const [row] = await t.db.select().from(paymentVerificationIntents).where(eq(paymentVerificationIntents.id, created.intentId));
    return row;
  }

  it("allows exactly one of 24 concurrent callers to claim and create a real payment", async () => {
    const userId = await owner();
    const row = await intent(userId);
    await t.db.insert(wallets).values({
      userId, address: `0x${"11".repeat(20)}`, circleWalletId: randomUUID(), circleIdempotencyKey: randomUUID(),
    });
    let executions = 0;
    const execute = async () => {
      const lock = await claimPendingIntentAtomically(t.db, { intentId: row.id, userId });
      if (!lock.ok) return false;
      executions++;
      const result = await createPayment(t.db, {
        escrow: `0x${"22".repeat(20)}`, site: RP.origin,
        claimSecret: "test-only-verification-intent-secret-12345", rp: RP,
        lookup: async () => ({ ok: true, user: { userId: "12345", handle: "alice", name: "Alice", avatarUrl: null } }),
        balanceOf: async () => 100_000_000n,
      }, {
        senderId: userId, platform: "x", handle: "alice", expectedAccountId: row.recipientAccountId,
        totalUnits: 1_000_000n, idempotencyKey: row.idempotencyKey,
        refundDays: 7, replyClaim: false, verifiedMfaMethod: "pin",
      });
      expect(result.ok).toBe(true);
      return result.ok;
    };
    const results = await Promise.all(Array.from({ length: 24 }, execute));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(executions).toBe(1);
    expect(await execute()).toBe(false);
    expect(await t.db.select().from(payments).where(eq(payments.idempotencyKey, row.idempotencyKey))).toHaveLength(1);
    const [current] = await t.db.select().from(paymentVerificationIntents).where(eq(paymentVerificationIntents.id, row.id));
    expect(current.status).toBe("verifying");
    expect(current.txHash).toBeNull();
  }, 30_000);

  it("rejects cross-user claims, expired claims, and cancelled claims", async () => {
    const userId = await owner();
    const row = await intent(userId);
    expect(await claimPendingIntentAtomically(t.db, { intentId: row.id, userId: await owner() })).toMatchObject({ ok: false, reason: "not_found" });
    const expired = await intent(userId, new Date(Date.now() - 301_000));
    expect(await claimPendingIntentAtomically(t.db, { intentId: expired.id, userId })).toMatchObject({ ok: false, reason: "expired" });
    expect(await getVerificationIntentForOwner(t.db, { intentId: row.id, userId: await owner() })).toBeNull();
    expect(await cancelVerificationIntent(t.db, { intentId: row.id, userId })).toEqual({ ok: true, status: "cancelled" });
    expect(await claimPendingIntentAtomically(t.db, { intentId: row.id, userId })).toMatchObject({ ok: false, reason: "cancelled" });
  });

  it("claims a valid unexpired intent exactly once and rejects the replay and a just-expired intent", async () => {
    const userId = await owner();
    const valid = await intent(userId);
    expect(await claimPendingIntentAtomically(t.db, { intentId: valid.id, userId })).toMatchObject({ ok: true });
    expect(await claimPendingIntentAtomically(t.db, { intentId: valid.id, userId })).toMatchObject({ ok: false, reason: "already_used", status: "verifying" });
    // Expired by one millisecond on the app clock: must be rejected even if the database clock lags.
    const justExpired = await intent(userId, new Date(Date.now() - 300_001));
    expect(await claimPendingIntentAtomically(t.db, { intentId: justExpired.id, userId })).toMatchObject({ ok: false, reason: "expired" });
    const [after] = await t.db.select().from(paymentVerificationIntents).where(eq(paymentVerificationIntents.id, justExpired.id));
    expect(after.status).toBe("expired");
  });

  it("verifies real WebAuthn signatures only for the exact intent snapshot and consumes challenges", async () => {
    const userId = await owner();
    const key = softPasskey();
    await t.db.insert(passkeys).values({
      id: randomUUID(), userId, credentialID: key.credentialId, publicKey: key.publicKeyBase64,
      counter: 0, deviceType: "singleDevice", backedUp: false, transports: "internal",
    });
    const row = await intent(userId);
    const snapshot = sanitizeVerificationIntent(row);
    const scope = verificationIntentActionScope(snapshot);
    const assertion = async (actionScope: string) => {
      const challenge = await createMfaPasskeyChallenge(t.db, { userId, mode: "step-up", actionScope, rp: RP });
      if (!challenge.ok) throw new Error("Passkey fixture failed");
      return key.assert({ challenge: challenge.options.challenge, origin: RP.origin, rpId: RP.rpId, counter: 2 });
    };
    const check = (signed: string, actionScope = scope) => verifyMfaPasskeyAssertion(t.db, {
      userId, mode: "step-up", actionScope, assertion: signed, rp: RP,
    });
    expect(await check(await assertion("send"))).toMatchObject({ ok: false, reason: "action_mismatch" });
    for (const change of [
      { id: "vi_another" }, { amount: "2" }, { recipientAccountId: "999" },
      { recipientHandleOrAddress: "mallory" }, { asset: "EURC" }, { chain: "base" },
      { quotedFeeUnits: "4000" }, { quotedDebitUnits: "2000000" },
    ]) {
      expect(await check(await assertion(scope), verificationIntentActionScope({ ...snapshot, ...change })))
        .toMatchObject({ ok: false, reason: "action_mismatch" });
    }
    const valid = await assertion(scope);
    expect(await check(valid)).toEqual({ ok: true });
    expect(await check(valid)).toMatchObject({ ok: false, reason: "no_challenge" });
  });

  it("snapshots non-USDC assets on mainnet only and binds them into the approval scope", async () => {
    const userId = await owner();
    const eth = await createVerificationIntent(t.db, {
      userId, channel: "extension", networkMode: "mainnet", recipientPlatform: "x",
      recipientHandleOrAddress: "alice", recipientAccountId: "12345", amount: "0.5",
      quotedFeeUnits: "0", quotedDebitUnits: "500000000000000000", quotedReceiveUnits: "500000000000000000",
      quotedSponsored: false, asset: "ETH", chain: "base",
    });
    const [row] = await t.db.select().from(paymentVerificationIntents).where(eq(paymentVerificationIntents.id, eth.intentId));
    expect(row.asset).toBe("ETH");
    const snapshot = sanitizeVerificationIntent(row);
    // Approving this intent binds ETH: a forged USDC scope cannot reuse the assertion.
    expect(verificationIntentActionScope(snapshot)).not.toBe(
      verificationIntentActionScope({ ...snapshot, asset: "USDC" }),
    );

    // A live B20 stock snapshots the same way (8-decimal units).
    const stock = await createVerificationIntent(t.db, {
      userId, channel: "extension", networkMode: "mainnet", recipientPlatform: "x",
      recipientHandleOrAddress: "alice", recipientAccountId: "12345", amount: "1.23456789",
      quotedFeeUnits: "0", quotedDebitUnits: "123456789", quotedReceiveUnits: "123456789",
      quotedSponsored: false, asset: "MCD", chain: "base",
    });
    const [stockRow] = await t.db.select().from(paymentVerificationIntents).where(eq(paymentVerificationIntents.id, stock.intentId));
    expect(stockRow.asset).toBe("MCD");

    const base = {
      userId, channel: "extension" as const, networkMode: "mainnet" as const, recipientPlatform: "x",
      recipientHandleOrAddress: "alice", recipientAccountId: "12345", amount: "0.5",
      quotedFeeUnits: "0", quotedDebitUnits: "500000000000000000", quotedReceiveUnits: "500000000000000000",
      quotedSponsored: false, chain: "base",
    };
    // Testnet rejects every non-USDC asset, even resolvable ones.
    await expect(createVerificationIntent(t.db, { ...base, networkMode: "testnet", chain: "arc", asset: "ETH" })).rejects.toThrow();
    await expect(createVerificationIntent(t.db, { ...base, networkMode: "testnet", chain: "arc", asset: "MCD" })).rejects.toThrow();
    // COIN has no live contract; unknown symbols fail closed.
    await expect(createVerificationIntent(t.db, { ...base, asset: "COIN" })).rejects.toThrow();
    await expect(createVerificationIntent(t.db, { ...base, asset: "DOGE" })).rejects.toThrow();
    // The chain must be the mode's primary chain.
    await expect(createVerificationIntent(t.db, { ...base, asset: "ETH", chain: "arc" })).rejects.toThrow();
    // Amount precision is per-asset: a 19th decimal fails for ETH (18 max).
    await expect(createVerificationIntent(t.db, { ...base, asset: "ETH", amount: "0.1234567890123456789" })).rejects.toThrow();
    // And a 9th decimal fails for an 8-decimal stock.
    await expect(createVerificationIntent(t.db, {
      ...base, asset: "MCD", amount: "1.234567891",
      quotedDebitUnits: "1234567891", quotedReceiveUnits: "1234567891",
    })).rejects.toThrow();
  });

  it("never reports executed for pending, malformed-hash, or failed payments", async () => {
    const userId = await owner();
    const row = await intent(userId);
    await claimPendingIntentAtomically(t.db, { intentId: row.id, userId });
    const [payment] = await t.db.insert(payments).values({
      senderUserId: userId, idempotencyKey: verificationPaymentKey(row.id), requestFingerprint: "test",
      recipientPlatform: "x", recipientAccountId: "12345", recipientHandle: "alice", recipientUserId: userId, route: "direct",
      status: "pending", tokenAddress: USDC_ADDRESS, amountUnits: 1_000_000n, feeUnits: 0n,
    }).returning();
    const state = async () => {
      await refreshVerificationIntentSettlement(t.db, { intentId: row.id, userId });
      const [result] = await t.db.select().from(paymentVerificationIntents).where(eq(paymentVerificationIntents.id, row.id));
      return result;
    };
    expect(await state()).toMatchObject({ status: "verifying", txHash: null, executedAt: null });
    await expect(t.db.update(payments).set({ status: "completed", txHash: "not-a-hash" }).where(eq(payments.id, payment.id))).rejects.toThrow();
    expect((await state()).status).toBe("verifying");
    await t.db.update(payments).set({ status: "completed", txHash: HASH }).where(eq(payments.id, payment.id));
    expect(await state()).toMatchObject({ status: "executed", txHash: HASH });
    expect((await state()).executedAt).toBeInstanceOf(Date);

    const failed = await intent(userId);
    await claimPendingIntentAtomically(t.db, { intentId: failed.id, userId });
    await t.db.insert(payments).values({
      senderUserId: userId, idempotencyKey: verificationPaymentKey(failed.id), requestFingerprint: "test-failed",
      recipientPlatform: "x", recipientAccountId: "12345", recipientHandle: "alice", recipientUserId: userId, route: "direct",
      status: "failed", tokenAddress: USDC_ADDRESS, amountUnits: 1_000_000n, feeUnits: 0n,
      failureReason: "sensitive upstream details must never escape",
    });
    await refreshVerificationIntentSettlement(t.db, { intentId: failed.id, userId });
    const [failedRow] = await t.db.select().from(paymentVerificationIntents).where(eq(paymentVerificationIntents.id, failed.id));
    expect(failedRow).toMatchObject({ status: "failed", errorMessage: "Payment settlement failed.", txHash: null });
  });
});
