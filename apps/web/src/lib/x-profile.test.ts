import { describe, expect, it } from "vitest";
import { cleanHandle, X_USERNAME } from "./x-handle";
import { isMissingHandle, toXProfile, unseenBot } from "./x-profile";

const sam = {
  handle: "sam",
  userId: "12",
  name: "Sam",
  avatarUrl: "https://pbs.twimg.com/profile_images/1/sam.jpg",
  accountCreatedAt: "2020-01-01T00:00:00.000Z",
  onDots: false,
};

describe("toXProfile", () => {
  it("reads a resolved handle", () => {
    expect(toXProfile(200, sam)).toEqual({
      handle: "sam",
      userId: "12",
      name: "Sam",
      avatarUrl: "https://pbs.twimg.com/profile_images/1/sam.jpg",
      onDots: false,
    });
  });

  it("asks X for a sharper photo than the 48px default", () => {
    const avatarUrl = "https://pbs.twimg.com/profile_images/1/sam_normal.jpg";
    expect(toXProfile(200, { ...sam, avatarUrl })?.avatarUrl).toBe(
      "https://pbs.twimg.com/profile_images/1/sam_200x200.jpg",
    );
  });

  it("marks an unverifiable platform profile as unverified", () => {
    expect(toXProfile(200, { ...sam, unverifiedProfile: true })?.unverified).toBe(true);
    expect(toXProfile(200, sam)?.unverified).toBeUndefined();
  });
  it("marks a username-bound Telegram profile, and only when the flag is true", () => {
    expect(toXProfile(200, { ...sam, usernameBound: true })?.usernameBound).toBe(true);
    expect(toXProfile(200, sam)?.usernameBound).toBeUndefined();
    expect(toXProfile(200, { ...sam, usernameBound: false })?.usernameBound).toBeUndefined();
  });

  it("keeps only https avatars", () => {
    expect(toXProfile(200, { ...sam, avatarUrl: "http://pbs.twimg.com/a.jpg" })?.avatarUrl).toBeNull();
    expect(toXProfile(200, { ...sam, avatarUrl: "javascript:alert(1)" })?.avatarUrl).toBeNull();
    expect(toXProfile(200, { ...sam, avatarUrl: null })?.avatarUrl).toBeNull();
  });

  it("returns nothing when the lookup isn't available or fails", () => {
    expect(toXProfile(404, null)).toBeNull();
    expect(toXProfile(501, { error: { code: "NOT_IMPLEMENTED", message: "Handle lookup" } })).toBeNull();
    expect(toXProfile(200, { handle: "sam" })).toBeNull();
  });
});

describe("isMissingHandle", () => {
  it("is true only when X has no account with that handle", () => {
    const missing = { error: { code: "HANDLE_NOT_FOUND", message: "No X account found for @nobody" } };
    expect(isMissingHandle(404, missing)).toBe(true);
    expect(isMissingHandle(503, { error: { code: "X_UNAVAILABLE", message: "Try again" } })).toBe(false);
    expect(isMissingHandle(404, null)).toBe(false);
    expect(isMissingHandle(401, { error: { code: "UNAUTHORIZED", message: "Sign in" } })).toBe(false);
  });
});

describe("unseenBot", () => {
  it("reads the bot a not-found answer names, and only a bot username", () => {
    const missing = (bot: unknown) => ({ error: { code: "HANDLE_NOT_FOUND", message: "No Telegram account found", bot } });
    expect(unseenBot(missing("fazerpro_bot"))).toBe("fazerpro_bot");
    expect(unseenBot(missing(null))).toBeNull();
    expect(unseenBot(missing("@fazerpro_bot"))).toBeNull();
    expect(unseenBot(missing("bot</a><script>"))).toBeNull();
    expect(unseenBot({ error: { code: "HANDLE_NOT_FOUND", message: "No X account found" } })).toBeNull();
    expect(unseenBot(null)).toBeNull();
  });
});

describe("cleanHandle", () => {
  it("drops the @ and spaces", () => {
    expect(cleanHandle("  @sam ")).toBe("sam");
    expect(X_USERNAME.test(cleanHandle("@sam"))).toBe(true);
  });
});
