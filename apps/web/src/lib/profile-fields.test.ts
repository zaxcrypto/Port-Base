import { describe, expect, it } from "vitest";
import { BIO_MAX_LENGTH, sanitizeBio } from "./profile-fields";

describe("sanitizeBio", () => {
  it("trims and keeps a valid bio", () => {
    expect(sanitizeBio("  hello fazer  ")).toEqual({ ok: true, bio: "hello fazer" });
  });

  it("turns empty or whitespace-only input into null", () => {
    expect(sanitizeBio("")).toEqual({ ok: true, bio: null });
    expect(sanitizeBio("   ")).toEqual({ ok: true, bio: null });
    expect(sanitizeBio(null)).toEqual({ ok: true, bio: null });
  });

  it("accepts exactly 120 characters", () => {
    const bio = "a".repeat(BIO_MAX_LENGTH);
    expect(sanitizeBio(bio)).toEqual({ ok: true, bio });
  });

  it("rejects over-limit and non-string values", () => {
    expect(sanitizeBio("a".repeat(BIO_MAX_LENGTH + 1)).ok).toBe(false);
    expect(sanitizeBio(42).ok).toBe(false);
    expect(sanitizeBio(undefined).ok).toBe(false);
  });
});
