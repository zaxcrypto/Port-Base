import { describe, expect, it } from "vitest";
import { publicErrorMessage } from "./safe-error";

describe("publicErrorMessage", () => {
  it("redacts Alchemy v2 keys and bare api-key tokens", () => {
    const err = new Error("request to https://base-mainnet.g.alchemy.com/v2/ABCDEF123456 failed with alch_secretKEY99");
    const out = publicErrorMessage(err, "fallback");
    expect(out).not.toContain("ABCDEF123456");
    expect(out).not.toContain("alch_secretKEY99");
    expect(out).not.toContain("alchemy.com");
  });

  it("strips any http(s) URL and api-key query params entirely", () => {
    const err = new Error("fetch failed https://rpc.example.com/v3?apiKey=XYZ123&x=1");
    const out = publicErrorMessage(err, "fallback");
    expect(out).not.toContain("apiKey=XYZ123");
    expect(out).not.toContain("rpc.example.com");
    expect(out).not.toMatch(/https?:\/\//);
    expect(out).toContain("[url]");
  });

  it("caps very long upstream messages", () => {
    const out = publicErrorMessage(new Error("x".repeat(900)), "fallback");
    expect(out.length).toBeLessThanOrEqual(303);
  });

  it("returns the fallback for empty and non-error values", () => {
    expect(publicErrorMessage(new Error(""), "fallback")).toBe("fallback");
    expect(publicErrorMessage(null, "fallback")).toBe("fallback");
  });
});
