import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cookiesMock = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  cookies: () => cookiesMock(),
}));

import { readServerShellBootstrap } from "./server-shell-bootstrap";

function cookieStore(values: Record<string, string | undefined>) {
  return {
    get(name: string) {
      const value = values[name];
      return value === undefined ? undefined : { value };
    },
  };
}

describe("server shell bootstrap app lock verification", () => {
  const previousMocks = process.env.DOTS_API_MOCKS;

  beforeEach(() => {
    process.env.DOTS_API_MOCKS = "1";
  });

  afterEach(() => {
    if (previousMocks === undefined) delete process.env.DOTS_API_MOCKS;
    else process.env.DOTS_API_MOCKS = previousMocks;
    cookiesMock.mockReset();
  });

  it("returns a locked server-verified bootstrap for the deterministic mock lock cookie", async () => {
    cookiesMock.mockResolvedValue(cookieStore({ faz_mock_session: undefined, fazer_mock_session: "ready", fazer_mock_app_lock: "locked" }));

    await expect(readServerShellBootstrap()).resolves.toMatchObject({
      initialUser: { id: "usr_mock" },
      appLockLocked: true,
      appLockVerifiedUnlocked: false,
      appLockMethods: { passkey: false, pin: true, totp: false },
    });
  });

  it("returns a server-verified unlocked bootstrap when the mock lock cookie is absent", async () => {
    cookiesMock.mockResolvedValue(cookieStore({ fazer_mock_session: "ready" }));

    await expect(readServerShellBootstrap()).resolves.toMatchObject({
      initialUser: { id: "usr_mock" },
      appLockLocked: false,
      appLockVerifiedUnlocked: true,
      appLockMethods: { passkey: false, pin: true, totp: false },
    });
  });

  it("keeps signed-out sessions unverified", async () => {
    cookiesMock.mockResolvedValue(cookieStore({}));

    await expect(readServerShellBootstrap()).resolves.toEqual({
      initialUser: null,
      appLockLocked: false,
      appLockVerifiedUnlocked: false,
      appLockRequired: false,
    });
  });
});
