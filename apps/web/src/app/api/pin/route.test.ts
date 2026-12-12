import { beforeEach, describe, expect, it, vi } from "vitest";
import { readAppLockCookie, verifyAppLockCookie } from "@/lib/app-lock";

const USER_ID = "user-onboarding-1";

const { requireSignInMock, setInitialPinMock } = vi.hoisted(() => ({
  requireSignInMock: vi.fn(),
  setInitialPinMock: vi.fn(),
}));

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
  after: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));

vi.mock("@/lib/api/mocks", () => ({
  mockMode: () => false,
}));

vi.mock("@/lib/session", () => ({
  requireSignIn: requireSignInMock,
  requireUserAllowingSetup: vi.fn(async () => ({ id: USER_ID })),
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: vi.fn(async () => null),
  clientIp: () => "127.0.0.1",
}));

vi.mock("@/lib/payment-pin", () => ({
  setInitialPin: setInitialPinMock,
  changePin: vi.fn(),
}));

vi.mock("@/lib/approvals", () => ({
  approvalsBody: (status: unknown) => ({ status }),
}));

vi.mock("@/db/client", () => ({
  // The route reads App Lock preferences (select) and records the unlock heartbeat (insert)
  // after a successful PIN setup. No settings row exists for this fixture user, so the
  // preference defaults apply, and the state upsert is a no-op write.
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [] as unknown[],
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: async () => undefined,
      }),
    }),
  }),
  ensureDbWarm: vi.fn(async () => {}),
}));

import { POST } from "./route";

function pinRequest(pin: string): Request {
  return new Request("http://localhost/api/pin", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pin }),
  });
}

describe("POST /api/pin - initial onboarding PIN setup", () => {
  beforeEach(() => {
    process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET || "test-secret-for-app-lock-cookie";
    vi.clearAllMocks();
    requireSignInMock.mockResolvedValue({ user: { id: USER_ID }, signedInAt: new Date() });
    setInitialPinMock.mockResolvedValue({
      ok: true,
      status: { password: { set: true, kind: "pin", lockedUntil: null, resetAfter: null }, pin: true, passkeys: 0 },
    });
  });

  it("issues the signed app-lock unlock cookie so a fresh user is never immediately re-prompted", async () => {
    const res = await POST(pinRequest("739204"));
    expect(res.status).toBe(200);

    const setCookies = res.headers.getSetCookie();
    const unlockCookieHeader = setCookies.find((c) => c.startsWith("fazer_app_lock="));
    expect(unlockCookieHeader).toBeDefined();

    // The exact cookie value must verify for this user right now - the same check the status
    // endpoint runs when the gate decides whether to lock /home on arrival.
    const value = readAppLockCookie(new Request("http://x", { headers: { cookie: unlockCookieHeader!.split(";")[0] } }));
    expect(value).not.toBeNull();
    expect(verifyAppLockCookie(value, USER_ID)).not.toBeNull();
    // And it must not verify for anyone else.
    expect(verifyAppLockCookie(value, "someone-else")).toBeNull();
  });

  it("also sets the client-readable hint cookie so refreshes skip the boot skeleton", async () => {
    const res = await POST(pinRequest("739204"));
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith("fazer_app_lock_hint="))).toBe(true);
  });

  it("issues no unlock cookie when the PIN setup is rejected", async () => {
    setInitialPinMock.mockResolvedValue({ ok: false, reason: "weak_pin", message: "That PIN is too easy to guess." });
    const res = await POST(pinRequest("111111"));
    expect(res.status).toBe(400);
    expect(res.headers.getSetCookie().some((c) => c.startsWith("fazer_app_lock="))).toBe(false);
  });
});
