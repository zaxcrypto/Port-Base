import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  isAuthLatched,
  isProtectedApiGetPath,
  latchedResponse,
  resetAuthLatchForTests,
  tripAuthLatch,
} from "./auth-latch";

const src = (p: string) => readFileSync(join(__dirname, p), "utf8");

describe("auth latch", () => {
  beforeEach(() => resetAuthLatchForTests());

  it("starts unlatched, trips, and resets", () => {
    expect(isAuthLatched()).toBe(false);
    tripAuthLatch();
    expect(isAuthLatched()).toBe(true);
    resetAuthLatchForTests();
    expect(isAuthLatched()).toBe(false);
  });

  it("classifies protected vs public api paths", () => {
    for (const path of [
      "/api/me",
      "/api/wallet",
      "/api/wallet/stream",
      "/api/notifications",
      "/api/notifications/latest",
      "/api/security/app-lock/status",
      "/api/tokenized-stocks",
      "/api/extension/sync",
      "/api/accounts",
      "/api/accounts/x",
      "/api/auth/2fa/status",
      "/api/auth/2sv/status",
    ]) {
      expect(isProtectedApiGetPath(path), path).toBe(true);
    }
    for (const path of [
      "/api/auth/session",
      "/api/auth/logout",
      "/api/health",
      "/api/webhooks/circle",
      "/api/public-profile/sam",
      "/api/resolve/sam",
      "/api/claim",
      "/api/claim/telegram/preview",
      "/api/oauth/x/start",
      "/not-api",
    ]) {
      expect(isProtectedApiGetPath(path), path).toBe(false);
    }
  });

  it("synthesizes a 401 shaped like the API's auth error", async () => {
    const res = latchedResponse();
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe("UNAUTHORIZED");
  });
});

describe("auth latch wiring", () => {
  it("extensionFetch short-circuits latched protected GETs and trips on 401", () => {
    const bridge = src("extension-bridge.ts");
    expect(bridge).toContain("isAuthLatched()");
    expect(bridge).toContain("isProtectedApiGetPath(path)");
    expect(bridge).toContain("latchedResponse()");
    expect(bridge).toContain("isAuthProbe(init)");
    // Both the direct fetch and the worker-proxy paths arm the latch on a real 401.
    expect(bridge.match(/tripAuthLatch\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it("session probe carries the bypass header and resets on signed-in", () => {
    const session = src("../components/session.tsx");
    expect(session).toContain("authProbe: true");
    expect(session).toContain("resetAuthLatch()");
    expect(session).toContain("tripAuthLatch()");
  });

  it("wallet stream, fallback poll, auto-retry and visible reload all halt while latched", () => {
    const wallet = src("use-live-wallet.ts");
    expect(wallet.match(/isAuthLatched\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
  });

  it("notifications list and 2FA status gate on the latch", () => {
    expect(src("use-notifications.ts")).toContain("isAuthLatched()");
    expect(src("use-two-factor-status.ts")).toContain("isAuthLatched()");
  });
});
