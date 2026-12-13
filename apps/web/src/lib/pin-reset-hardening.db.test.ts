import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { passkeys, users, verifications } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import {
  createPinResetOtp,
  isPinResetEnrollmentRestricted,
  markPinResetEnrollmentRestriction,
  PIN_RESET_OTP_MAX_GUESSES,
  verifyAndConsumePinResetOtp,
} from "./approval-password";
import { completeTwoFactorEnrollment, hashMfaPassword } from "./mfa";
import { completePinReset } from "./payment-pin";
import { userMfaSettings } from "@/db/schema";
import { softPasskey } from "./testing/webauthn";
import { createStepUp, type StepUpRp } from "./step-up";

const RP: StepUpRp = { rpId: "localhost", origin: "http://localhost:3000" };

describeDb("PIN-reset hardening (Batch 2A)", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function freshUser(): Promise<string> {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    return userId;
  }

  it("consumes a correct Reset-PIN OTP exactly once", async () => {
    const userId = await freshUser();
    const now = new Date();
    const code = await createPinResetOtp(t.db, userId, now);
    expect(await verifyAndConsumePinResetOtp(t.db, { userId, code, now })).toBe(true);
    // Single-use: a replay of the same code fails immediately.
    expect(await verifyAndConsumePinResetOtp(t.db, { userId, code, now })).toBe(false);
  });

  it("survives four wrong guesses but the fifth destroys the OTP outright", async () => {
    const userId = await freshUser();
    const now = new Date();
    const code = await createPinResetOtp(t.db, userId, now);
    const wrong = code === "000000" ? "000001" : "000000";

    for (let i = 0; i < PIN_RESET_OTP_MAX_GUESSES - 1; i++) {
      expect(await verifyAndConsumePinResetOtp(t.db, { userId, code: wrong, now })).toBe(false);
    }
    // After four misses the right code still works: the owner is not locked out of their own reset.
    expect(await verifyAndConsumePinResetOtp(t.db, { userId, code, now })).toBe(true);

    // A fresh OTP: the fifth wrong guess burns it, and even the right code is then dead.
    const code2 = await createPinResetOtp(t.db, userId, now);
    const wrong2 = code2 === "000000" ? "000001" : "000000";
    for (let i = 0; i < PIN_RESET_OTP_MAX_GUESSES; i++) {
      expect(await verifyAndConsumePinResetOtp(t.db, { userId, code: wrong2, now })).toBe(false);
    }
    expect(await verifyAndConsumePinResetOtp(t.db, { userId, code: code2, now })).toBe(false);
  });

  it("still verifies legacy two-part OTP rows written before failure counting", async () => {
    const userId = await freshUser();
    const now = new Date();
    const code = await createPinResetOtp(t.db, userId, now);
    // Simulate a wrong guess against a legacy row: value has only salt:digest, no counter.
    expect(await verifyAndConsumePinResetOtp(t.db, { userId, code: code === "111111" ? "111112" : "111111", now })).toBe(false);
    expect(await verifyAndConsumePinResetOtp(t.db, { userId, code, now })).toBe(true);
  });

  it("tracks the email-code enrollment restriction for exactly the 24h cooldown window", async () => {
    const userId = await freshUser();
    const now = new Date();
    expect(await isPinResetEnrollmentRestricted(t.db, userId, now)).toBe(false);
    await markPinResetEnrollmentRestriction(t.db, userId, now);
    expect(await isPinResetEnrollmentRestricted(t.db, userId, now)).toBe(true);
    expect(await isPinResetEnrollmentRestricted(t.db, userId, new Date(now.getTime() + 23 * 60 * 60 * 1000))).toBe(true);
    expect(await isPinResetEnrollmentRestricted(t.db, userId, new Date(now.getTime() + 25 * 60 * 60 * 1000))).toBe(false);
  });

  it("marks the enrollment restriction on an email-OTP PIN reset but never on a passkey reset", async () => {
    const now = new Date();

    // Email-OTP path (no passkey enrolled): the restriction marker must be written.
    const otpUser = await freshUser();
    const otp = await createPinResetOtp(t.db, otpUser, now);
    const otpReset = await completePinReset(t.db, { userId: otpUser, newPin: "482910", otp, rp: RP, now });
    expect(otpReset.ok).toBe(true);
    expect(await isPinResetEnrollmentRestricted(t.db, otpUser, now)).toBe(true);

    // Passkey path: the passkey proves a stronger credential than the inbox, so no restriction.
    const passkeyUser = await freshUser();
    const key = softPasskey();
    await t.db.insert(passkeys).values({
      id: randomUUID(),
      userId: passkeyUser,
      credentialID: key.credentialId,
      publicKey: key.publicKeyBase64,
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
      transports: "internal",
    });
    const started = await createStepUp(t.db, { userId: passkeyUser, action: { type: "password" }, rp: RP });
    if (!started.ok) throw new Error("step-up did not start");
    const assertion = await key.assert({ challenge: started.options.challenge, origin: RP.origin, rpId: RP.rpId });
    const passkeyReset = await completePinReset(t.db, { userId: passkeyUser, newPin: "482910", passkeyAssertion: assertion, rp: RP, now });
    expect(passkeyReset.ok).toBe(true);
    expect(await isPinResetEnrollmentRestricted(t.db, passkeyUser, now)).toBe(false);
  });

  it("refuses to re-complete 2FA enrollment on an already-enabled account", async () => {
    const userId = await freshUser();
    const now = new Date();
    await t.db.insert(userMfaSettings).values({
      userId,
      enabled: true,
      totpSecretEnc: "v1:00:00:00",
      totpVerifiedAt: now,
      securityPasswordHash: await hashMfaPassword("correct horse battery staple"),
      enabledAt: now,
    });
    const result = await completeTwoFactorEnrollment(t.db, { userId, sessionId: randomUUID(), now });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("already_enabled");
  });

  it("marks enrollment restriction rows apart from OTP rows so they never collide", async () => {
    const userId = await freshUser();
    const now = new Date();
    await markPinResetEnrollmentRestriction(t.db, userId, now);
    const rows = await t.db.select().from(verifications).where(eq(verifications.identifier, `pin-reset-restrict:${userId}`));
    expect(rows).toHaveLength(1);
    // Re-marking replaces rather than stacking rows.
    await markPinResetEnrollmentRestriction(t.db, userId, now);
    const after = await t.db.select().from(verifications).where(eq(verifications.identifier, `pin-reset-restrict:${userId}`));
    expect(after).toHaveLength(1);
  });
});
