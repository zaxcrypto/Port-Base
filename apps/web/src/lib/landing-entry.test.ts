import { describe, expect, it, vi } from "vitest";
import { hasSessionCookie, SESSION_COOKIE_NAMES } from "./landing-entry";

describe("hasSessionCookie", () => {
  it("is false when the request carries no cookies", () => {
    const get = vi.fn().mockReturnValue(undefined);
    expect(hasSessionCookie(get)).toBe(false);
  });

  it("checks both cookie spellings", () => {
    expect(SESSION_COOKIE_NAMES).toEqual([
      "__Secure-better-auth.session_token",
      "better-auth.session_token",
    ]);
  });

  it("is true for the https __Secure- cookie", () => {
    expect(hasSessionCookie((n) => (n === "__Secure-better-auth.session_token" ? "tok" : undefined))).toBe(true);
  });

  it("is true for the plain http cookie", () => {
    expect(hasSessionCookie((n) => (n === "better-auth.session_token" ? "tok" : undefined))).toBe(true);
  });

  it("ignores unrelated cookies", () => {
    expect(hasSessionCookie((n) => (n === "fazer_mock_session" ? "ready" : undefined))).toBe(false);
  });
});
