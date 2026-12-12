import { describe, expect, it } from "vitest";
import { apiErrorBody } from "./api/contract";
import { claimErrorResponse } from "./claim-errors";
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
