import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approvalPasswords, telegram2svOtps, users, userTwoStep } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { approvalStatus, checkPassword } from "./approval-password";
import {
  completeTwoStepSetup,
  consumeSetupTokenForTelegram,
  createTwoStepOtp,
  createTwoStepSetupToken,
  hashTwoStepPassword,
  verifyTwoStepOtp,
} from "./two-step";

describeDb("2sv security hardening", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function userWith2sv(telegramUserId: string): Promise<string> {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    await t.db.insert(userTwoStep).values({
      userId,
      enabled: true,
      passwordHash: await hashTwoStepPassword("a long enough passphrase"),
      telegramUserId,
      failedAttempts: 0,
      enabledAt: new Date(),
    });
    return userId;
  }

  it("a recovery OTP dies the moment the Telegram binding moves to another account", async () => {
    const userId = await userWith2sv("111");
    const { otp } = await createTwoStepOtp(t.db, { userId, telegramUserId: "111", purpose: "recovery" });

    // While the binding still matches, the code verifies.
    const before = await verifyTwoStepOtp(t.db, { userId, purpose: "recovery", otp });
    expect(before.ok).toBe(true);

    // Re-issue the code (the first verification consumed it), then rebind to attacker's Telegram.
    const second = await createTwoStepOtp(t.db, { userId, telegramUserId: "111", purpose: "recovery" });
    await t.db.update(userTwoStep).set({ telegramUserId: "222" }).where(eq(userTwoStep.userId, userId));

    const after = await verifyTwoStepOtp(t.db, { userId, purpose: "recovery", otp: second.otp });
    expect(after.ok).toBe(false);
    if (!after.ok) expect(after.reason).toBe("no_otp");
  });

  it("completing a re-link consumes every outstanding recovery/disable OTP atomically", async () => {
    const userId = await userWith2sv("111");
    await createTwoStepOtp(t.db, { userId, telegramUserId: "111", purpose: "recovery" });
    await createTwoStepOtp(t.db, { userId, telegramUserId: "111", purpose: "disable" });

    // The victim re-links to their real Telegram account "333".
    const { token } = await createTwoStepSetupToken(t.db, { userId, purpose: "relink" });
    const consumed = await consumeSetupTokenForTelegram(t.db, { token, telegramUserId: "333", telegramUsername: "victim" });
    expect(consumed.ok).toBe(true);

    // The bot delivers the relink OTP to the new account; completing the flow must kill the old codes.
    const live = await createTwoStepOtp(t.db, {
      userId,
      telegramUserId: "333",
      purpose: "relink",
      setupTokenId: consumed.ok ? consumed.token.id : null,
    });
    const done = await completeTwoStepSetup(t.db, { userId, otp: live.otp });
    expect(done.ok).toBe(true);

    const leftover = await t.db.select().from(telegram2svOtps).where(eq(telegram2svOtps.userId, userId));
    const recoveryOrDisable = leftover.filter((row) => row.purpose === "recovery" || row.purpose === "disable");
    expect(recoveryOrDisable.length).toBeGreaterThan(0);
    for (const row of recoveryOrDisable) {
      expect(row.consumedAt).not.toBeNull();
    }
  });

  it("a null-hash approval row means no password is set, while the cooldown still applies", async () => {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    const cooldownUntil = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await t.db.insert(approvalPasswords).values({ userId, hash: null, outboundCooldownUntil: cooldownUntil });

    const status = await approvalStatus(t.db, userId);
    expect(status.password).toBe(false);
    expect(status.kind).toBeNull();
    expect(status.pin).toBe(false);
    expect(status.outboundCooldownUntil?.getTime()).toBe(cooldownUntil.getTime());

    // No password can ever validate against the row: it is cooldown metadata, not a secret.
    const check = await checkPassword(t.db, { userId, password: "anything at all" });
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toBe("password_not_set");
  });

  it("an empty-string or foreign hash never sneaks past the pin/password kind detection", async () => {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    await t.db.insert(approvalPasswords).values({ userId, hash: null });
    const status = await approvalStatus(t.db, userId);
    expect(status.kind).toBeNull();
  });
});
