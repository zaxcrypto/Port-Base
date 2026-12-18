import { describe, expect, it } from "vitest";
import { apiErrorBody } from "./api/contract";
import { claimErrorResponse, sanitizeClaimFailureReason } from "./claim-errors";
import type { ClaimFailure } from "./claims";

describe("claimErrorResponse", () => {
  it("maps every refusal to a contract error with the right status", async () => {
    const expected: Record<ClaimFailure, [number, string]> = {
      not_found: [404, "NOT_FOUND"],
      not_claimable: [409, "NOT_CLAIMABLE"],
      network_mode_mismatch: [409, "NETWORK_MODE_MISMATCH"],
      claim_window_closing: [409, "CLAIM_WINDOW_CLOSING"],
      claim_in_progress: [409, "CLAIM_IN_PROGRESS"],
      invalid_destination: [400, "BAD_REQUEST"],
      account_too_new: [403, "X_ACCOUNT_TOO_NEW"],
      too_many_claims: [429, "RATE_LIMITED"],
      password_required: [403, "CLAIM_PASSWORD_REQUIRED"],
      password_invalid: [403, "PASSWORD_INVALID"],
      password_locked: [429, "PASSWORD_LOCKED"],
    };
    for (const [reason, status] of Object.entries(expected) as [ClaimFailure, [number, string]][]) {
      const res = claimErrorResponse(reason, "x");
      expect([res.status, apiErrorBody.parse(await res.json()).error.code], reason).toEqual(status);
    }
  });

  it("names the platform the account is on", async () => {
    const young = await claimErrorResponse("account_too_new", "github").json();
    expect(young.error.message).toBe("This GitHub account is too new to claim. If unclaimed, the payment goes back to the sender.");
    const capped = await claimErrorResponse("too_many_claims", "discord").json();
    expect(capped.error.message).toBe("Too many claims from this Discord account today. Try again tomorrow.");
  });
});

describe("sanitizeClaimFailureReason", () => {
  it("returns null for missing or empty input", () => {
    expect(sanitizeClaimFailureReason(null)).toBeNull();
    expect(sanitizeClaimFailureReason(undefined)).toBeNull();
    expect(sanitizeClaimFailureReason("")).toBeNull();
    expect(sanitizeClaimFailureReason("   \n  ")).toBeNull();
  });

  it("passes normal diagnostic errors through verbatim", () => {
    expect(sanitizeClaimFailureReason("Circle FAILED: ESTIMATION_ERROR")).toBe("Circle FAILED: ESTIMATION_ERROR");
    expect(sanitizeClaimFailureReason("Transaction reverted on-chain")).toBe("Transaction reverted on-chain");
  });

  it("drops stack traces at the first newline or stack frame", () => {
    expect(
      sanitizeClaimFailureReason("Estimate failed\n    at estimateGas (viem/clients.ts:12:3)\n    at processTicks"),
    ).toBe("Estimate failed");
    expect(sanitizeClaimFailureReason("Estimate failed at estimateGas (viem/clients.ts:12)")).toBe("Estimate failed");
  });

  it("redacts URLs so embedded RPC API keys never leak", () => {
    expect(sanitizeClaimFailureReason("rpc https://arc.example.com/v2/sk_live_abc123 timed out")).toBe(
      "rpc [redacted-url] timed out",
    );
    expect(sanitizeClaimFailureReason("call http://user:pass@host.internal:8545 failed")).toBe(
      "call [redacted-url] failed",
    );
  });

  it("redacts bearer tokens, 64-hex secrets, and key/secret assignments", () => {
    expect(sanitizeClaimFailureReason("Authorization: Bearer abc.def+ghi/jkl= rejected")).toBe(
      "Authorization: Bearer [redacted] rejected",
    );
    expect(sanitizeClaimFailureReason(`key 0x${"ab".repeat(32)} invalid`)).toBe("key [redacted-hex] invalid");
    expect(sanitizeClaimFailureReason(`key ${"cd".repeat(32)} invalid`)).toBe("key [redacted-hex] invalid");
    expect(sanitizeClaimFailureReason("request failed api_key=sk_live_123")).toBe("request failed [redacted]");
    expect(sanitizeClaimFailureReason("secret: deadbeef rejected")).toBe("[redacted] rejected");
  });

  it("collapses whitespace and truncates past 240 chars", () => {
    expect(sanitizeClaimFailureReason("  too   many    spaces  ")).toBe("too many spaces");
    const out = sanitizeClaimFailureReason("x".repeat(300));
    expect(out).toBe(`${"x".repeat(240)}...`);
    expect(out!.length).toBe(243);
  });
});
