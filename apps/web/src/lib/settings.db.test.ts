import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { identities, passkeys, settings, settingsAudit, userMfaSettings, users } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { storePassword } from "./approval-password";
import { completeTwoFactorEnrollment } from "./mfa";
import { DEFAULT_POLICY } from "./policy";
import {
  DEFAULT_SOCIAL_PAY_LIMIT_UNITS,
  DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS,
  DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS,
  getEffectiveSocialLimit,
  getSettings,
  MAX_DAILY_LIMIT_UNITS,
  updateSettings,
  type UserSettings,
} from "./settings";
import { createStepUp, type StepUpRp } from "./step-up";
import { softPasskey, type SoftPasskey } from "./testing/webauthn";

const RP: StepUpRp = { rpId: "localhost", origin: "http://localhost:3000" };

describeDb("settings", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  let counter = 0;
  async function user(withPasskey = true): Promise<{ userId: string; key?: SoftPasskey }> {
    const userId = randomUUID();
    await t.db.insert(users).values({ id: userId, name: "T", email: `${userId}@example.com` });
    if (!withPasskey) return { userId };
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

  /** The approval the server expects for `next`: bound to the same fully-resolved action. */
  async function approve(userId: string, key: SoftPasskey, next: UserSettings) {
    const started = await createStepUp(t.db, {
      userId,
      action: {
        type: "settings",
        dailyLimitUnits: next.dailyLimit,
        passkeyThresholdUnits: next.passkeyThreshold,
        socialPayLimitUnits: next.socialPayLimit,
        xReplies: next.xReplies,
        applyLimitsInternal: Boolean(next.applyLimitsInternal),
        xReplyLimitUnits: next.xReplyLimit ?? null,
        telegramBot: next.telegramBot,
        telegramPerTxLimitUnits: next.telegramPerTxLimit ?? null,
        telegramDailyLimitUnits: next.telegramDailyLimit,
        telegramRequireWebApprovalAboveUnits: next.telegramRequireWebApprovalAbove,
        appLockEnabled: next.appLockEnabled ?? true,
        appLockTimeoutMinutes: (next.appLockTimeoutMinutes ?? 30) as 30 | 60 | 120 | 300,
      },
      rp: RP,
    });
    if (!started.ok) throw new Error(started.reason);
    return key.assert({ challenge: started.options.challenge, origin: RP.origin, rpId: RP.rpId, counter: ++counter });
  }

  const defaults: UserSettings = {
    dailyLimit: DEFAULT_POLICY.dailyLimit,
    passkeyThreshold: DEFAULT_POLICY.passkeyThreshold,
    socialPayLimit: DEFAULT_SOCIAL_PAY_LIMIT_UNITS,
    xReplies: false,
    applyLimitsInternal: false,
    xReplyLimit: null,
    telegramBot: false,
    telegramBotFrom: null,
    telegramPerTxLimit: null,
    telegramDailyLimit: DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS,
    telegramRequireWebApprovalAbove: DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS,
    selectedNetworkMode: "mainnet",
    appLockEnabled: true,
    appLockTimeoutMinutes: 30,
    showPublicPendingOnX: true,
  };

  async function linkX(userId: string) {
    await t.db
      .insert(identities)
      .values({ userId, platform: "x", accountId: String(1_000_000 + ++counter), username: `u${counter}` });
  }
  async function linkTelegram(userId: string) {
    await t.db
      .insert(identities)
      .values({ userId, platform: "telegram", accountId: String(2_000_000 + ++counter), username: `tg${counter}` });
  }

  const auditRows = async (userId: string) =>
    t.db.select().from(settingsAudit).where(eq(settingsAudit.userId, userId));

  it("starts every user on the defaults, social pay limit included", async () => {
    const { userId } = await user();
    expect(await getSettings(t.db, userId)).toEqual(defaults);
  });

  it("applies pure tightening instantly, with no approval, and logs it", async () => {
    const { userId } = await user();
    const next = {
      ...defaults,
      dailyLimit: defaults.dailyLimit / 2n,
      passkeyThreshold: 0n,
      socialPayLimit: 5_000_000n,
    };
    expect(await updateSettings(t.db, { userId, next, rp: RP })).toEqual({ ok: true, settings: next });
    expect(await getSettings(t.db, userId)).toEqual(next);
    const rows = await auditRows(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].approved).toBe(false);
    expect(rows[0].changes).toMatchObject({
      dailyLimitUnits: { from: defaults.dailyLimit.toString(), to: next.dailyLimit.toString() },
      socialPayLimitUnits: { from: defaults.socialPayLimit.toString(), to: next.socialPayLimit.toString() },
    });
  });

  it("needs an approval to raise the daily limit, the threshold, or the social pay limit", async () => {
    const { userId } = await user();
    for (const next of [
      { ...defaults, dailyLimit: defaults.dailyLimit + 1n },
      { ...defaults, passkeyThreshold: defaults.passkeyThreshold + 1n },
      { ...defaults, socialPayLimit: defaults.socialPayLimit + 1n },
    ]) {
      expect(await updateSettings(t.db, { userId, next, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    }
    expect(await getSettings(t.db, userId)).toEqual(defaults);
  });

  it("applies a loosening change approved with a passkey for exactly those values", async () => {
    const { userId, key } = await user();
    const next = {
      ...defaults,
      dailyLimit: defaults.dailyLimit * 2n,
      passkeyThreshold: defaults.passkeyThreshold * 2n,
      socialPayLimit: defaults.socialPayLimit * 2n,
    };
    const passkeyAssertion = await approve(userId, key!, next);
    expect(await updateSettings(t.db, { userId, next, approval: { passkeyAssertion }, rp: RP })).toEqual({
      ok: true,
      settings: next,
    });
    expect(await getSettings(t.db, userId)).toEqual(next);
    const rows = await auditRows(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].approved).toBe(true);
  });

  it("applies a loosening change approved with the password, and not with a wrong one", async () => {
    const { userId } = await user(false);
    await storePassword(t.db, { userId, password: "a long enough phrase" });
    const next = { ...defaults, dailyLimit: defaults.dailyLimit * 2n };
    expect(await updateSettings(t.db, { userId, next, approval: { password: "a wrong phrase" }, rp: RP })).toEqual({
      ok: false,
      reason: "password_invalid",
      attemptsLeft: 4,
    });
    expect(await getSettings(t.db, userId)).toEqual(defaults);
    expect(await updateSettings(t.db, { userId, next, approval: { password: "a long enough phrase" }, rp: RP })).toEqual({
      ok: true,
      settings: next,
    });
  });

  it("refuses an approval made for different values, including a different social pay limit", async () => {
    const { userId, key } = await user();
    const approvedFor = { ...defaults, socialPayLimit: defaults.socialPayLimit + 1n };
    const passkeyAssertion = await approve(userId, key!, approvedFor);
    const sneaky = { ...defaults, socialPayLimit: MAX_DAILY_LIMIT_UNITS };
    expect(await updateSettings(t.db, { userId, next: sneaky, approval: { passkeyAssertion }, rp: RP })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await getSettings(t.db, userId)).toEqual(defaults);
  });

  it("rejects out-of-bound values: threshold above daily, daily above cap, social above daily, negative", async () => {
    const { userId } = await user();
    const bad: UserSettings[] = [
      { ...defaults, passkeyThreshold: defaults.dailyLimit + 1n },
      { ...defaults, dailyLimit: MAX_DAILY_LIMIT_UNITS + 1n },
      { ...defaults, socialPayLimit: defaults.dailyLimit + 1n },
      { ...defaults, socialPayLimit: -1n },
      { ...defaults, xReplyLimit: defaults.dailyLimit + 1n },
      { ...defaults, telegramPerTxLimit: defaults.dailyLimit + 1n },
      { ...defaults, telegramDailyLimit: MAX_DAILY_LIMIT_UNITS + 1n },
    ];
    for (const next of bad) {
      expect(await updateSettings(t.db, { userId, next, rp: RP })).toEqual({ ok: false, reason: "invalid" });
    }
    // The ceiling itself is allowed: 1,000,000 USDC passes bounds and lands on the approval gate.
    expect(
      await updateSettings(t.db, { userId, next: { ...defaults, dailyLimit: MAX_DAILY_LIMIT_UNITS }, rp: RP }),
    ).toEqual({ ok: false, reason: "approval_required" });
    expect(await getSettings(t.db, userId)).toEqual(defaults);
  });

  it("treats a mixed change (one value up, another down) as weakening", async () => {
    const { userId } = await user();
    const next = { ...defaults, dailyLimit: defaults.dailyLimit + 1n, passkeyThreshold: 0n };
    expect(await updateSettings(t.db, { userId, next, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
  });

  it("enables X replies only with a linked account and an approval, disables them instantly", async () => {
    const { userId, key } = await user();
    const on = { ...defaults, xReplies: true };
    expect(await updateSettings(t.db, { userId, next: on, rp: RP })).toEqual({ ok: false, reason: "x_not_linked" });
    await linkX(userId);
    expect(await updateSettings(t.db, { userId, next: on, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    // An approval for the same limits with X replies off doesn't switch them on.
    const offApproval = await approve(userId, key!, { ...defaults, dailyLimit: defaults.dailyLimit + 1n });
    expect(
      await updateSettings(t.db, {
        userId,
        next: { ...on, dailyLimit: defaults.dailyLimit + 1n },
        approval: { passkeyAssertion: offApproval },
        rp: RP,
      }),
    ).toEqual({ ok: false, reason: "passkey_invalid" });
    const passkeyAssertion = await approve(userId, key!, on);
    const at = new Date("2026-10-28T09:00:00Z");
    expect(await updateSettings(t.db, { userId, next: on, approval: { passkeyAssertion }, rp: RP, now: at })).toEqual({
      ok: true,
      settings: on,
    });
    expect(await getSettings(t.db, userId)).toEqual(on);
    expect(await startOf(userId)).toEqual(at);
    // Switching them off is a lockdown: instant, no approval, and the timestamp clears.
    expect(await updateSettings(t.db, { userId, next: defaults, rp: RP })).toMatchObject({ ok: true });
    expect(await startOf(userId)).toBeNull();
  });

  const startOf = async (userId: string) =>
    (await t.db.select({ from: settings.xRepliesFrom }).from(settings).where(eq(settings.userId, userId)))[0]?.from ?? null;
  const tgStartOf = async (userId: string) =>
    (await t.db.select({ from: settings.telegramBotFrom }).from(settings).where(eq(settings.userId, userId)))[0]?.from ?? null;

  it("keeps when X replies went on while they stay on, even across instant tightenings", async () => {
    const { userId, key } = await user();
    await linkX(userId);
    const on = { ...defaults, xReplies: true };
    const at = new Date("2026-10-28T10:00:00Z");
    await updateSettings(t.db, { userId, next: on, approval: { passkeyAssertion: await approve(userId, key!, on) }, rp: RP, now: at });
    // Lowering a limit applies instantly and leaves the switch and its start alone.
    const lowered = { ...on, socialPayLimit: 5_000_000n };
    expect(await updateSettings(t.db, { userId, next: lowered, rp: RP, now: new Date() })).toMatchObject({ ok: true });
    expect(await startOf(userId)).toEqual(at);
  });

  it("enables Telegram bot only with a linked account and an approval, disables it instantly", async () => {
    const { userId, key } = await user();
    const on = { ...defaults, telegramBot: true };
    expect(await updateSettings(t.db, { userId, next: on, rp: RP })).toEqual({ ok: false, reason: "telegram_not_linked" });
    await linkTelegram(userId);
    expect(await updateSettings(t.db, { userId, next: on, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    const at = new Date("2026-10-28T11:00:00Z");
    const approved = await approve(userId, key!, on);
    expect(await updateSettings(t.db, { userId, next: on, approval: { passkeyAssertion: approved }, rp: RP, now: at })).toMatchObject({
      ok: true,
    });
    expect(await tgStartOf(userId)).toEqual(at);
    expect(await updateSettings(t.db, { userId, next: defaults, rp: RP })).toMatchObject({ ok: true });
    expect(await tgStartOf(userId)).toBeNull();
  });

  it("turns internal limits on instantly but asks approval to turn them off", async () => {
    const { userId, key } = await user();
    const internal = { ...defaults, applyLimitsInternal: true };
    expect(await updateSettings(t.db, { userId, next: internal, rp: RP })).toEqual({ ok: true, settings: internal });
    expect(await updateSettings(t.db, { userId, next: defaults, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    const approved = await approve(userId, key!, defaults);
    expect(await updateSettings(t.db, { userId, next: defaults, approval: { passkeyAssertion: approved }, rp: RP })).toEqual({
      ok: true,
      settings: defaults,
    });
  });

  it("inherits the global social limit with a null override, and the override wins when set", async () => {
    const { userId } = await user();
    const s = await getSettings(t.db, userId);
    // Channel off -> zero, never unlimited.
    expect(getEffectiveSocialLimit(s, "x")).toBe(0n);
    expect(getEffectiveSocialLimit(s, "telegram")).toBe(0n);
    const on = { ...s, xReplies: true, telegramBot: true };
    expect(getEffectiveSocialLimit(on, "x")).toBe(DEFAULT_SOCIAL_PAY_LIMIT_UNITS);
    expect(getEffectiveSocialLimit(on, "telegram")).toBe(DEFAULT_SOCIAL_PAY_LIMIT_UNITS);
    // Explicit override beats the global, then the daily limit caps both.
    expect(getEffectiveSocialLimit({ ...on, xReplyLimit: 7_000_000n }, "x")).toBe(7_000_000n);
    expect(getEffectiveSocialLimit({ ...on, socialPayLimit: 900_000_000n }, "x")).toBe(on.dailyLimit);
    // Zero or below caps every social payment at nothing, never unlimited.
    expect(getEffectiveSocialLimit({ ...on, socialPayLimit: 0n }, "x")).toBe(0n);
    expect(getEffectiveSocialLimit({ ...on, socialPayLimit: 0n, dailyLimit: 0n }, "telegram")).toBe(0n);
    expect(getEffectiveSocialLimit({ ...on, xReplyLimit: -1n }, "x")).toBe(0n);
    expect(getEffectiveSocialLimit({ ...on, xReplyLimit: 0n }, "x")).toBe(0n);
  });

  it("persists channel overrides across updates while inherited channels track the global", async () => {
    const { userId, key } = await user();
    await linkX(userId);
    // Turn X on with an explicit 15 USDC override (raises the cap... wait, 15 < 20 lowers it: instant).
    const custom = { ...defaults, xReplies: true, xReplyLimit: 15_000_000n };
    // Enabling the channel itself still needs the approval.
    expect(await updateSettings(t.db, { userId, next: custom, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    expect(
      await updateSettings(t.db, { userId, next: custom, approval: { passkeyAssertion: await approve(userId, key!, custom) }, rp: RP }),
    ).toMatchObject({ ok: true });
    // Raising the global social limit needs an approval; the overridden channel then stays on its custom value.
    const raised = { ...custom, socialPayLimit: 30_000_000n };
    expect(await updateSettings(t.db, { userId, next: raised, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    expect(
      await updateSettings(t.db, { userId, next: raised, approval: { passkeyAssertion: await approve(userId, key!, raised) }, rp: RP }),
    ).toMatchObject({ ok: true });
    const s = await getSettings(t.db, userId);
    expect(getEffectiveSocialLimit(s, "x")).toBe(15_000_000n);
    expect(getEffectiveSocialLimit(s, "telegram")).toBe(0n); // telegram off
    expect(getEffectiveSocialLimit({ ...s, telegramBot: true }, "telegram")).toBe(30_000_000n);
  });

  it("requires approval to drop an override that raises the channel cap, but not one that lowers it", async () => {
    const { userId, key } = await user();
    await linkX(userId);
    const custom = { ...defaults, xReplies: true, xReplyLimit: 15_000_000n };
    await updateSettings(t.db, { userId, next: custom, approval: { passkeyAssertion: await approve(userId, key!, custom) }, rp: RP });
    // Removing the 15 override inherits 20: the X cap rises, so it needs an approval.
    const inherit = { ...custom, xReplyLimit: null };
    expect(await updateSettings(t.db, { userId, next: inherit, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    // With a higher-than-global override, removing it tightens the cap: instant.
    const high = { ...custom, xReplyLimit: 50_000_000n };
    const approvedHigh = await approve(userId, key!, high);
    expect(await updateSettings(t.db, { userId, next: high, approval: { passkeyAssertion: approvedHigh }, rp: RP })).toMatchObject({
      ok: true,
    });
    const drop = { ...high, xReplyLimit: null };
    expect(await updateSettings(t.db, { userId, next: drop, rp: RP })).toMatchObject({ ok: true });
    expect((await getSettings(t.db, userId)).xReplyLimit ?? null).toBeNull();
  });

  it("counts a consumed 2FA step-up as the approval for a loosening change", async () => {
    const { userId } = await user();
    const next = { ...defaults, dailyLimit: defaults.dailyLimit * 2n };
    expect(await updateSettings(t.db, { userId, next, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    // Reaching updateSettings past requireTwoFactorStepUp means a TOTP/password challenge just passed.
    expect(await updateSettings(t.db, { userId, next, rp: RP, mfaVerified: true })).toEqual({ ok: true, settings: next });
    expect(await getSettings(t.db, userId)).toEqual(next);
    const rows = await auditRows(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].approved).toBe(true);
  });

  it("locks X replies and Telegram bot off the moment 2FA enrollment completes", async () => {
    const { userId, key } = await user();
    await linkX(userId);
    await linkTelegram(userId);
    const on = { ...defaults, xReplies: true, telegramBot: true };
    const approved = await approve(userId, key!, on);
    expect(await updateSettings(t.db, { userId, next: on, approval: { passkeyAssertion: approved }, rp: RP })).toMatchObject({
      ok: true,
    });
    expect(await startOf(userId)).not.toBeNull();
    expect(await tgStartOf(userId)).not.toBeNull();

    // Enrollment pending: a verified TOTP secret plus the passkey user() already added.
    await t.db.insert(userMfaSettings).values({ userId, totpSecretEnc: "v1:test", totpVerifiedAt: new Date() });
    expect(await completeTwoFactorEnrollment(t.db, { userId })).toMatchObject({ ok: true });

    const row = (await t.db.select().from(settings).where(eq(settings.userId, userId)))[0];
    expect(row.xRepliesFrom).toBeNull();
    expect(row.telegramBotFrom).toBeNull();
    const audit = (await auditRows(userId)).at(-1);
    expect(audit?.changes).toMatchObject({ xReplies: { from: true, to: false }, telegramBot: { from: true, to: false } });
  });

  it("applies a telegram override as a normal value, inheriting when null", async () => {
    const { userId, key } = await user();
    await linkTelegram(userId);
    const on = { ...defaults, telegramBot: true, telegramPerTxLimit: 12_000_000n };
    expect(
      await updateSettings(t.db, { userId, next: on, approval: { passkeyAssertion: await approve(userId, key!, on) }, rp: RP }),
    ).toMatchObject({ ok: true });
    const s = await getSettings(t.db, userId);
    expect(getEffectiveSocialLimit(s, "telegram")).toBe(12_000_000n);
    // Clearing it to null inherits the global, 12 -> 20 raises the cap, so approval is needed.
    const inherit = { ...on, telegramPerTxLimit: null };
    expect(await updateSettings(t.db, { userId, next: inherit, rp: RP })).toEqual({ ok: false, reason: "approval_required" });
    expect(
      await updateSettings(t.db, { userId, next: inherit, approval: { passkeyAssertion: await approve(userId, key!, inherit) }, rp: RP }),
    ).toMatchObject({ ok: true });
    expect((await getSettings(t.db, userId)).telegramPerTxLimit ?? null).toBeNull();
  });
});
