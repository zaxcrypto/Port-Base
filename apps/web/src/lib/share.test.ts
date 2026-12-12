import { describe, expect, it } from "vitest";
import { claimPostText, farcasterCastIntentUrl, xPostIntentUrl } from "./share";

describe("claim link sharing", () => {
  const text = claimPostText("@newuser", "25", "https://dots.example/claim/pay_1");

  it("writes the post the issue asks for", () => {
    expect(text).toBe("@newuser I sent you 25 USDC on Fazer: https://dots.example/claim/pay_1");
  });

  it("leaves the mention out where the platform can't write one, as on Telegram for someone without a username", () => {
    expect(claimPostText(null, "5", "https://dots.example/claim/pay_2")).toBe("I sent you 5 USDC on Fazer: https://dots.example/claim/pay_2");
  });

  it("opens X's composer with the post encoded", () => {
    const url = new URL(xPostIntentUrl(text));
    expect(url.origin).toBe("https://x.com");
    expect(url.pathname).toBe("/intent/tweet");
    expect(url.searchParams.get("text")).toBe(text);
  });

  it("opens Farcaster's composer with the same words, for a Farcaster recipient", () => {
    const url = new URL(farcasterCastIntentUrl(text));
    expect(url.origin).toBe("https://farcaster.xyz");
    expect(url.pathname).toBe("/~/compose");
    expect(url.searchParams.get("text")).toBe(text);
  });
});
