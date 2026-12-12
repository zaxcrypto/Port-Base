import { describe, expect, it } from "vitest";
import { meResponse } from "./api/contract";
import { toMeResponse } from "./session";

const user = {
  id: "usr_1",
  email: "a@example.com",
  emailVerified: true,
  name: "Ada",
  image: "https://lh3.googleusercontent.com/a/photo",
  createdAt: new Date(),
  updatedAt: new Date(),
};

const noPassword = { password: false, resetAfter: null };

describe("toMeResponse", () => {
  it("maps the session user, and whether they've set a password, to the /api/me contract", () => {
    const body = toMeResponse(user, noPassword);
    expect(meResponse.parse(body)).toEqual({
      user: { id: "usr_1", email: "a@example.com", name: "Ada", avatarUrl: null },
      security: { password: false, resetAfter: null },
    });
  });

  it("says when a password reset is waiting", () => {
    const resetAfter = new Date("2026-10-31T12:00:00.000Z");
    expect(toMeResponse(user, { password: true, resetAfter }).security).toEqual({ password: true, resetAfter: "2026-10-31T12:00:00.000Z" });
  });

  it("never returns the OAuth account picture: the avatar is the Fazer profile's or nothing", () => {
    // `user.image` (the Google account photo) is set but ignored, even a valid https one.
    expect(toMeResponse(user, noPassword).user.avatarUrl).toBeNull();
    const profile = { username: "ada", displayName: "Ada", avatarUrl: "/ai-avatars/grok-bot.svg" };
    expect(toMeResponse(user, noPassword, profile).user.avatarUrl).toBe("/ai-avatars/grok-bot.svg");
    expect(
      toMeResponse(user, noPassword, { ...profile, avatarUrl: "https://cdn.example.com/a.png" }).user.avatarUrl,
    ).toBe("https://cdn.example.com/a.png");
  });

  it("drops a profile avatar that is missing or not a site path or https URL", () => {
    const profile = { username: "ada", displayName: "Ada", avatarUrl: "javascript:alert(1)" };
    expect(toMeResponse(user, noPassword, profile).user.avatarUrl).toBeNull();
    expect(toMeResponse(user, noPassword, { ...profile, avatarUrl: "http://insecure.example/a.png" }).user.avatarUrl).toBeNull();
  });
});
