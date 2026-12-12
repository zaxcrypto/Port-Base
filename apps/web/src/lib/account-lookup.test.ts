import { describe, expect, it, vi } from "vitest";
import { orLinked, type AccountLookup, type AccountProfile } from "./account-lookup";

const linkedUser: AccountProfile = { handle: "bea", userId: "5513112588", name: "bea", avatarUrl: null };

describe("orLinked", () => {
  it("uses the linked account when the platform doesn't know the ID", async () => {
    const linked = vi.fn(async () => linkedUser);
    expect(await orLinked({ ok: false, reason: "not_found" }, linked)).toEqual({ ok: true, user: linkedUser });
    expect(linked).toHaveBeenCalledOnce();
  });

  it("keeps not found when nobody linked it", async () => {
    expect(await orLinked({ ok: false, reason: "not_found" }, async () => null)).toEqual({ ok: false, reason: "not_found" });
  });

  it("preserves unseen when nobody linked it", async () => {
    expect(await orLinked({ ok: false, reason: "not_found", unseen: true }, async () => null)).toEqual({
      ok: false,
      reason: "not_found",
      unseen: true,
    });
  });

  it("never asks the link when the platform answered, or papers over an outage", async () => {
    const linked = vi.fn(async () => linkedUser);
    const found: AccountLookup = { ok: true, user: { handle: "alice", userId: "123456789", name: "Alice", avatarUrl: null } };
    expect(await orLinked(found, linked)).toBe(found);
    expect(await orLinked({ ok: false, reason: "unavailable" }, linked)).toEqual({ ok: false, reason: "unavailable" });
    expect(linked).not.toHaveBeenCalled();
  });
});
