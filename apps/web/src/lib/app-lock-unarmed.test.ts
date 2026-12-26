import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression coverage for the unarmed-App-Lock defects:
 * - the 30-minute re-lock users saw with the feature switched OFF (idle timers + extend 401s);
 * - the 1s home <-> lock oscillation from a permanently sticky `{ locked: true }` shared stigma;
 * - the missing 423 enforcement on security-management and verify-intent execution routes.
 */

const mocks = vi.hoisted(() => ({
  methods: { pin: true, passkey: false, totp: false, legacyPassword: false } as {
    pin: boolean;
    passkey: boolean;
    totp: boolean;
    legacyPassword?: boolean;
  },
  enabled: false,
  readAccess: vi.fn(),
  setPassword: vi.fn(),
  completePinReset: vi.fn(),
  isPinResetEnrollmentRestricted: vi.fn(),
  grantPasskeyChange: vi.fn(),
  isTwoFactorEnabled: vi.fn(),
  verifyTwoFactorStepUp: vi.fn(),
  requireSignIn: vi.fn(async () => ({ user: { id: "user-1", email: "u@example.com" }, signedInAt: new Date() })),
  sendPinResetOtpEmail: vi.fn(async () => undefined),
  passwordResetRows: [] as Array<{ resetAfter: Date | null }>,
}));

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ get: () => undefined })) }));
vi.mock("@/db/client", () => ({
  db: vi.fn(() => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => mocks.passwordResetRows,
        }),
      }),
    }),
  })),
  ensureDbWarm: vi.fn(async () => undefined),
}));
vi.mock("@/lib/api/mocks", () => ({
  mockMode: () => false,
  mockSetPassword: vi.fn(),
  mockPasskeyGrant: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({ clientIp: vi.fn(() => "127.0.0.1"), limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/session", () => ({
  requireUserAllowingSetup: vi.fn(async () => ({ id: "user-1" })),
  requireSession: vi.fn(async () => ({ user: { id: "user-1" }, session: { id: "sess-1" } })),
  requireSessionAllowingSetup: vi.fn(async () => ({ user: { id: "user-1" }, session: { id: "sess-1" } })),
  requireVerifiedSession: vi.fn(async () => ({ user: { id: "user-1" }, session: { id: "sess-1" } })),
  requireSignIn: mocks.requireSignIn,
  requireUser: vi.fn(async () => ({ id: "user-1" })),
  refreshSessionFreshness: vi.fn(async () => undefined),
}));
vi.mock("@/lib/payment-pin", () => ({
  migrateLegacyPasswordToPin: vi.fn(),
  verifyCurrentPin: vi.fn(),
  setInitialPin: vi.fn(),
  changePin: vi.fn(),
  completePinReset: mocks.completePinReset,
  sendPinResetOtpEmail: mocks.sendPinResetOtpEmail,
  userHasPasskey: vi.fn(async () => false),
}));
vi.mock("@/lib/approvals", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/approvals")>();
  return { ...real, setPassword: mocks.setPassword, grantPasskeyChange: mocks.grantPasskeyChange };
});
vi.mock("@/lib/approval-password", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/approval-password")>();
  return { ...real, isPinResetEnrollmentRestricted: mocks.isPinResetEnrollmentRestricted };
});
vi.mock("@/lib/mfa", () => ({
  verifyTwoFactorStepUp: mocks.verifyTwoFactorStepUp,
  requireTwoFactorStepUp: vi.fn(async () => null),
  isTwoFactorEnabled: mocks.isTwoFactorEnabled,
  disableTwoFactor: vi.fn(async () => undefined),
  verifyUserTotp: vi.fn(async () => ({ ok: true })),
  mfaVerifyErrorResponse: vi.fn(),
  getTwoFactorPolicy: vi.fn(async () => ({ enabled: false })),
}));
vi.mock("@/lib/auth", () => ({ authEnv: () => ({ BETTER_AUTH_URL: "https://fazer.pro" }) }));
vi.mock("@/lib/notifications", () => ({ notifySafe: vi.fn(async () => undefined) }));
vi.mock("@/lib/app-lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/app-lock")>();
  return {
    ...real,
    getAppLockMethods: vi.fn(async () => mocks.methods),
    getAppLockPreferences: vi.fn(async () => ({ enabled: mocks.enabled, timeoutMinutes: 30 })),
    getAppLockServerState: vi.fn(async () => null),
    readAppLockCookie: vi.fn(() => null),
    verifyAppLockCookie: vi.fn(() => null),
    recordAppLockActivity: vi.fn(async () => undefined),
    signAppLockCookie: vi.fn(() => "signed-cookie"),
    requireAppLockReadAccess: mocks.readAccess,
  };
});

import { POST as extendPOST } from "@/app/api/security/app-lock/extend/route";
import { PUT as passwordPUT } from "@/app/api/password/route";
import { POST as pinResetPOST } from "@/app/api/pin/reset/route";
import { POST as grantPOST } from "@/app/api/passkey/grant/route";
import { POST as disablePOST } from "@/app/api/auth/2fa/disable/route";
import { isSharedAppLockBlocked, APP_LOCK_WINDOW_MS } from "./app-lock-state";

const locked423 = () =>
  Response.json({ error: { code: "APP_LOCK_REQUIRED", message: "Unlock Fazer to continue." } }, { status: 423 });

const post = (url: string, body: unknown) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  mocks.methods = { pin: true, passkey: false, totp: false, legacyPassword: false };
  mocks.enabled = false;
  mocks.readAccess.mockReset();
  mocks.readAccess.mockResolvedValue(null);
  mocks.setPassword.mockReset();
  mocks.completePinReset.mockReset();
  mocks.isPinResetEnrollmentRestricted.mockReset();
  mocks.grantPasskeyChange.mockReset();
  mocks.isTwoFactorEnabled.mockReset();
  mocks.verifyTwoFactorStepUp.mockReset();
});

describe("POST /api/security/app-lock/extend - unarmed accounts never 401", () => {
  const call = () => extendPOST(post("https://fazer.pro/api/security/app-lock/extend", {}));

  it("answers unlocked for a switched-off account holding credentials, with no cookie and no lock", async () => {
    mocks.enabled = false;
    mocks.methods = { pin: true, passkey: true, totp: false };
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ unlocked: true, expiresAt: null });
    // No lease is minted for an unarmed account: there is nothing to slide.
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("answers unlocked for a methodless (onboarding) account", async () => {
    mocks.enabled = true;
    mocks.methods = { pin: false, passkey: false, totp: false };
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ unlocked: true });
  });

  it("still fails closed with 401 for an ARMED account presenting no valid cookie", async () => {
    mocks.enabled = true;
    mocks.methods = { pin: true, passkey: false, totp: false };
    const res = await call();
    expect(res.status).toBe(401);
  });
});

describe("isSharedAppLockBlocked - locked writes are a time-bounded signal, never a permanent stigma", () => {
  const now = Date.now();

  it("blocks on a fresh locked write and on an idle-expired unlocked write", () => {
    expect(isSharedAppLockBlocked({ locked: true, lastActiveAt: now - 1_000, updatedAt: now - 1_000 }, now)).toBe(true);
    expect(
      isSharedAppLockBlocked(
        { locked: false, lastActiveAt: now - APP_LOCK_WINDOW_MS - 1, updatedAt: now - APP_LOCK_WINDOW_MS - 1 },
        now,
      ),
    ).toBe(true);
  });

  it("lets a stale locked write expire instead of trapping the browser profile forever", () => {
    const stale = now - APP_LOCK_WINDOW_MS - 60_000;
    expect(isSharedAppLockBlocked({ locked: true, lastActiveAt: stale, updatedAt: stale }, now)).toBe(false);
  });

  it("keeps blocking inside the freshness window even when activity looks recent", () => {
    expect(isSharedAppLockBlocked({ locked: true, lastActiveAt: now - 500, updatedAt: now - 500 }, now)).toBe(true);
    expect(isSharedAppLockBlocked(null, now)).toBe(false);
  });
});

describe("AppLockGate unarmed regression pins", () => {
  const gate = readFileSync(join(process.cwd(), "src", "components", "app-lock-gate.tsx"), "utf8");

  it("never mounts idle timers, wall-clock rechecks or extend heartbeats while the server says unarmed", () => {
    expect(gate).toContain("if (!appLockRequiredRef.current) return;");
  });

  it("never treats an extend 401 as a lock trigger for an unarmed account", () => {
    expect(gate).toContain("if (appLockRequiredRef.current) void lockNow(methods);");
  });

  it("heals the shared stigma in every required:false and Settings disarm branch so no flicker cycle can start", () => {
    const healCalls = gate.match(/healUnarmedSharedState\(/g) ?? [];
    // Initial status check branch, recheck branch, and live Settings-disarm listener.
    expect(healCalls.length).toBeGreaterThanOrEqual(2);
    expect(gate).toContain("healUnarmedSharedState(now);");
    expect(gate).toContain("healUnarmedSharedState(Date.now());");
  });
});

describe("423 enforcement on security-management routes", () => {
  it("PUT /api/password returns the lock response when no matured 24h recovery reset exists", async () => {
    mocks.passwordResetRows = [];
    mocks.requireSignIn.mockResolvedValueOnce({
      user: { id: "user-1", email: "u@example.com" },
      signedInAt: new Date(Date.now() - 20 * 60_000),
    });
    mocks.readAccess.mockResolvedValueOnce(locked423());
    const res = await passwordPUT(
      new Request("https://fazer.pro/api/password", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "correct-horse-9", currentPassword: "old-pass-1" }),
      }),
    );
    expect(res.status).toBe(423);
    expect(mocks.setPassword).not.toHaveBeenCalled();
  });

  it("POST /api/pin/reset blocks a stale locked session (>15m) before any OTP or reset work", async () => {
    mocks.requireSignIn.mockResolvedValueOnce({
      user: { id: "user-1", email: "u@example.com" },
      signedInAt: new Date(Date.now() - 20 * 60_000),
    });
    mocks.readAccess.mockResolvedValueOnce(locked423());
    const res = await pinResetPOST(post("https://fazer.pro/api/pin/reset", { action: "send-otp" }));
    expect(res.status).toBe(403);
    expect(mocks.sendPinResetOtpEmail).not.toHaveBeenCalled();
    expect(mocks.completePinReset).not.toHaveBeenCalled();
  });

  it("POST /api/pin/reset allows a fresh locked session (<=15m) to request Forgotten-PIN recovery OTP", async () => {
    mocks.requireSignIn.mockResolvedValueOnce({
      user: { id: "user-1", email: "u@example.com" },
      signedInAt: new Date(),
    });
    mocks.readAccess.mockResolvedValueOnce(locked423());
    const res = await pinResetPOST(post("https://fazer.pro/api/pin/reset", { action: "send-otp" }));
    expect(res.status).toBe(200);
    expect(mocks.sendPinResetOtpEmail).toHaveBeenCalledTimes(1);
  });

  it("POST /api/passkey/grant returns the lock response and never grants a passkey change", async () => {
    mocks.readAccess.mockResolvedValueOnce(locked423());
    mocks.isPinResetEnrollmentRestricted.mockResolvedValue(false);
    const res = await grantPOST(post("https://fazer.pro/api/passkey/grant", { password: "correct-horse-9" }));
    expect(res.status).toBe(423);
    expect(mocks.grantPasskeyChange).not.toHaveBeenCalled();
  });

  it("POST /api/auth/2fa/disable returns the lock response before any step-up or TOTP check", async () => {
    mocks.readAccess.mockResolvedValueOnce(locked423());
    mocks.isTwoFactorEnabled.mockResolvedValue(true);
    const res = await disablePOST(post("https://fazer.pro/api/auth/2fa/disable", { totpCode: "123456" }));
    expect(res.status).toBe(423);
    expect(mocks.verifyTwoFactorStepUp).not.toHaveBeenCalled();
  });
});

describe("423 enforcement source pins", () => {
  const read = (...parts: string[]) => readFileSync(join(process.cwd(), "src", ...parts), "utf8");

  it("verify-intents execute locks out locked sessions before the intent lookup", () => {
    const src = read("app", "api", "verify", "intents", "[intentId]", "execute", "route.ts");
    expect(src).toContain("requireAppLockReadAccess(database, request, user.id)");
    // The lock check must precede the 404 probe so a locked session learns nothing.
    expect(src.indexOf("requireAppLockReadAccess(database, request, user.id)")).toBeLessThan(
      src.indexOf('apiError(404, "NOT_FOUND"'),
    );
  });

  it("every newly hardened route wires the same enforcement helper", () => {
    for (const parts of [
      ["app", "api", "password", "route.ts"],
      ["app", "api", "pin", "reset", "route.ts"],
      ["app", "api", "passkey", "grant", "route.ts"],
      ["app", "api", "auth", "2fa", "disable", "route.ts"],
    ]) {
      expect(read(...parts)).toContain('from "@/lib/app-lock"');
      expect(read(...parts)).toContain("requireAppLockReadAccess(db(), request,");
    }
  });
});
