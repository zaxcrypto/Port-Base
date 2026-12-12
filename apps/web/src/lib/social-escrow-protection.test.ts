import { describe, expect, it } from "vitest";
import {
  claimLinkResponse,
  claimRequest,
  claimVerifyPasswordRequest,
  sendRequest,
} from "./api/contract";
import { claimErrorResponse } from "./claim-errors";
import { validateUsername } from "./profiles";

const KEY = "5b0c8a52-4c39-4a8e-9d1e-3f1d2b7c9a10";
const EVM_ADDR = "0xd448777940dFaBF65FD259fA8a9903e60E1FF178";
const SOL_ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

describe("social escrow protection & cross-chain claim contracts", () => {
  it("accepts claimPassword (8-64 chars) and isPrivate on sendRequest when replyClaim is false", () => {
    const parsed = sendRequest.parse({
      platform: "x",
      handle: "jack",
      amount: "15.5",
      idempotencyKey: KEY,
      refundDays: 3,
      replyClaim: false,
      claimPassword: "StrongPassword123",
      isPrivate: true,
    });
    expect(parsed.claimPassword).toBe("StrongPassword123");
    expect(parsed.isPrivate).toBe(true);
  });

  it("rejects short claimPasswords (< 8 chars) and forbids replyClaim alongside password or private mode", () => {
    expect(
      sendRequest.safeParse({
        platform: "x",
        handle: "jack",
        amount: "10",
        idempotencyKey: KEY,
        refundDays: 1,
        replyClaim: false,
        claimPassword: "short",
      }).success,
    ).toBe(false);

    expect(
      sendRequest.safeParse({
        platform: "x",
        handle: "jack",
        amount: "10",
        idempotencyKey: KEY,
        refundDays: 1,
        replyClaim: true,
        claimPassword: "StrongPassword123",
      }).success,
    ).toBe(false);

    expect(
      sendRequest.safeParse({
        platform: "x",
        handle: "jack",
        amount: "10",
        idempotencyKey: KEY,
        refundDays: 1,
        replyClaim: true,
        isPrivate: true,
      }).success,
    ).toBe(false);
  });

  it("validates cross-chain external destinations on claimRequest for both EVM and Solana", () => {
    expect(claimRequest.safeParse({ paymentId: KEY, chain: "base", destination: EVM_ADDR, password: "StrongPassword123" }).success).toBe(true);
    expect(claimRequest.safeParse({ paymentId: KEY, chain: "solana", destination: SOL_ADDR }).success).toBe(true);
    // Rejects EVM address when chain is solana, and rejects Solana address when chain is EVM
    expect(claimRequest.safeParse({ paymentId: KEY, chain: "solana", destination: EVM_ADDR }).success).toBe(false);
    expect(claimRequest.safeParse({ paymentId: KEY, chain: "base", destination: SOL_ADDR }).success).toBe(false);
  });

  it("supports redacted private claimLinkResponse without revealing dollar amounts or recipient handle", () => {
    const redacted = {
      payment: {
        id: KEY,
        platform: "x",
        handle: "private",
        amount: "0",
        fee: "0",
        receive: "0",
        status: "held",
        expiresAt: "2026-11-25T06:00:00.000Z",
        isPrivate: true,
        redacted: true,
        requiresPassword: true,
      },
    };
    expect(claimLinkResponse.safeParse(redacted).success).toBe(true);
    // Unredacted links still reject zero amounts
    expect(claimLinkResponse.safeParse({ payment: { ...redacted.payment, redacted: false } }).success).toBe(false);

    // Enriched public claim link with sender Fazer profile pill metadata & 0% Arc fee
    const enriched = {
      payment: {
        id: KEY,
        platform: "x",
        handle: "GenPad_Ai",
        amount: "100",
        fee: "0",
        receive: "100",
        status: "held",
        createdAt: "2026-11-18T05:00:00.000Z",
        expiresAt: "2026-11-25T06:00:00.000Z",
        network: "Arc",
        token: "USDC",
        txHash: null,
        refundHours: 168,
        sender: {
          handle: "senderfazer",
          displayName: "Sender Fazer",
          platform: "x",
          avatarUrl: null,
          walletAddress: null,
        },
        requiresPassword: false,
      },
    };
    expect(claimLinkResponse.parse(enriched).payment.sender?.handle).toBe("senderfazer");
  });

  it("enforces minimum 3 letters on Fazer @username validation", () => {
    expect(validateUsername("123")).toEqual({ ok: false, message: "Must contain at least 3 letters" });
    expect(validateUsername("12a")).toEqual({ ok: false, message: "Must contain at least 3 letters" });
    expect(validateUsername("alice1")).toEqual({ ok: true, username: "alice1" });
    expect(validateUsername("a1b2c")).toEqual({ ok: true, username: "a1b2c" });
  });

  it("formats password refusal error responses with attemptsLeft and lockout details", async () => {
    expect(claimVerifyPasswordRequest.safeParse({ paymentId: KEY, password: "StrongPassword123", platform: "x" }).success).toBe(true);

    const reqRes = claimErrorResponse({ ok: false, reason: "password_required" }, "x");
    expect(reqRes.status).toBe(403);
    expect((await reqRes.json()).error.code).toBe("CLAIM_PASSWORD_REQUIRED");

    const invRes = claimErrorResponse({ ok: false, reason: "password_invalid", attemptsLeft: 3 }, "x");
    expect(invRes.status).toBe(403);
    const invBody = await invRes.json();
    expect(invBody.error.code).toBe("PASSWORD_INVALID");
    expect(invBody.error.attemptsLeft).toBe(3);

    const lockUntil = new Date(Date.now() + 15 * 60_000);
    const lockRes = claimErrorResponse({ ok: false, reason: "password_locked", lockedUntil: lockUntil }, "x");
    expect(lockRes.status).toBe(429);
    const lockBody = await lockRes.json();
    expect(lockBody.error.code).toBe("PASSWORD_LOCKED");
    expect(lockBody.error.lockedUntil).toBe(lockUntil.toISOString());
  });
});
