import { describe, expect, it, vi } from "vitest";

const getSessionMock = vi.hoisted(() => vi.fn());
const headersMock = vi.hoisted(() => vi.fn());

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache: <T extends (...args: never[]) => unknown>(fn: T): T => {
      const memo = new Map<string, unknown>();
      return ((...args: Parameters<T>) => {
        const key = JSON.stringify(args);
        if (!memo.has(key)) memo.set(key, fn(...args));
        return memo.get(key);
      }) as T;
    },
  };
});

vi.mock("next/headers", () => ({
  headers: () => headersMock(),
}));

vi.mock("@/lib/auth", () => ({
  auth: () => ({ api: { getSession: getSessionMock } }),
  authEnv: () => ({ BETTER_AUTH_SECRET: "test-secret", BETTER_AUTH_URL: "https://fazer.pro" }),
}));

import {
  currentUser,
  requireAuthSessionAllowUnverifiedMfa,
  requireUserAllowingSetup,
} from "./session";
import { parseSessionUserCache } from "./session-cache";

const user = { id: "u_1", name: "Sam", email: "sam@example.com", avatarUrl: null };

describe("parseSessionUserCache", () => {
  it("accepts a well-formed summary for the expected user", () => {
    expect(parseSessionUserCache(user, "u_1")).toEqual(user);
    const withAvatar = { ...user, avatarUrl: "https://img.example/a.png" };
    expect(parseSessionUserCache(withAvatar, "u_1")).toEqual(withAvatar);
  });

  it("rejects another user's cached entry so account switches never flash", () => {
    expect(parseSessionUserCache(user, "u_2")).toBeNull();
    expect(parseSessionUserCache({ ...user, id: "u_2" }, "u_1")).toBeNull();
  });

  it("rejects malformed or incomplete payloads", () => {
    expect(parseSessionUserCache(null, "u_1")).toBeNull();
    expect(parseSessionUserCache("u_1", "u_1")).toBeNull();
    expect(parseSessionUserCache({ id: "u_1", name: "Sam" }, "u_1")).toBeNull();
    expect(parseSessionUserCache({ ...user, avatarUrl: 7 }, "u_1")).toBeNull();
    expect(parseSessionUserCache({ ...user, email: 42 }, "u_1")).toBeNull();
  });
});

describe("request session cache", () => {
  it("deduplicates one session lookup across session helpers in the same request", async () => {
    headersMock.mockResolvedValue(new Headers());
    const session = {
      user: { id: "user-1", email: "user@example.com", name: "User" },
      session: { id: "session-1", createdAt: new Date(0) },
    };
    getSessionMock.mockResolvedValue(session);

    const [unverified, current, setupUser] = await Promise.all([
      requireAuthSessionAllowUnverifiedMfa(),
      currentUser(),
      requireUserAllowingSetup(),
    ]);

    expect(unverified).not.toBeInstanceOf(Response);
    expect(current).toMatchObject({ id: "user-1" });
    expect(setupUser).toMatchObject({ id: "user-1" });
    expect(getSessionMock).toHaveBeenCalledTimes(1);
  });
});
