import { beforeAll, describe, expect, it } from "vitest";
import {
  buildChatLockClearCookieHeader,
  buildChatLockSetCookieHeader,
  CHAT_LOCK_COOKIE,
  CHAT_LOCK_TTL_MS,
  readChatLockCookie,
  signChatLockCookie,
  verifyChatLockCookie,
} from "./chat-lock-cookie";

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "chat-lock-test-secret-0123456789abcdef";
});

describe("chat lock cookie", () => {
  it("signs and verifies for the same user within the TTL", () => {
    const now = 1_800_000_000_000;
    const value = signChatLockCookie("user-1", now);
    expect(verifyChatLockCookie(value, "user-1", now + 1)).toBe(true);
    expect(verifyChatLockCookie(value, "user-1", now + CHAT_LOCK_TTL_MS - 1)).toBe(true);
  });

  it("rejects expired, tampered, and cross-user cookies", () => {
    const now = 1_800_000_000_000;
    const value = signChatLockCookie("user-1", now);
    expect(verifyChatLockCookie(value, "user-1", now + CHAT_LOCK_TTL_MS + 1)).toBe(false);
    expect(verifyChatLockCookie(value, "user-2", now)).toBe(false);
    expect(verifyChatLockCookie(`${value}x`, "user-1", now)).toBe(false);
    expect(verifyChatLockCookie("user-1.123.forged", "user-1", now)).toBe(false);
    expect(verifyChatLockCookie(undefined, "user-1", now)).toBe(false);
    expect(verifyChatLockCookie(null, "user-1", now)).toBe(false);
  });

  it("round-trips through the Set-Cookie header and request cookie parsing", () => {
    const header = buildChatLockSetCookieHeader("user-9");
    expect(header).toContain(`${CHAT_LOCK_COOKIE}=`);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).not.toContain("SameSite=None");
    const value = header.split(";")[0].split("=").slice(1).join("=");
    const request = new Request("https://example.test", { headers: { cookie: `a=1; ${CHAT_LOCK_COOKIE}=${value}` } });
    expect(readChatLockCookie(request)).toBe(value);
    expect(verifyChatLockCookie(readChatLockCookie(request), "user-9")).toBe(true);
    const clear = buildChatLockClearCookieHeader();
    expect(clear).toContain("Expires=Thu, 01 Jan 1970");
    expect(clear).toContain("SameSite=Lax");
  });

  it("only marks the cookie Secure in production", () => {
    const prev = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "development";
      expect(buildChatLockSetCookieHeader("u")).not.toContain("Secure");
      expect(buildChatLockClearCookieHeader()).not.toContain("Secure");
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      expect(buildChatLockSetCookieHeader("u")).toContain("Secure");
      expect(buildChatLockClearCookieHeader()).toContain("Secure");
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prev;
    }
  });

  it("returns undefined instead of throwing on malformed percent-encoded cookie values", () => {
    const request = new Request("https://example.test", {
      headers: { cookie: `${CHAT_LOCK_COOKIE}=%E0%A4%A` },
    });
    expect(() => readChatLockCookie(request)).not.toThrow();
    expect(readChatLockCookie(request)).toBeUndefined();
  });
});
