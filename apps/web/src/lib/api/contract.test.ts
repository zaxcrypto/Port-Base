import { describe, expect, it } from "vitest";
import {
  apiErrorBody,
  claimableResponse,
  claimLinkResponse,
  claimRequest,
  linkedClaimableResponse,
  linkedClaimRequest,
  paymentSchema,
  sendRequest,
  settingsUpdateRequest,
  stepUpRequest,
  usdcAmount,
} from "./contract";

const KEY = "5b0c8a52-4c39-4a8e-9d1e-3f1d2b7c9a10";

describe("usdcAmount", () => {
  it("accepts whole and fractional amounts up to 6 places", () => {
    for (const ok of ["1", "12.5", "0.000001", "1000000"]) expect(usdcAmount.safeParse(ok).success).toBe(true);
  });

  it("rejects zero, negatives, exponents and more than 6 places", () => {
    for (const bad of ["0", "0.0", "-1", "1e3", "1.0000001", "", " 1", "1.", ".5", "01"]) {
      expect(usdcAmount.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe("sendRequest", () => {
  it("accepts a handle, an amount, an idempotency key and the escrow options, on X unless it says otherwise", () => {
    expect(sendRequest.parse({ handle: "jack", amount: "12.5", idempotencyKey: KEY, refundDays: 7, replyClaim: false })).toEqual({
      platform: "x",
      handle: "jack",
      amount: "12.5",
      idempotencyKey: KEY,
      refundDays: 7,
      replyClaim: false,
    });
  });

  it("takes a refund time of 1 to 30 whole days", () => {
    const base = { handle: "jack", amount: "1", idempotencyKey: KEY, replyClaim: true };
    for (const refundDays of [1, 30]) expect(sendRequest.safeParse({ ...base, refundDays }).success).toBe(true);
    for (const refundDays of [0, 31, 2.5, "7"]) expect(sendRequest.safeParse({ ...base, refundDays }).success).toBe(false);
    expect(sendRequest.safeParse({ handle: "jack", amount: "1", idempotencyKey: KEY, refundDays: 7 }).success).toBe(false);
  });

  it("requires an idempotency key so a retried request never pays twice", () => {
    expect(sendRequest.safeParse({ handle: "jack", amount: "1" }).success).toBe(false);
    expect(sendRequest.safeParse({ handle: "jack", amount: "1", idempotencyKey: "not-a-uuid" }).success).toBe(false);
  });

  it("rejects handles with an @ or invalid characters", () => {
    expect(sendRequest.safeParse({ handle: "@jack", amount: "1", idempotencyKey: KEY }).success).toBe(false);
    expect(sendRequest.safeParse({ handle: "ja ck", amount: "1", idempotencyKey: KEY }).success).toBe(false);
  });

  it("checks the handle against the recipient's platform", () => {
    const base = { amount: "1", idempotencyKey: KEY, refundDays: 7, replyClaim: false };
    expect(sendRequest.safeParse({ ...base, platform: "farcaster", handle: "alice-b" }).success).toBe(true);
    expect(sendRequest.safeParse({ ...base, handle: "alice-b" }).success).toBe(false);
    expect(sendRequest.safeParse({ ...base, platform: "farcaster", handle: "Alice" }).success).toBe(false);
    expect(sendRequest.safeParse({ ...base, platform: "bluesky", handle: "alice" }).success).toBe(false);
  });

  it("offers claim by reply only for X recipients", () => {
    const base = { amount: "1", idempotencyKey: KEY, refundDays: 7, replyClaim: true };
    expect(sendRequest.safeParse({ ...base, handle: "jack" }).success).toBe(true);
    expect(sendRequest.safeParse({ ...base, platform: "farcaster", handle: "alice" }).success).toBe(false);
  });

  it("drops unknown fields instead of passing them through", () => {
    const parsed = sendRequest.parse({ handle: "jack", amount: "1", idempotencyKey: KEY, refundDays: 7, replyClaim: false, to: "0xdead" });
    expect(parsed).not.toHaveProperty("to");
  });
});

describe("paymentSchema", () => {
  const base = {
    id: "pay_1",
    direction: "sent",
    route: "escrow",
    status: "held",
    amount: "25",
    fee: "0.2",
    counterparty: { platform: "x", handle: "newuser", accountId: "2244994945" },
    createdAt: "2026-10-10T06:00:00.000Z",
    txHash: null,
    claimUrl: "https://dotspay.app/claim/abc",
    expiresAt: "2026-11-09T06:00:00.000Z",
  };

  it("accepts an escrowed payment with a claim link and expiry", () => {
    expect(paymentSchema.safeParse(base).success).toBe(true);
  });

  it("rejects a direct payment in an escrow-only status", () => {
    expect(paymentSchema.safeParse({ ...base, route: "direct", status: "held", claimUrl: null, expiresAt: null }).success).toBe(
      false,
    );
  });

  it("rejects an escrowed payment without an expiry", () => {
    expect(paymentSchema.safeParse({ ...base, expiresAt: null }).success).toBe(false);
  });

  it("accepts a Solana signature on wallet-transfer history", () => {
    expect(
      paymentSchema.safeParse({
        ...base,
        route: "wallet",
        status: "completed",
        chain: "solana",
        to: "So11111111111111111111111111111111111111112",
        counterparty: null,
        peer: null,
        txHash: "5".repeat(88),
      }).success,
    ).toBe(true);
  });
});

describe("apiErrorBody", () => {
  it("only allows known error codes", () => {
    expect(apiErrorBody.safeParse({ error: { code: "OVER_DAILY_LIMIT", message: "x" } }).success).toBe(true);
    expect(apiErrorBody.safeParse({ error: { code: "WHATEVER", message: "x" } }).success).toBe(false);
  });
});

describe("stepUpRequest", () => {
  it("describes a payment the same way /api/send will", () => {
    expect(stepUpRequest.parse({ type: "payment", handle: "jack", amount: "25", idempotencyKey: KEY })).toEqual({
      type: "payment",
      platform: "x",
      handle: "jack",
      amount: "25",
      idempotencyKey: KEY,
    });
  });

  it("describes a settings change", () => {
    const body = { type: "settings", dailyLimit: "500", passkeyThreshold: "10" };
    expect(stepUpRequest.parse(body)).toEqual(body);
    expect(stepUpRequest.safeParse({ ...body, dailyLimit: "-1" }).success).toBe(false);
  });

  it("rejects an unknown action", () => {
    expect(stepUpRequest.safeParse({ type: "withdraw", amount: "1" }).success).toBe(false);
  });

  it("accepts every settings field a save can carry - the save and the approval never diverge", () => {
    // Regression: the step-up schema was once a hand-copied subset of the save contract, so a save
    // carrying showPublicPendingOnX died as an invalid request before the passkey ceremony could start.
    // Both schemas now derive from one base; this maximal payload is what a real client sends.
    const save = {
      dailyLimit: "500",
      passkeyThreshold: "0",
      socialPayLimit: "20",
      xReplies: false,
      applyLimitsInternal: true,
      xReplyLimit: "10",
      telegramBot: false,
      telegramPerTxLimit: null,
      telegramDailyLimit: "100",
      telegramRequireWebApprovalAbove: "50",
      appLockEnabled: false,
      appLockTimeoutMinutes: 60 as const,
      showPublicPendingOnX: false,
    };
    expect(settingsUpdateRequest.safeParse(save).success).toBe(true);
    expect(stepUpRequest.safeParse({ type: "settings", ...save }).success).toBe(true);
  });

  it("stays strict: unknown keys and approval material are still refused", () => {
    const base = { type: "settings" as const, dailyLimit: "500" };
    expect(stepUpRequest.safeParse({ ...base, mysteryKey: true }).success).toBe(false);
    expect(stepUpRequest.safeParse({ ...base, passkeyAssertion: "x" }).success).toBe(false);
    expect(stepUpRequest.safeParse({ ...base, selectedNetworkMode: "testnet" }).success).toBe(false);
    expect(settingsUpdateRequest.safeParse({ dailyLimit: "500", mysteryKey: true }).success).toBe(false);
  });
});

describe("settingsUpdateRequest", () => {
  it("takes the full new settings, with a passkey approval when loosening", () => {
    const body = { dailyLimit: "500", passkeyThreshold: "10", passkeyAssertion: "{}" };
    expect(settingsUpdateRequest.parse(body)).toEqual(body);
    expect(settingsUpdateRequest.safeParse({ ...body, dailyLimit: "-5" }).success).toBe(false);
    // The deprecated threshold is optional and ignored, so a payload without it still parses.
    expect(settingsUpdateRequest.safeParse({ dailyLimit: "500" }).success).toBe(true);
  });
});

describe("claim contract", () => {
  it("takes a payment and an optional destination (omit it to claim into your Fazer wallet)", () => {
    expect(claimRequest.parse({ paymentId: KEY })).toEqual({ paymentId: KEY });
    expect(claimRequest.parse({ paymentId: KEY, destination: "0x000000000000000000000000000000000000b0b0" }).destination).toBeTruthy();
    expect(claimRequest.safeParse({ paymentId: KEY, destination: "0x12" }).success).toBe(false);
  });

  it("describes the claimable list and a claim link", () => {
    const item = { id: KEY, amount: "25", fee: "0.2", receive: "24.8", createdAt: "2026-10-10T06:00:00.000Z", expiresAt: "2026-11-09T06:00:00.000Z" };
    expect(claimableResponse.parse({ account: { platform: "x", accountId: "12", username: "jack" }, payments: [item] }).payments).toHaveLength(1);
    expect(claimableResponse.parse({ account: { platform: "farcaster", accountId: "3", username: "dwr" }, payments: [] }).account?.platform).toBe("farcaster");
    expect(claimableResponse.parse({ account: null, payments: [] }).account).toBeNull();
    const link = { payment: { id: KEY, platform: "x", handle: "jack", amount: "25", fee: "0.2", receive: "24.8", status: "held", expiresAt: "2026-11-09T06:00:00.000Z" } };
    expect(claimLinkResponse.parse(link)).toEqual(link);
    // A Farcaster username with a hyphen is fine on Farcaster, never on X.
    expect(claimLinkResponse.safeParse({ payment: { ...link.payment, platform: "farcaster", handle: "alice-b" } }).success).toBe(true);
    expect(claimLinkResponse.safeParse({ payment: { ...link.payment, handle: "alice-b" } }).success).toBe(false);
  });

  it("claims for a linked account by its platform and payment, with no destination: only ever the Fazer wallet", () => {
    expect(linkedClaimRequest.parse({ platform: "github", paymentId: KEY })).toEqual({ platform: "github", paymentId: KEY });
    expect(linkedClaimRequest.safeParse({ platform: "myspace", paymentId: KEY }).success).toBe(false);
    expect(linkedClaimRequest.safeParse({ platform: "x" }).success).toBe(false);
    // An address sent along is dropped, not obeyed.
    expect(linkedClaimRequest.parse({ platform: "x", paymentId: KEY, destination: "0x000000000000000000000000000000000000b0b0" })).toEqual({
      platform: "x",
      paymentId: KEY,
    });

    const item = { id: KEY, amount: "25", fee: "0.2", receive: "24.8", createdAt: "2026-10-10T06:00:00.000Z", expiresAt: "2026-11-09T06:00:00.000Z" };
    const listed = { accounts: [{ platform: "telegram", accountId: "123456789", username: "alice", payments: [item], lastDirect: null }] };
    expect(linkedClaimableResponse.parse(listed)).toEqual(listed);
    // With nothing waiting, the last payment that went straight to the wallet, at what arrived.
    const landed = { accounts: [{ ...listed.accounts[0], payments: [], lastDirect: { receive: "49.6", at: "2026-11-02T16:30:24.000Z" } }] };
    expect(linkedClaimableResponse.parse(landed)).toEqual(landed);
    expect(() => linkedClaimableResponse.parse({ accounts: [{ ...landed.accounts[0], lastDirect: { receive: "-1", at: "soon" } }] })).toThrow();
    expect(linkedClaimableResponse.parse({ accounts: [] }).accounts).toEqual([]);
  });
});
