import { describe, expect, it } from "vitest";
import {
  AUTO_DELETE_SECONDS,
  decodeMessageCursor,
  directConversationKey,
  encodeMessageCursor,
  hashLockPin,
  verifyLockPin,
} from "./chat-server";

describe("chat-server helpers", () => {
  it("computes symmetric direct conversation keys", () => {
    expect(directConversationKey("user-b", "user-a")).toBe("user-a:user-b");
    expect(directConversationKey("user-a", "user-b")).toBe("user-a:user-b");
  });

  it("hashes and verifies Chat Lock PINs with scrypt and rejects invalid inputs", () => {
    const hash = hashLockPin("123456");
    expect(hash.startsWith("scrypt:")).toBe(true);
    expect(hash).not.toContain("123456");
    expect(verifyLockPin("123456", hash)).toBe(true);
    expect(verifyLockPin("654321", hash)).toBe(false);
    expect(verifyLockPin("123456", null)).toBe(false);
    expect(verifyLockPin("123456", "invalid-format")).toBe(false);
  });

  it("maps disappearing message durations accurately", () => {
    expect(AUTO_DELETE_SECONDS.off).toBeNull();
    expect(AUTO_DELETE_SECONDS["24h"]).toBe(86_400);
    expect(AUTO_DELETE_SECONDS["7d"]).toBe(604_800);
    expect(AUTO_DELETE_SECONDS["30d"]).toBe(2_592_000);
    expect(AUTO_DELETE_SECONDS["90d"]).toBe(7_776_000);
  });
});

describe("message keyset cursor", () => {
  const id = "3f6a1b2c-9d4e-4f7a-8b9c-0d1e2f3a4b5c";

  it("round-trips createdAt + id", () => {
    const at = new Date("2026-11-20T15:00:00.000Z");
    const cursor = encodeMessageCursor(at, id);
    const decoded = decodeMessageCursor(cursor);
    expect(decoded?.id).toBe(id);
    expect(decoded?.createdAt.toISOString()).toBe("2026-11-20T15:00:00.000Z");
  });

  it("rejects malformed cursors", () => {
    for (const bad of [
      "",
      "not-base64!!",
      Buffer.from("no-separator", "utf8").toString("base64url"),
      Buffer.from("not-a-date|3f6a1b2c-9d4e-4f7a-8b9c-0d1e2f3a4b5c", "utf8").toString("base64url"),
      Buffer.from("2026-11-20T15:00:00.000Z|not-a-uuid", "utf8").toString("base64url"),
      "x".repeat(300),
    ]) {
      expect(decodeMessageCursor(bad)).toBeNull();
    }
  });
});
