import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approvalGrants, approvalPasswords, passkeys, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { approvalStatus, cancelReset, checkPassword, lockMinutes, RESET_WAIT_MS, startReset, storePassword } from "./approval-password";
import { consumeGrant, GRANT_TTL_MS, grantPasskeyChange, hasGrant, setPassword } from "./approvals";
import { createStepUp, type StepUpAction, type StepUpRp } from "./step-up";
import { softPasskey, type SoftPasskey } from "./testing/webauthn";

const RP: StepUpRp = { rpId: "localhost", origin: "http://localhost:3000" };
const PASSWORD = "a long enough phrase";
const MINUTE = 60_000;

describe("lockMinutes", () => {
  it("locks after every fifth wrong guess in a row, for longer each round, a day at most", () => {
    expect([1, 2, 3, 4].map(lockMinutes)).toEqual([null, null, null, null]);
    expect([5, 10, 15, 20, 25, 50].map(lockMinutes)).toEqual([15, 60, 240, 1440, 1440, 1440]);
    expect(lockMinutes(6)).toBeNull();
  });
});

describeDb("approvals", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  let counter = 0;
  async function user(p: { password?: string; passkey?: boolean } = {}): Promise<{ userId: string; key?: SoftPasskey }> {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    if (p.password) await storePassword(t.db, { userId, password: p.password });
    if (!p.passkey) return { userId };
    const key = softPasskey();
    await t.db.insert(passkeys).values({
      id: randomUUID(),
      userId,
      credentialID: key.credentialId,
      publicKey: key.publicKeyBase64,
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
    });
    return { userId, key };
  }

  async function approve(userId: string, key: SoftPasskey, action: StepUpAction) {
    const started = await createStepUp(t.db, { userId, action, rp: RP });
    if (!started.ok) throw new Error(started.reason);
    return key.assert({ challenge: started.options.challenge, origin: RP.origin, rpId: RP.rpId, counter: ++counter });
  }

  const justNow = () => new Date();
  const yesterday = () => new Date(Date.now() - 25 * 60 * MINUTE);

  it("keeps only a hash of the password, never the password", async () => {
    const { userId } = await user({ password: PASSWORD });
    const [row] = await t.db.select().from(approvalPasswords).where(eq(approvalPasswords.userId, userId));
    expect(row.hash).not.toContain(PASSWORD);
    expect(await checkPassword(t.db, { userId, password: PASSWORD })).toEqual({ ok: true, kind: "password" });
  });

  it("locks the password after five wrong guesses in a row, even for the right one, until the lock ends", async () => {
    const { userId } = await user({ password: PASSWORD });
    const now = new Date("2026-10-30T12:00:00Z");
    for (let left = 4; left >= 1; left--) {
      expect(await checkPassword(t.db, { userId, password: "wrong guess", now })).toEqual({ ok: false, reason: "password_invalid", attemptsLeft: left });
    }
    const lockedUntil = new Date(now.getTime() + 15 * MINUTE);
    expect(await checkPassword(t.db, { userId, password: "wrong guess", now })).toEqual({ ok: false, reason: "password_locked", lockedUntil });
    expect(await checkPassword(t.db, { userId, password: PASSWORD, now })).toEqual({ ok: false, reason: "password_locked", lockedUntil });
    expect((await approvalStatus(t.db, userId, now)).lockedUntil).toEqual(lockedUntil);

    // Once it ends, five more wrong guesses lock it for an hour; a right one starts the count again.
    const later = new Date(lockedUntil.getTime() + MINUTE);
    expect((await approvalStatus(t.db, userId, later)).lockedUntil).toBeNull();
    for (let i = 0; i < 4; i++) await checkPassword(t.db, { userId, password: "wrong guess", now: later });
    expect(await checkPassword(t.db, { userId, password: "wrong guess", now: later })).toEqual({
      ok: false,
      reason: "password_locked",
      lockedUntil: new Date(later.getTime() + 60 * MINUTE),
    });
    const after = new Date(later.getTime() + 61 * MINUTE);
    expect(await checkPassword(t.db, { userId, password: PASSWORD, now: after })).toEqual({ ok: true, kind: "password" });
    expect(await checkPassword(t.db, { userId, password: "wrong guess", now: after })).toEqual({ ok: false, reason: "password_invalid", attemptsLeft: 4 });
  });

  it("checks guesses sent together one at a time, so none goes uncounted", async () => {
    const { userId } = await user({ password: PASSWORD });
    const now = new Date("2026-10-30T12:00:00Z");
    const results = await Promise.all(Array.from({ length: 7 }, () => checkPassword(t.db, { userId, password: "wrong guess", now })));
    expect(results.filter((r) => !r.ok && r.reason === "password_locked")).toHaveLength(3);
    const [row] = await t.db.select().from(approvalPasswords).where(eq(approvalPasswords.userId, userId));
    expect(row.failedAttempts).toBe(5);
  });

  it("sets a first password after a recent Google sign-in, and refuses a weak one", async () => {
    const { userId } = await user();
    expect(await setPassword(t.db, { userId, password: "password", approval: {}, signedInAt: justNow(), rp: RP })).toMatchObject({ ok: false, reason: "weak" });
    expect(await setPassword(t.db, { userId, password: PASSWORD, approval: {}, signedInAt: yesterday(), rp: RP })).toEqual({
      ok: false,
      reason: "fresh_sign_in_required",
    });
    expect(await setPassword(t.db, { userId, password: PASSWORD, approval: {}, signedInAt: justNow(), rp: RP })).toMatchObject({
      ok: true,
      status: { password: true, passkeys: 0 },
    });
    expect(await checkPassword(t.db, { userId, password: PASSWORD })).toEqual({ ok: true, kind: "password" });
  });

  it("needs the passkey for a first password when there's a passkey", async () => {
    const { userId, key } = await user({ passkey: true });
    expect(await setPassword(t.db, { userId, password: PASSWORD, approval: {}, signedInAt: justNow(), rp: RP })).toEqual({
      ok: false,
      reason: "passkey_required",
    });
    const passkeyAssertion = await approve(userId, key!, { type: "password" });
    expect(await setPassword(t.db, { userId, password: PASSWORD, approval: { passkeyAssertion }, signedInAt: yesterday(), rp: RP })).toMatchObject({ ok: true });
  });

  it("changes the password with the current one, or a passkey, but not with the session alone", async () => {
    const { userId, key } = await user({ password: PASSWORD, passkey: true });
    const next = "another long phrase";
    expect(await setPassword(t.db, { userId, password: next, approval: {}, signedInAt: justNow(), rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    expect(await setPassword(t.db, { userId, password: next, approval: { password: "wrong guess" }, signedInAt: justNow(), rp: RP })).toEqual({
      ok: false,
      reason: "password_invalid",
      attemptsLeft: 4,
    });
    expect(await setPassword(t.db, { userId, password: next, approval: { password: PASSWORD }, signedInAt: justNow(), rp: RP })).toMatchObject({ ok: true });
    expect(await checkPassword(t.db, { userId, password: next })).toEqual({ ok: true, kind: "password" });

    // A forgotten password: the passkey approves a new one.
    const passkeyAssertion = await approve(userId, key!, { type: "password" });
    expect(await setPassword(t.db, { userId, password: PASSWORD, approval: { passkeyAssertion }, signedInAt: yesterday(), rp: RP })).toMatchObject({ ok: true });
    expect(await checkPassword(t.db, { userId, password: PASSWORD })).toEqual({ ok: true, kind: "password" });
  });

  it("resets a forgotten password a day after a fresh sign-in starts it, and lets it be cancelled", async () => {
    const { userId } = await user({ password: PASSWORD });
    const start = new Date("2026-10-30T12:00:00Z");
    expect(await startReset(t.db, { userId, signedInAt: new Date(start.getTime() - 20 * MINUTE), now: start })).toEqual({
      ok: false,
      reason: "fresh_sign_in_required",
    });
    const resetAfter = new Date(start.getTime() + RESET_WAIT_MS);
    expect(await startReset(t.db, { userId, signedInAt: start, now: start })).toEqual({ ok: true, resetAfter });
    // Starting again doesn't restart the wait.
    expect(await startReset(t.db, { userId, signedInAt: resetAfter, now: new Date(start.getTime() + MINUTE) })).toEqual({ ok: true, resetAfter });

    const next = "another long phrase";
    const early = new Date(resetAfter.getTime() - MINUTE);
    expect(await setPassword(t.db, { userId, password: next, approval: {}, signedInAt: early, rp: RP, now: early })).toEqual({
      ok: false,
      reason: "approval_required",
    });
    const ready = new Date(resetAfter.getTime() + MINUTE);
    expect(await setPassword(t.db, { userId, password: next, approval: {}, signedInAt: start, rp: RP, now: ready })).toMatchObject({
      ok: true,
      status: { password: true, resetAfter: null },
    });

    await startReset(t.db, { userId, signedInAt: ready, now: ready });
    expect((await approvalStatus(t.db, userId)).resetAfter).not.toBeNull();
    await cancelReset(t.db, userId);
    expect((await approvalStatus(t.db, userId)).resetAfter).toBeNull();
    expect(await startReset(t.db, { userId: (await user()).userId, signedInAt: justNow() })).toEqual({ ok: false, reason: "password_not_set" });
  });

  it("grants a passkey change for the password or a passkey, once, and only for a few minutes", async () => {
    const { userId: none } = await user();
    expect(await grantPasskeyChange(t.db, { userId: none, approval: {}, rp: RP })).toEqual({ ok: false, reason: "password_not_set" });

    const { userId, key } = await user({ password: PASSWORD, passkey: true });
    expect(await grantPasskeyChange(t.db, { userId, approval: {}, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    expect(await hasGrant(t.db, userId)).toBe(false);
    expect(await grantPasskeyChange(t.db, { userId, approval: { password: PASSWORD }, rp: RP })).toMatchObject({ ok: true });
    expect(await hasGrant(t.db, userId)).toBe(true);
    expect(await hasGrant(t.db, userId, new Date(Date.now() + GRANT_TTL_MS + MINUTE))).toBe(false);
    // Two requests can't both use one grant.
    expect((await Promise.all([consumeGrant(t.db, userId), consumeGrant(t.db, userId)])).sort()).toEqual([false, true]);
    expect(await hasGrant(t.db, userId)).toBe(false);

    const passkeyAssertion = await approve(userId, key!, { type: "passkeys" });
    expect(await grantPasskeyChange(t.db, { userId, approval: { passkeyAssertion }, rp: RP })).toMatchObject({ ok: true });
    // A passkey approval for something else doesn't grant it.
    const forPassword = await approve(userId, key!, { type: "password" });
    expect(await grantPasskeyChange(t.db, { userId, approval: { passkeyAssertion: forPassword }, rp: RP })).toEqual({ ok: false, reason: "passkey_invalid" });
    expect(await t.db.select().from(approvalGrants).where(eq(approvalGrants.userId, userId))).toHaveLength(2);
  });
});
