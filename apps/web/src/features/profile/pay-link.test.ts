import { describe, expect, it } from "vitest";
import { buildPayLink, parseFazerParam } from "./pay-link";

describe("buildPayLink", () => {
  it("builds the canonical public profile link with the normalized username", () => {
    expect(buildPayLink("https://fazer.example", "@Alice")).toBe(
      "https://fazer.example/@alice",
    );
  });

  it("encodes the username and never emits the old send link", () => {
    expect(buildPayLink("https://fazer.example", "jane.doe")).toBe(
      "https://fazer.example/@jane.doe",
    );
    expect(buildPayLink("https://fazer.example", "jane.doe")).not.toContain("/send?fazer=");
  });
});

describe("parseFazerParam", () => {
  it("accepts a valid username", () => {
    expect(parseFazerParam("alice")).toBe("alice");
    expect(parseFazerParam("@Alice")).toBe("alice");
    expect(parseFazerParam("jane_doe.1")).toBe("jane_doe.1");
  });

  it("rejects missing or empty input", () => {
    expect(parseFazerParam(null)).toBeNull();
    expect(parseFazerParam(undefined)).toBeNull();
    expect(parseFazerParam("")).toBeNull();
    expect(parseFazerParam("   ")).toBeNull();
  });

  it("rejects invalid usernames", () => {
    expect(parseFazerParam("a")).toBeNull();
    expect(parseFazerParam("-alice")).toBeNull();
    expect(parseFazerParam("alice!")).toBeNull();
    expect(parseFazerParam("a".repeat(25))).toBeNull();
    expect(parseFazerParam("a b")).toBeNull();
  });
});
