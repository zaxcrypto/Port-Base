import { describe, expect, it } from "vitest";
import { ApiError } from "./api/client";
import { claimRefusalMessage } from "./claim-messages";

describe("claimRefusalMessage", () => {
  it("explains the refusals people can act on, naming the platform, and shows the API's word on the rest", () => {
    expect(claimRefusalMessage(new ApiError(404, "NOT_FOUND", "No payment waiting"), "github")).toBe("This payment isn't waiting for your GitHub account.");
    expect(claimRefusalMessage(new ApiError(403, "X_ACCOUNT_TOO_NEW", "Too new"), "discord")).toContain(
      "Fazer only pays out to Discord accounts at least a week old",
    );
    const capped = "Too many claims from this X account today. Try again tomorrow.";
    expect(claimRefusalMessage(new ApiError(429, "RATE_LIMITED", capped), "x")).toBe(capped);
    expect(claimRefusalMessage(new Error("boom"), "x")).toBe("Couldn't claim. Try again.");
  });
});
