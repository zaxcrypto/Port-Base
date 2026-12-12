import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  methods: { pin: false, passkey: false, totp: false, legacyPassword: false } as {
    pin: boolean;
    passkey: boolean;
    totp: boolean;
    legacyPassword?: boolean;
  },
  enabled: true,
  migrate: vi.fn(),
  setInitialPin: vi.fn(),
  readAccess: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ get: () => undefined })) }));
vi.mock("@/db/client", () => ({ db: vi.fn(() => ({})), ensureDbWarm: vi.fn(async () => undefined) }));
vi.mock("@/lib/api/mocks", () => ({ mockMode: () => false }));
vi.mock("@/lib/rate-limit", () => ({ clientIp: vi.fn(() => "127.0.0.1"), limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/telegram", () => ({ verifyTmaLaunchMs: vi.fn(() => null) }));
vi.mock("@/lib/session", () => ({
  requireUserAllowingSetup: vi.fn(async () => ({ id: "user-1" })),
  requireSession: vi.fn(async () => ({ user: { id: "user-1" }, session: { id: "sess-1" } })),
  requireSignIn: vi.fn(async () => ({ user: { id: "user-1" }, signedInAt: new Date() })),
  requireUser: vi.fn(async () => ({ id: "user-1" })),
  refreshSessionFreshness: vi.fn(async () => undefined),
}));
vi.mock("@/lib/payment-pin", () => ({
  migrateLegacyPasswordToPin: mocks.migrate,
  verifyCurrentPin: vi.fn(),
  setInitialPin: mocks.setInitialPin,
  changePin: vi.fn(),
}));
vi.mock("@/lib/app-lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/app-lock")>();
  return {
    ...real,
    getAppLockMethods: vi.fn(async () => mocks.methods),
    getAppLockPreferences: vi.fn(async () => ({ enabled: mocks.enabled, timeoutMinutes: 30 })),
    getAppLockServerState: vi.fn(async () => null),
    readAppLockCookie: vi.fn(() => null),
    verifyAppLockCookie: vi.fn(() => null),
    recordAppLockUnlock: vi.fn(async () => undefined),
    signAppLockCookie: vi.fn(() => "signed-cookie"),
    requireAppLockReadAccess: mocks.readAccess,
  };
});

import { isAppLockArmed } from "@/lib/app-lock";
import { GET as statusGET } from "@/app/api/security/app-lock/status/route";
import { POST as verifyPOST } from "@/app/api/security/app-lock/verify/route";
import { POST as pinPOST } from "@/app/api/pin/route";

const none = { pin: false, passkey: false, totp: false };

describe("isAppLockArmed - the single arming rule", () => {
  it("arms on ANY credential while the switch is on, never on a methodless account", () => {
    expect(isAppLockArmed(true, none)).toBe(false);
    expect(isAppLockArmed(true, { ...none, pin: true })).toBe(true);
    expect(isAppLockArmed(true, { ...none, passkey: true })).toBe(true);
    expect(isAppLockArmed(true, { ...none, totp: true })).toBe(true);
    expect(isAppLockArmed(true, { ...none, legacyPassword: true })).toBe(true);
    expect(isAppLockArmed(false, { pin: true, passkey: true, totp: true, legacyPassword: true })).toBe(false);
  });
});

describe("GET /api/security/app-lock/status arming", () => {
  beforeEach(() => {
    mocks.enabled = true;
  });
  const status = async () => (await statusGET(new Request("https://fazer.pro/api/security/app-lock/status"))).json();

  it("keeps a legacy Security Password account (no PIN) locked instead of opening Home", async () => {
    mocks.methods = { ...none, passkey: true, legacyPassword: true };
    const body = await status();
    expect(body).toMatchObject({ required: true, unlocked: false, locked: true, hasPaymentPin: false });
    expect(body.methods.legacyPassword).toBe(true);
  });

  it("keeps a passkey-only account locked", async () => {
    mocks.methods = { ...none, passkey: true };
    expect(await status()).toMatchObject({ required: true, unlocked: false });
  });

  it("leaves methodless (onboarding) and switched-off accounts unlocked", async () => {
    mocks.methods = { ...none };
    expect(await status()).toMatchObject({ required: false, unlocked: true });
    mocks.methods = { ...none, pin: true };
    mocks.enabled = false;
    expect(await status()).toMatchObject({ required: false, unlocked: true });
  });
});

describe("POST /api/security/app-lock/verify migrate_pin", () => {
  const call = () =>
    verifyPOST(
      new Request("https://fazer.pro/api/security/app-lock/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "migrate_pin", currentPassword: "old-password", newPin: "482915" }),
      }),
    );

  it("mints the unlock cookie only after the legacy password verifies", async () => {
    mocks.migrate.mockResolvedValueOnce({ ok: true, status: {} });
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie") ?? "").toContain("signed-cookie");
    expect(mocks.migrate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: "user-1", currentPassword: "old-password", newPin: "482915" }));
  });

  it("refuses a wrong legacy password with no cookie", async () => {
    mocks.migrate.mockResolvedValueOnce({ ok: false, reason: "invalid_current", message: "Incorrect Security Password." });
    const res = await call();
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("PASSWORD_INVALID");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("POST /api/pin cannot bypass a locked account", () => {
  it("returns the 423 lock response and never sets a PIN or mints a cookie", async () => {
    mocks.readAccess.mockResolvedValueOnce(Response.json({ error: { code: "APP_LOCK_REQUIRED", message: "Unlock Fazer to continue." } }, { status: 423 }));
    const res = await pinPOST(
      new Request("https://fazer.pro/api/pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin: "482915" }),
      }),
    );
    expect(res.status).toBe(423);
    expect(mocks.setInitialPin).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("AppLockGate arming pins", () => {
  const gate = readFileSync(join(process.cwd(), "src", "components", "app-lock-gate.tsx"), "utf8");
  it("reserves create-pin for methodless accounts and routes legacy accounts to the password upgrade", () => {
    expect(gate).toContain('if (!methods.pin && !methods.passkey && !methods.totp && methods.legacyPassword !== true) return "create-pin";');
    expect(gate).toContain('return methods.legacyPassword === true ? "migrate-pin" : "passkey";');
    expect(gate).toContain('method: "migrate_pin"');
  });
  it("trusts the server's required verdict instead of a client-side no-PIN shortcut", () => {
    expect(gate).not.toContain("statusData.hasPaymentPin === false");
    expect(gate).not.toContain("data.hasPaymentPin === false");
  });
});
