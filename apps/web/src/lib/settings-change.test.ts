import { describe, expect, it } from "vitest";
import { checkDraft, sameSettings, toDraft, weakens, type SettingsDraft } from "./settings-change";
import type { Settings } from "./api/contract";

const current: Settings = {
  dailyLimit: "500",
  passkeyThreshold: "10",
  socialPayLimit: "20",
  xReplies: false,
  applyLimitsInternal: false,
  telegramBot: false,
};

const draft = (over: Partial<SettingsDraft> = {}): SettingsDraft => ({
  dailyLimit: "500",
  passkeyThreshold: "10",
  socialPayLimit: "20",
  xReplies: false,
  ...over,
});

describe("checkDraft", () => {
  it("accepts a valid draft and tidies the amounts", () => {
    expect(checkDraft(draft({ dailyLimit: "1 000", passkeyThreshold: "25.", xReplies: true }))).toEqual({
      ok: true,
      next: {
        dailyLimit: "1000",
        passkeyThreshold: "25",
        socialPayLimit: "20",
        xReplies: true,
        applyLimitsInternal: false,
        xReplyLimit: null,
        telegramPerTxLimit: null,
        appLockEnabled: true,
        appLockTimeoutMinutes: 30,
        showPublicPendingOnX: true,
      },
    });
  });

  it("explains each problem the API would refuse", () => {
    expect(checkDraft(draft({ dailyLimit: "abc" }))).toMatchObject({ ok: false, dailyLimit: "Enter an amount like 250." });
    expect(checkDraft(draft({ dailyLimit: "2000000" }))).toMatchObject({ dailyLimit: "Up to 1,000,000 USDC." });
    expect(checkDraft(draft({ dailyLimit: "50", passkeyThreshold: "60" }))).toMatchObject({
      passkeyThreshold: "Keep this at or below your daily limit.",
    });
    expect(checkDraft(draft({ socialPayLimit: "600" }))).toMatchObject({
      socialPayLimit: "Keep this at or below your daily limit.",
    });
    expect(checkDraft(draft({ socialPayLimit: "" }))).toMatchObject({ socialPayLimit: "Enter an amount like 20." });
  });

  it("validates a custom channel limit against the daily limit, and skips it when inheriting", () => {
    expect(checkDraft(draft({ xCustomLimit: true, xReplyLimit: "600" }))).toMatchObject({
      ok: false,
      xReplyLimit: "Keep this at or below your daily limit.",
    });
    // Custom limit off: the stale typed value is ignored and the wire sends null (inherit).
    const off = checkDraft(draft({ xCustomLimit: false, xReplyLimit: "9999" }));
    expect(off.ok).toBe(true);
    if (off.ok) expect(off.next.xReplyLimit).toBeNull();
    const on = checkDraft(draft({ telegramCustomLimit: true, telegramPerTxLimit: "30", telegramDailyLimit: "100" }));
    expect(on.ok).toBe(true);
    if (on.ok) expect(on.next.telegramPerTxLimit).toBe("30");
  });

  it("allows a zero limit, which stops sending", () => {
    expect(checkDraft(draft({ dailyLimit: "0", passkeyThreshold: "0", socialPayLimit: "0" })).ok).toBe(true);
  });

  it("accepts daily limits up to 1,000,000 USDC and rejects anything above", () => {
    expect(checkDraft(draft({ dailyLimit: "100000" })).ok).toBe(true);
    expect(checkDraft(draft({ dailyLimit: "1000000", passkeyThreshold: "1000000", socialPayLimit: "1000000" })).ok).toBe(true);
    expect(checkDraft(draft({ dailyLimit: "1000000.01" }))).toMatchObject({ ok: false, dailyLimit: "Up to 1,000,000 USDC." });
    // Telegram's rolling daily cap and web-approval floor live under the same ceiling.
    expect(checkDraft(draft({ telegramDailyLimit: "2000000" }))).toMatchObject({ telegramDailyLimit: "Up to 1,000,000 USDC." });
    expect(checkDraft(draft({ telegramRequireWebApprovalAbove: "2000000" }))).toMatchObject({
      telegramRequireWebApprovalAbove: "Up to 1,000,000 USDC.",
    });
  });
});

describe("toDraft", () => {
  it("maps stored overrides to the custom-limit toggles, and inheritance to null", () => {
    expect(toDraft(current)).toMatchObject({ xCustomLimit: false, telegramCustomLimit: false });
    expect(
      toDraft({ ...current, xReplyLimit: "15", telegramPerTxLimit: "30" }),
    ).toMatchObject({ xCustomLimit: true, xReplyLimit: "15", telegramCustomLimit: true, telegramPerTxLimit: "30" });
  });
});

describe("weakens", () => {
  it("is true for raising any limit", () => {
    expect(weakens(current, { ...current, dailyLimit: "600" })).toBe(true);
    // The deprecated passkey threshold is pinned to 0 server-side; a client-sent value changes nothing.
    expect(weakens(current, { ...current, passkeyThreshold: "20" })).toBe(false);
    expect(weakens(current, { ...current, socialPayLimit: "25" })).toBe(true);
    expect(weakens({ ...current, xReplyLimit: "15", xReplies: true }, { ...current, xReplyLimit: "16", xReplies: true })).toBe(true);
  });

  it("is false for lowering limits or switching protections on", () => {
    expect(weakens(current, { ...current, dailyLimit: "100", passkeyThreshold: "5", socialPayLimit: "5" })).toBe(false);
    expect(weakens(current, { ...current, applyLimitsInternal: true })).toBe(false);
    expect(weakens({ ...current, xReplyLimit: "30", xReplies: true }, { ...current, xReplyLimit: "10", xReplies: true })).toBe(false);
  });

  it("is true for enabling a channel and false for disabling it", () => {
    expect(weakens(current, { ...current, xReplies: true })).toBe(true);
    expect(weakens({ ...current, xReplies: true }, current)).toBe(false);
    expect(weakens(current, { ...current, telegramBot: true })).toBe(true);
    expect(weakens({ ...current, telegramBot: true }, current)).toBe(false);
  });

  it("is true for turning internal limits off", () => {
    expect(weakens({ ...current, applyLimitsInternal: true }, current)).toBe(true);
  });

  it("is true when removing an override would raise the effective channel cap, false when it lowers it", () => {
    // X on, custom 15 over global 20: dropping the override raises the cap 15 -> 20.
    const withCustom = { ...current, xReplies: true, xReplyLimit: "15" };
    expect(weakens(withCustom, { ...withCustom, xReplyLimit: null })).toBe(true);
    // Custom 30 over global 20: dropping it lowers the cap 30 -> 20.
    const withHigh = { ...current, xReplies: true, xReplyLimit: "30" };
    expect(weakens(withHigh, { ...withHigh, xReplyLimit: null })).toBe(false);
  });

  it("is true when raising the global social limit lifts an inheriting channel, false when overridden", () => {
    // X on inheriting: global 20 -> 30 raises the X cap too.
    expect(weakens({ ...current, xReplies: true }, { ...current, xReplies: true, socialPayLimit: "30" })).toBe(true);
    // X on with override 15: global 20 -> 30 leaves the X cap at 15, but the global raise itself still weakens.
    expect(
      weakens({ ...current, xReplies: true, xReplyLimit: "15" }, { ...current, xReplies: true, xReplyLimit: "15", socialPayLimit: "30" }),
    ).toBe(true);
  });
});

describe("sameSettings", () => {
  it("compares amounts by value, treating missing and null overrides as the same", () => {
    expect(sameSettings(current, { ...current, dailyLimit: "500.0" })).toBe(true);
    // Deprecated: the stored threshold is pinned to "0", so a stale client value is not a change.
    expect(sameSettings(current, { ...current, passkeyThreshold: "11" })).toBe(true);
    expect(sameSettings(current, { ...current, socialPayLimit: "21" })).toBe(false);
    expect(sameSettings(current, { ...current, xReplyLimit: null })).toBe(true);
    expect(sameSettings({ ...current, xReplyLimit: "15" }, { ...current, xReplyLimit: "15.0" })).toBe(true);
    expect(sameSettings({ ...current, xReplyLimit: "15" }, current)).toBe(false);
  });
});
