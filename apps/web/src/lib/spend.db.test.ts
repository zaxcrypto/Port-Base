import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { passkeys, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { storePassword } from "./approval-password";
import type { SpendPolicy } from "./policy";
import { authorizeSpend } from "./spend";
import { createStepUp, type StepUpRp } from "./step-up";
import { softPasskey, type SoftPasskey } from "./testing/webauthn";

const RP: StepUpRp = { rpId: "localhost", origin: "http://localhost:3000" };
const POLICY: SpendPolicy = { dailyLimit: 500_000_000n, passkeyThreshold: 10_000_000n };
const PASSWORD = "a long enough phrase";

describeDb("authorizeSpend", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  let userId: string;
  let key: SoftPasskey;

  beforeAll(async () => {
    t = await freshDatabase();
    userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    key = softPasskey();
    await t.db.insert(passkeys).values({
      id: randomUUID(),
      userId,
      credentialID: key.credentialId,
      publicKey: key.publicKeyBase64,
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
    });
    await storePassword(t.db, { userId, password: PASSWORD });
  });
  afterAll(async () => {
    await t?.drop();
  });

  let counter = 0;
  const spend = (
    amountUnits: bigint,
    over: { spentToday?: bigint; passkeyAssertion?: string; password?: string; idempotencyKey?: string; alwaysPasskey?: boolean } = {},
  ) => ({
    userId,
    policy: POLICY,
    amountUnits,
    spentToday: over.spentToday ?? 0n,
    platform: "x" as const,
    handle: "jack",
    idempotencyKey: over.idempotencyKey ?? randomUUID(),
    approval: { passkeyAssertion: over.passkeyAssertion, password: over.password },
    alwaysPasskey: over.alwaysPasskey,
    rp: RP,
  });

  async function approve(amountUnits: bigint, idempotencyKey: string) {
    const started = await createStepUp(t.db, { userId, action: { type: "payment", platform: "x", handle: "jack", amountUnits, idempotencyKey }, rp: RP });
    if (!started.ok) throw new Error(started.reason);
    return key.assert({ challenge: started.options.challenge, origin: RP.origin, rpId: RP.rpId, counter: ++counter });
  }

  it("lets a payment at or under the threshold through without an approval", async () => {
    expect(await authorizeSpend(t.db, spend(10_000_000n))).toEqual({ ok: true, steppedUp: false });
  });

  it("asks for an approval above the threshold", async () => {
    expect(await authorizeSpend(t.db, spend(10_000_001n))).toEqual({ ok: false, reason: "approval_required" });
  });

  it("takes the password as the approval above the threshold, and refuses a wrong one", async () => {
    expect(await authorizeSpend(t.db, spend(25_000_000n, { password: PASSWORD }))).toEqual({ ok: true, steppedUp: true });
    expect(await authorizeSpend(t.db, spend(25_000_000n, { password: "not the password" }))).toEqual({
      ok: false,
      reason: "password_invalid",
      attemptsLeft: 4,
    });
    // A right one starts the count again.
    expect(await authorizeSpend(t.db, spend(25_000_000n, { password: PASSWORD }))).toEqual({ ok: true, steppedUp: true });
  });

  it("asks for a passkey at any amount from the wallet drawn on another site, accepts one, and never takes the password there", async () => {
    expect(await authorizeSpend(t.db, spend(1_000_000n, { alwaysPasskey: true }))).toEqual({ ok: false, reason: "passkey_required" });
    expect(await authorizeSpend(t.db, spend(1_000_000n, { alwaysPasskey: true, password: PASSWORD }))).toEqual({
      ok: false,
      reason: "passkey_required",
    });
    const idempotencyKey = randomUUID();
    const passkeyAssertion = await approve(1_000_000n, idempotencyKey);
    expect(await authorizeSpend(t.db, spend(1_000_000n, { idempotencyKey, passkeyAssertion, alwaysPasskey: true }))).toEqual({
      ok: true,
      steppedUp: true,
    });
  });

  it("accepts a valid passkey approval for exactly this payment", async () => {
    const idempotencyKey = randomUUID();
    const passkeyAssertion = await approve(25_000_000n, idempotencyKey);
    expect(await authorizeSpend(t.db, spend(25_000_000n, { idempotencyKey, passkeyAssertion }))).toEqual({ ok: true, steppedUp: true });
  });

  it("refuses an approval made for a smaller amount", async () => {
    const idempotencyKey = randomUUID();
    const passkeyAssertion = await approve(11_000_000n, idempotencyKey);
    expect(await authorizeSpend(t.db, spend(400_000_000n, { idempotencyKey, passkeyAssertion }))).toEqual({
      ok: false,
      reason: "passkey_invalid",
    });
  });

  it("refuses a payment over the daily limit without burning the user's approval", async () => {
    const idempotencyKey = randomUUID();
    const passkeyAssertion = await approve(50_000_000n, idempotencyKey);
    expect(await authorizeSpend(t.db, spend(50_000_000n, { idempotencyKey, passkeyAssertion, spentToday: 460_000_000n }))).toEqual({
      ok: false,
      reason: "over_daily_limit",
    });
    // The same approval still works once the payment fits.
    expect(await authorizeSpend(t.db, spend(50_000_000n, { idempotencyKey, passkeyAssertion }))).toEqual({ ok: true, steppedUp: true });
  });

  it("refuses zero", async () => {
    expect(await authorizeSpend(t.db, spend(0n))).toEqual({ ok: false, reason: "non_positive_amount" });
  });
});
