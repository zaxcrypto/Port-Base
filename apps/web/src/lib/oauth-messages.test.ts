import { describe, expect, it } from "vitest";
import { oauthError } from "./api/contract";
import { claimSignInErrorMessage, linkErrorMessage } from "./oauth-messages";

describe("linkErrorMessage", () => {
  it("has its own message for every callback error", () => {
    const general = linkErrorMessage("x", "not_a_code");
    for (const code of oauthError.options) expect(linkErrorMessage("x", code)).not.toBe(general);
  });

  it("names the platform, in the two cases people hit most", () => {
    expect(linkErrorMessage("x", "cancelled")).toBe("You cancelled on X, so nothing was linked.");
    expect(linkErrorMessage("x", "linked_elsewhere")).toBe("That X account is already linked to another Fazer account.");
    expect(linkErrorMessage("farcaster", "linked_elsewhere")).toBe("That Farcaster account is already linked to another Fazer account.");
  });

  it("falls back for unknown codes, including inherited object keys", () => {
    expect(linkErrorMessage("x", "toString")).toBe("Couldn't link your X account. Try again.");
    expect(linkErrorMessage("x", "")).toBe("Couldn't link your X account. Try again.");
  });
});

describe("claimSignInErrorMessage", () => {
  it("speaks about claiming, not linking", () => {
    expect(claimSignInErrorMessage("x", "cancelled")).toBe("You cancelled on X, so nothing was claimed. Sign in again when you're ready.");
    expect(claimSignInErrorMessage("x", "expired")).toBe("Signing in took too long. Try again.");
    expect(claimSignInErrorMessage("x", "hasOwnProperty")).toBe("Couldn't sign you in with X. Try again.");
    expect(claimSignInErrorMessage("discord", "unavailable")).toBe("Signing in with Discord isn't available yet. Try again later.");
  });
});
