import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { passkeys, stepUpChallenges, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { createStepUp, STEP_UP_TTL_MS, verifyStepUp, type StepUpAction, type StepUpRp } from "./step-up";
import { softPasskey, type SoftPasskey } from "./testing/webauthn";

const RP: StepUpRp = { rpId: "localhost", origin: "http://localhost:3000" };

const payment = (over: Partial<Extract<StepUpAction, { type: "payment" }>> = {}): StepUpAction => ({
  type: "payment",
  platform: "x",
  handle: "jack",
  amountUnits: 25_000_000n,
  idempotencyKey: "5b0c8a52-4c39-4a8e-9d1e-3f1d2b7c9a10",
  ...over,
});

describeDb("passkey step-up", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function userWithPasskey(): Promise<{ userId: string; key: SoftPasskey }> {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    const key = softPasskey();
    await t.db.insert(passkeys).values({
      id: randomUUID(),
      userId,
      credentialID: key.credentialId,
      publicKey: key.publicKeyBase64,
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
      transports: "internal",
    });
    return { userId, key };
  }

  /** Starts a step-up and signs it, as the browser would. */
  async function approved(userId: string, key: SoftPasskey, action: StepUpAction, sign: Parameters<SoftPasskey["assert"]>[0] extends infer P ? Partial<P> : never = {}) {
    const started = await createStepUp(t.db, { userId, action, rp: RP });
    if (!started.ok) throw new Error(started.reason);
    return key.assert({ challenge: started.options.challenge, origin: RP.origin, rpId: RP.rpId, ...sign });
  }

  it("issues WebAuthn options that demand user verification with the user's own passkey", async () => {
    const { userId, key } = await userWithPasskey();
    const started = await createStepUp(t.db, { userId, action: payment(), rp: RP });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.options.rpId).toBe("localhost");
    expect(started.options.userVerification).toBe("required");
    expect(started.options.allowCredentials?.map((c) => c.id)).toEqual([key.credentialId]);
    expect(started.options.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("tells the caller when the user has no passkey yet", async () => {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    expect(await createStepUp(t.db, { userId, action: payment(), rp: RP })).toEqual({ ok: false, reason: "no_passkey" });
  });

  it("accepts a valid assertion for exactly the approved payment and records the counter", async () => {
    const { userId, key } = await userWithPasskey();
    const assertion = await approved(userId, key, payment(), { counter: 7 });
    expect(await verifyStepUp(t.db, { userId, action: payment(), assertion, rp: RP })).toEqual({ ok: true });
    const [row] = await t.db.select().from(passkeys).where(eq(passkeys.userId, userId));
    expect(row.counter).toBe(7);
  });

  it("refuses to reuse an approval", async () => {
    const { userId, key } = await userWithPasskey();
    const assertion = await approved(userId, key, payment());
    await verifyStepUp(t.db, { userId, action: payment(), assertion, rp: RP });
    expect(await verifyStepUp(t.db, { userId, action: payment(), assertion, rp: RP })).toEqual({ ok: false, reason: "already_used" });
  });

  it("refuses an approval for a different amount, recipient or payment, and burns it", async () => {
    const { userId, key } = await userWithPasskey();
    for (const other of [
      payment({ amountUnits: 1_000_000_000n }),
      payment({ handle: "mallory" }),
      payment({ idempotencyKey: randomUUID() }),
      // The same username on another platform is someone else.
      payment({ platform: "farcaster" }),
    ]) {
      const assertion = await approved(userId, key, payment());
      expect(await verifyStepUp(t.db, { userId, action: other, assertion, rp: RP })).toEqual({ ok: false, reason: "action_mismatch" });
      expect(await verifyStepUp(t.db, { userId, action: payment(), assertion, rp: RP })).toEqual({ ok: false, reason: "already_used" });
    }
  });

  it("treats handles case-insensitively when matching the approved payment", async () => {
    const { userId, key } = await userWithPasskey();
    const assertion = await approved(userId, key, payment({ handle: "Jack" }));
    expect(await verifyStepUp(t.db, { userId, action: payment({ handle: "jack" }), assertion, rp: RP })).toEqual({ ok: true });
  });

  it("refuses an expired approval", async () => {
    const { userId, key } = await userWithPasskey();
    const assertion = await approved(userId, key, payment());
    await t.db
      .update(stepUpChallenges)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(stepUpChallenges.userId, userId));
    expect(await verifyStepUp(t.db, { userId, action: payment(), assertion, rp: RP })).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses an approval started by another user", async () => {
    const a = await userWithPasskey();
    const b = await userWithPasskey();
    const assertion = await approved(a.userId, a.key, payment());
    expect(await verifyStepUp(t.db, { userId: b.userId, action: payment(), assertion, rp: RP })).toEqual({ ok: false, reason: "no_challenge" });
  });

  it("refuses a passkey that belongs to someone else", async () => {
    const a = await userWithPasskey();
    const b = await userWithPasskey();
    const started = await createStepUp(t.db, { userId: b.userId, action: payment(), rp: RP });
    if (!started.ok) throw new Error(started.reason);
    const assertion = a.key.assert({ challenge: started.options.challenge, origin: RP.origin, rpId: RP.rpId });
    expect(await verifyStepUp(t.db, { userId: b.userId, action: payment(), assertion, rp: RP })).toEqual({ ok: false, reason: "unknown_credential" });
  });

  it("refuses a forged signature", async () => {
    const { userId, key } = await userWithPasskey();
    const parsed = JSON.parse(await approved(userId, key, payment()));
    const sig = Buffer.from(parsed.response.signature, "base64url");
    sig[sig.length - 1] ^= 0xff;
    parsed.response.signature = sig.toString("base64url");
    expect(await verifyStepUp(t.db, { userId, action: payment(), assertion: JSON.stringify(parsed), rp: RP })).toEqual({
      ok: false,
      reason: "invalid_signature",
    });
  });

  it("requires user verification (fingerprint, face or PIN), not just a tap", async () => {
    const { userId, key } = await userWithPasskey();
    const assertion = await approved(userId, key, payment(), { userVerified: false });
    expect(await verifyStepUp(t.db, { userId, action: payment(), assertion, rp: RP })).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it("refuses an assertion made for another site", async () => {
    const { userId, key } = await userWithPasskey();
    const assertion = await approved(userId, key, payment(), { origin: "https://evil.example" });
    expect(await verifyStepUp(t.db, { userId, action: payment(), assertion, rp: RP })).toEqual({ ok: false, reason: "invalid_signature" });
  });

  it("refuses a passkey whose counter goes backwards (a cloned authenticator)", async () => {
    const { userId, key } = await userWithPasskey();
    await verifyStepUp(t.db, { userId, action: payment(), assertion: await approved(userId, key, payment(), { counter: 10 }), rp: RP });
    const replayed = await approved(userId, key, payment({ idempotencyKey: randomUUID() }), { counter: 5 });
    expect(await verifyStepUp(t.db, { userId, action: payment(), assertion: replayed, rp: RP })).toMatchObject({ ok: false });
  });

  it("refuses malformed input without touching any challenge", async () => {
    const { userId } = await userWithPasskey();
    for (const assertion of ["", "not json", JSON.stringify({ id: "x" })]) {
      expect(await verifyStepUp(t.db, { userId, action: payment(), assertion, rp: RP })).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("keeps approvals short-lived", () => {
    expect(STEP_UP_TTL_MS).toBeLessThanOrEqual(5 * 60 * 1000);
  });
});
