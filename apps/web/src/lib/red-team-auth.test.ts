import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { settingsUpdateRequest } from "./api/contract";
import { clientIp } from "./rate-limit";
import { safeNext } from "./session-state";
import { actionHash, type StepUpAction } from "./step-up";
import { computeTotpCode, currentTotpStep, verifyTotpCode } from "./mfa";
import { verifyTelegramInitData } from "./telegram";
import { hashLockPin } from "./chat-server";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const BOT_TOKEN = "123456789:AAExamplEBotTokenForTestingPurposes12";

function signedInitData(fields: Record<string, string>, botToken = BOT_TOKEN): string {
  const check = Object.keys(fields).sort().map((key) => `${key}=${fields[key]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

function initDataAt(authDateS: number, userId = 1087968824): string {
  return signedInitData({
    auth_date: String(authDateS),
    query_id: "AAEAAAE",
    user: JSON.stringify({ id: userId, first_name: "Red" }),
  });
}

const validSettingsBody = {
  dailyLimit: "500",
  passkeyThreshold: "0",
  socialPayLimit: "20",
  xReplies: false,
  applyLimitsInternal: true,
  xReplyLimit: null,
  telegramBot: false,
  telegramPerTxLimit: null,
  telegramDailyLimit: "100",
  telegramRequireWebApprovalAbove: "50",
  appLockEnabled: true,
  appLockTimeoutMinutes: 30,
};

describe("RED TEAM A: settings mass-assignment and exact approval binding", () => {
  it("rejects unexpected, identity, role, and prototype-pollution keys instead of stripping them", () => {
    for (const injected of [
      { role: "admin" },
      { userId: "other-user" },
      { appLockEnabled: false, role: "admin" },
      JSON.parse('{"__proto__":{"admin":true},"constructor":{"prototype":{"admin":true}}}'),
    ]) {
      expect(settingsUpdateRequest.safeParse({ ...validSettingsBody, ...injected }).success).toBe(false);
    }
  });

  it("rejects selectedNetworkMode on PUT /api/settings because only the provisioning endpoint may switch it", () => {
    expect(settingsUpdateRequest.safeParse({ ...validSettingsBody, selectedNetworkMode: "testnet" }).success).toBe(false);
  });

  it("binds settings passkey challenges to App Lock downgrade fields", () => {
    const base = {
      type: "settings",
      dailyLimitUnits: 500_000_000n,
      passkeyThresholdUnits: 0n,
      socialPayLimitUnits: 20_000_000n,
      applyLimitsInternal: true,
      appLockEnabled: true,
      appLockTimeoutMinutes: 30,
    } as unknown as StepUpAction;
    const lockOff = { ...base, appLockEnabled: false } as StepUpAction;
    const longerIdle = { ...base, appLockTimeoutMinutes: 300 } as StepUpAction;
    expect(actionHash(lockOff)).not.toBe(actionHash(base));
    expect(actionHash(longerIdle)).not.toBe(actionHash(base));
  });

  it("carries App Lock fields through both challenge creation and verification action construction", () => {
    // The action builder lives in lib/step-up.ts (stepUpActionFromRequest) so the binding parity
    // tests can exercise it directly; the route delegates to it.
    const stepUpLib = read("src/lib/step-up.ts");
    const settingsLib = read("src/lib/settings.ts");
    expect(stepUpLib).toContain("appLockEnabled: body.appLockEnabled");
    expect(stepUpLib).toContain("appLockTimeoutMinutes: body.appLockTimeoutMinutes");
    expect(settingsLib).toContain("appLockEnabled: Boolean(resolvedNext.appLockEnabled");
    expect(settingsLib).toContain("appLockTimeoutMinutes: resolvedNext.appLockTimeoutMinutes");
  });
});

describe("RED TEAM B: PIN brute-force keying and TOTP replay", () => {
  it("ignores rotating X-Forwarded-For values and has a per-user verification bucket", () => {
    for (const spoofed of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) {
      const headers = new Headers({ "x-forwarded-for": spoofed });
      expect(clientIp(headers)).toBe("unknown");
    }
    const pinRoute = read("src/app/api/auth/2fa/verify/pin/route.ts");
    const directPinRoute = read("src/app/api/pin/verify/route.ts");
    expect(pinRoute).toContain("mfa-verify:${authSession.user.id}");
    expect(directPinRoute).toContain("pin-verify:${user.id}");
  });

  it("keeps PIN guess checking serialized per user and locked server-side", () => {
    const approval = read("src/lib/approval-password.ts");
    expect(approval).toContain('.for("update")');
    expect(approval).toContain("eq(approvalPasswords.userId, p.userId)");
    expect(approval).toContain("password_locked");
  });

  it("rejects replay of the same TOTP inside the same 30 second window", () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const now = new Date("2026-01-01T00:00:10Z");
    const step = currentTotpStep(now);
    const code = computeTotpCode(secret, step);
    const first = verifyTotpCode(secret, code, { now, lastStep: null });
    expect(first).toEqual({ ok: true, step });
    expect(verifyTotpCode(secret, code, { now: new Date(now.getTime() + 5_000), lastStep: step })).toEqual({ ok: false, reason: "replayed" });
  });
});

describe("RED TEAM B1: authentication lifecycle account-takeover guards", () => {
  it("keeps PIN creation/change/reset behind freshness, current-secret, OTP, or passkey proof", () => {
    const pinRoute = read("src/app/api/pin/route.ts");
    const pinReset = read("src/app/api/pin/reset/route.ts");
    const pinLib = read("src/lib/payment-pin.ts");
    expect(pinRoute).toContain("setInitialPin");
    expect(pinRoute).toContain("changePin");
    expect(pinLib).toContain("FIRST_PASSWORD_SIGN_IN_MS");
    expect(pinLib).toContain("verifyCurrentPin");
    expect(pinReset).toContain("completePinReset");
    expect(pinLib).toContain("verifyAndConsumePinResetOtp");
    expect(pinLib).toContain('action: { type: "password" }');
    expect(pinLib).toContain("PIN_RESET_COOLDOWN_MS");
  });

  it("keeps passkey registration/removal behind a single-use grant", () => {
    const auth = read("src/lib/auth.ts");
    const approvals = read("src/lib/approvals.ts");
    expect(auth).toContain('"/passkey/generate-register-options": "check"');
    expect(auth).toContain('"/passkey/verify-registration": "use"');
    expect(auth).toContain('"/passkey/delete-passkey": "use"');
    expect(approvals).toContain("consumeGrant");
    expect(approvals).toContain("isNull(approvalGrants.consumedAt)");
  });

  it("keeps account deletion secret-gated, balance-gated, serialized, and session-clearing", () => {
    const route = read("src/app/api/account/route.ts");
    expect(route).toContain('confirmation: z.literal("Delete My Account")');
    expect(route).toContain("checkPassword");
    expect(route).toContain("checkAccountBalanceForDeletion");
    expect(route).toContain("pg_advisory_xact_lock");
    expect(route).toContain("Max-Age=0");
  });

  it("scopes session revocation to the victim account and refuses self-revocation confusion", () => {
    const route = read("src/app/api/account/sessions/[id]/route.ts");
    expect(route).toContain("deleteAccountSession(db(), user.id, id)");
    expect(route).toContain("You can't log out this device");
  });
});

describe("RED TEAM B2: Chat Lock PIN cannot be overwritten or brute-forced", () => {
  it("requires the current PIN whenever replacing an existing lock PIN", () => {
    const route = read("src/app/api/chat/settings/lock-pin/route.ts");
    expect(route).toContain("if (!parsed.data.currentPin)");
    expect(route).toContain("Current PIN is required");
    expect(route).toContain('action: z.literal("set")');
    expect(route).toContain(".strict()");
  });

  it("uses a small fixed per-user verification window rather than 10 guesses per minute", () => {
    const route = read("src/app/api/chat/settings/lock-pin/route.ts");
    expect(route).toContain('peekRateLimit(`chat-lock-pin-fail:${user.id}`, 5, 15 * 60_000)');
    expect(route).toContain('limitRequest(`chat-lock-pin-fail:${user.id}`, 5, 15 * 60_000)');
  });
});

describe("RED TEAM C: Telegram Mini App initData forgery and replay", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const nowS = Math.floor(now.getTime() / 1000);

  it("rejects wrong-bot signatures, tampered user fields, malformed hashes, and future auth_date", () => {
    const valid = initDataAt(nowS);
    expect(verifyTelegramInitData(valid, { botToken: BOT_TOKEN, now }).id).toBe("1087968824");
    expect(() => verifyTelegramInitData(valid, { botToken: "987654321:AAOtherBotTokenForTestingPurposes", now })).toThrow(/signature/);

    const tampered = new URLSearchParams(valid);
    tampered.set("user", JSON.stringify({ id: 999999, first_name: "Red" }));
    expect(() => verifyTelegramInitData(tampered.toString(), { botToken: BOT_TOKEN, now })).toThrow(/signature/);
    expect(() => verifyTelegramInitData("auth_date=1&hash=00", { botToken: BOT_TOKEN, now })).toThrow(/hash/);
    expect(() => verifyTelegramInitData(initDataAt(nowS + 120), { botToken: BOT_TOKEN, now })).toThrow(/expired/);
  });

  it("accepts only a short bearer-proof replay window and rejects auth_date older than 10 minutes", () => {
    expect(() => verifyTelegramInitData(initDataAt(nowS - 5 * 60), { botToken: BOT_TOKEN, now })).not.toThrow();
    expect(() => verifyTelegramInitData(initDataAt(nowS - 10 * 60 - 1), { botToken: BOT_TOKEN, now })).toThrow(/expired/);
    expect(() => verifyTelegramInitData(initDataAt(nowS - 59 * 60), { botToken: BOT_TOKEN, now })).toThrow(/expired/);
  });

  it("keeps handoff exchange single-use, telegram-user-bound, and session minting server-side", () => {
    const handoffs = read("src/lib/tma-handoffs.ts");
    const exchange = read("src/app/api/auth/tma/exchange/route.ts");
    expect(handoffs).toContain("eq(tmaHandoffs.telegramUserId, telegramUserId)");
    expect(handoffs).toContain("isNull(tmaHandoffs.usedAt)");
    expect(exchange).toContain("miniAppTelegramUserId(body?.initData)");
    expect(exchange).toContain("consumeHandoff");
  });
});

describe("RED TEAM D: passkey challenge and assertion invariants", () => {
  it("consumes exactly one challenge atomically before any expensive assertion validation", () => {
    const src = read("src/lib/step-up.ts");
    expect(src).toContain("isNull(stepUpChallenges.consumedAt)");
    expect(src.indexOf(".set({ consumedAt: now })")).toBeLessThan(src.indexOf("verifyAuthenticationResponse({"));
    expect(src).toContain('requireUserVerification: true');
    expect(src).toContain("expectedOrigin: p.rp.origin");
    expect(src).toContain("expectedRPID: p.rp.rpId");
    expect(src).toContain("counter: cred.counter");
  });

  it("binds a challenge to the exact action hash with timing-safe comparison", () => {
    const src = read("src/lib/step-up.ts");
    expect(src).toContain("timingSafeEqual");
    expect(src).toContain("action_mismatch");
  });
});

describe("RED TEAM E: session CSRF and redirect boundaries", () => {
  it("fails closed for chrome-extension API proxy origins when no explicit allowlist is configured", async () => {
    const old = process.env.ALLOWED_EXTENSION_IDS;
    delete process.env.ALLOWED_EXTENSION_IDS;
    try {
      const { proxy } = await import("@/proxy");
      const request = new NextRequest("https://fazer.pro/api/verify/intents", {
        method: "POST",
        headers: { origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab", host: "fazer.pro" },
      });
      const res = proxy(request);
      expect(res).toBeInstanceOf(Response);
      expect(res?.status).toBe(403);
    } finally {
      if (old === undefined) delete process.env.ALLOWED_EXTENSION_IDS;
      else process.env.ALLOWED_EXTENSION_IDS = old;
    }
  });

  it("allows push subscribe and unsubscribe only for explicitly allowlisted extension origins", async () => {
    const old = process.env.ALLOWED_EXTENSION_IDS;
    const extensionId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab";
    process.env.ALLOWED_EXTENSION_IDS = extensionId;
    try {
      const { proxy } = await import("@/proxy");
      for (const [method, path] of [
        ["POST", "/api/notifications/push/subscribe"],
        ["DELETE", "/api/notifications/push/unsubscribe"],
      ] as const) {
        const trusted = new NextRequest(`https://fazer.pro${path}`, {
          method,
          headers: { origin: `chrome-extension://${extensionId}`, host: "fazer.pro" },
        });
        expect(proxy(trusted)).toBeUndefined();

        const untrusted = new NextRequest(`https://fazer.pro${path}`, {
          method,
          headers: { origin: "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbc", host: "fazer.pro" },
        });
        const blocked = proxy(untrusted);
        expect(blocked).toBeInstanceOf(Response);
        expect(blocked?.status).toBe(403);
      }
    } finally {
      if (old === undefined) delete process.env.ALLOWED_EXTENSION_IDS;
      else process.env.ALLOWED_EXTENSION_IDS = old;
    }
  });

  it("rejects external and backslash redirect variants in sign-in next paths", () => {
    for (const hostile of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "/\\\\evil.example",
      "javascript:alert(1)",
      "/sign-in?next=//evil.example",
    ]) {
      expect(safeNext(hostile)).toBe("/wallet");
    }
    expect(safeNext("/send/x/alice?amount=5")).toBe("/send/x/alice?amount=5");
  });
});

describe("RED TEAM B3: Chat Lock PIN replacement exploit", () => {
  afterEach(() => {
    vi.doUnmock("next/server");
    vi.doUnmock("@/db/client");
    vi.doUnmock("@/lib/session");
    vi.doUnmock("@/lib/rate-limit");
    vi.doUnmock("@/lib/chat-events");
    vi.doUnmock("@/lib/chat-server");
    vi.resetModules();
  });

  it("refuses to overwrite an existing lock PIN when currentPin is omitted or wrong", async () => {
    const existingHash = hashLockPin("1234");
    const writes: unknown[] = [];
    const database = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ chatLockPinHash: existingHash }],
          }),
        }),
      }),
      insert: () => ({
        values: (values: unknown) => ({
          onConflictDoUpdate: async () => {
            writes.push(values);
          },
        }),
      }),
    };
    vi.resetModules();
    vi.doMock("next/server", () => ({ connection: async () => {} }));
    vi.doMock("@/db/client", () => ({ db: () => database, ensureDbWarm: async () => true }));
    vi.doMock("@/lib/session", () => ({ requireUser: async () => ({ id: "victim-user" }) }));
    vi.doMock("@/lib/rate-limit", () => ({ limitRequest: async () => null, peekRateLimit: async () => null }));
    vi.doMock("@/lib/chat-events", () => ({ publishChatEvent: async () => {}, isUserOnline: () => false }));
    vi.doMock("@/lib/chat-server", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/lib/chat-server")>()),
      getOrDefaultChatSettings: async () => ({ hasLockPin: true }),
    }));
    const { POST } = await import("../app/api/chat/settings/lock-pin/route");
    const post = (body: unknown) =>
      new Request("https://fazer.pro/api/chat/settings/lock-pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const missingCurrent = await POST(post({ action: "set", pin: "9999" }));
    expect(missingCurrent.status).toBe(403);
    expect(writes).toHaveLength(0);

    const wrongCurrent = await POST(post({ action: "set", pin: "9999", currentPin: "0000" }));
    expect(wrongCurrent.status).toBe(403);
    expect(writes).toHaveLength(0);

    const correctCurrent = await POST(post({ action: "set", pin: "9999", currentPin: "1234" }));
    expect(correctCurrent.status).toBe(200);
    expect(writes).toHaveLength(1);
  });
});

describe("RED TEAM G: AI prompt-injection privilege boundary", () => {
  it("has no server-side LLM tool capable of signing, broadcasting, or debiting funds", () => {
    const messagesRoute = read("src/app/api/chat/conversations/[id]/messages/route.ts");
    expect(messagesRoute).not.toContain("streamText");
    expect(messagesRoute).not.toContain("toolCall");
    expect(messagesRoute).not.toContain("executeTransfer");
    expect(messagesRoute).not.toContain("broadcast");
  });
});

describe("RED TEAM E: Origin-less fetch-metadata bypass on extension-read GET routes", () => {
  // Regression: `(!origin || extensionAllowed)` used to skip every fetch-metadata check for
  // /api/notifications/latest and /api/extension/sync, so a cross-site fetch with no Origin
  // header sailed through. Only an allowlisted extension origin may short-circuit now.
  const extensionId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab";

  for (const path of ["/api/notifications/latest", "/api/extension/sync"] as const) {
    it(`blocks GET ${path} without Origin when Sec-Fetch-Site is cross-site`, async () => {
      const { proxy } = await import("@/proxy");
      const request = new NextRequest(`https://fazer.pro${path}`, {
        method: "GET",
        headers: { host: "fazer.pro", "sec-fetch-site": "cross-site" },
      });
      const res = proxy(request);
      expect(res).toBeInstanceOf(Response);
      expect(res?.status).toBe(403);
      await expect(res!.json()).resolves.toMatchObject({ error: { code: "CROSS_SITE_REQUEST" } });
    });

    it(`allows GET ${path} without Origin when Sec-Fetch-Site is same-origin`, async () => {
      const { proxy } = await import("@/proxy");
      const request = new NextRequest(`https://fazer.pro${path}`, {
        method: "GET",
        headers: { host: "fazer.pro", "sec-fetch-site": "same-origin" },
      });
      expect(proxy(request)).toBeUndefined();
    });

    it(`allows GET ${path} for an allowlisted extension origin even when cross-site`, async () => {
      const old = process.env.ALLOWED_EXTENSION_IDS;
      process.env.ALLOWED_EXTENSION_IDS = extensionId;
      try {
        const { proxy } = await import("@/proxy");
        const request = new NextRequest(`https://fazer.pro${path}`, {
          method: "GET",
          headers: {
            host: "fazer.pro",
            origin: `chrome-extension://${extensionId}`,
            "sec-fetch-site": "cross-site",
          },
        });
        expect(proxy(request)).toBeUndefined();
      } finally {
        if (old === undefined) delete process.env.ALLOWED_EXTENSION_IDS;
        else process.env.ALLOWED_EXTENSION_IDS = old;
      }
    });
  }
});

describe("RED TEAM E2: extension origin allowlist hardening (wave 3)", () => {
  const withIds = async (ids: string, nodeEnv: string, origin: string) => {
    const oldIds = process.env.ALLOWED_EXTENSION_IDS;
    process.env.ALLOWED_EXTENSION_IDS = ids;
    vi.stubEnv("NODE_ENV", nodeEnv);
    try {
      vi.resetModules();
      const { proxy } = await import("@/proxy");
      const request = new NextRequest("https://fazer.pro/api/verify/intents", {
        method: "POST",
        headers: { origin, host: "fazer.pro", "sec-fetch-site": "cross-site" },
      });
      const res = proxy(request);
      return res === undefined ? "allowed" : res.status;
    } finally {
      vi.unstubAllEnvs();
      if (oldIds === undefined) delete process.env.ALLOWED_EXTENSION_IDS;
      else process.env.ALLOWED_EXTENSION_IDS = oldIds;
    }
  };
  const validId = "apebmljnjgpppiaojmdmehdhpdknngji";

  it("honors the wildcard in development/test but ignores it in production", async () => {
    const origin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab";
    expect(await withIds("*", "test", origin)).toBe("allowed");
    expect(await withIds("*", "production", origin)).toBe(403);
    expect(await withIds("*,other", "production", origin)).toBe(403);
  });

  it("drops malformed entries and still accepts a valid id in production", async () => {
    expect(await withIds(`bad-entry,${validId}`, "production", `chrome-extension://${validId}`)).toBe("allowed");
    expect(await withIds("bad-entry", "production", `chrome-extension://${validId}`)).toBe(403);
  });
});
