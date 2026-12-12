import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  clearTmaAppLockAlive,
  hasTmaAppLockAliveMarker,
  markTmaAppLockAlive,
  TMA_APP_LOCK_ALIVE_KEY,
} from "./app-lock-state";
import { isTelegramWebViewEnvironment, TMA_ENV_MARKER_KEY } from "./telegram-web-app";

const gateSrc = readFileSync(join(__dirname, "..", "components", "app-lock-gate.tsx"), "utf8");
const shellGateSrc = readFileSync(join(__dirname, "..", "components", "shell-app-lock-gate.tsx"), "utf8");
const stateLibSrc = readFileSync(join(__dirname, "app-lock-state.ts"), "utf8");
const lockRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "security", "app-lock", "lock", "route.ts"), "utf8");
const statusRouteSrc = readFileSync(join(__dirname, "..", "app", "api", "security", "app-lock", "status", "route.ts"), "utf8");

function makeStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe("synchronous Telegram WebView detection", () => {
  it("returns false in a plain browser with no Telegram signals", () => {
    const storage = makeStorage();
    expect(isTelegramWebViewEnvironment({}, { search: "", hash: "" }, undefined, storage)).toBe(false);
    expect(storage.map.has(TMA_ENV_MARKER_KEY)).toBe(false);
  });

  it("detects TelegramWebviewProxy synchronously before telegram-web-app.js loads and caches the marker", () => {
    const storage = makeStorage();
    expect(
      isTelegramWebViewEnvironment({ TelegramWebviewProxy: {} }, { search: "", hash: "" }, undefined, storage),
    ).toBe(true);
    expect(storage.map.get(TMA_ENV_MARKER_KEY)).toBe("1");
    // Subsequent in-WebView navigation without URL params stays detected via sessionStorage.
    expect(isTelegramWebViewEnvironment({}, { search: "", hash: "" }, undefined, storage)).toBe(true);
  });

  it("detects tgWebAppData and tgWebAppPlatform in hash or query", () => {
    const storageA = makeStorage();
    expect(
      isTelegramWebViewEnvironment({}, { search: "", hash: "#tgWebAppData=user%3D1&tgWebAppVersion=7" }, undefined, storageA),
    ).toBe(true);
    const storageB = makeStorage();
    expect(
      isTelegramWebViewEnvironment({}, { search: "?tgWebAppPlatform=android", hash: "" }, undefined, storageB),
    ).toBe(true);
  });

  it("detects data-tma and data-tma-boot document attributes and Telegram.WebApp.initData", () => {
    const docBoot = { documentElement: { hasAttribute: (name: string) => name === "data-tma-boot" } };
    expect(isTelegramWebViewEnvironment({}, { search: "", hash: "" }, docBoot, makeStorage())).toBe(true);

    const winSdk = { Telegram: { WebApp: { initData: "user=1&hash=abc" } } };
    expect(isTelegramWebViewEnvironment(winSdk, { search: "", hash: "" }, undefined, makeStorage())).toBe(true);
  });

  it("never throws when sessionStorage is blocked", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(isTelegramWebViewEnvironment({ TelegramWebviewProxy: {} }, { search: "", hash: "" }, undefined, broken)).toBe(true);
    expect(isTelegramWebViewEnvironment({}, { search: "", hash: "" }, undefined, broken)).toBe(false);
  });
});

describe("TMA alive marker clearing", () => {
  it("clearTmaAppLockAlive never throws outside a browser and state helpers clear it on reset", () => {
    expect(TMA_APP_LOCK_ALIVE_KEY).toBe("fazer:tma-app-lock-alive");
    expect(() => markTmaAppLockAlive()).not.toThrow();
    expect(() => clearTmaAppLockAlive()).not.toThrow();
    expect(hasTmaAppLockAliveMarker()).toBe(false);
    expect(stateLibSrc).toContain("clearTmaAppLockAlive();");
  });
});

describe("TMA App Lock fail-closed bypass guards", () => {
  it("recheckServerUnlock refuses to unlock a cold TMA WebView without the alive marker", () => {
    const start = gateSrc.indexOf("const recheckServerUnlock = () => {");
    const end = gateSrc.indexOf("const handleSharedUpdate =", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = gateSrc.slice(start, end);
    expect(body).toContain("isTelegramWebViewEnvironment()");
    expect(body).toContain("if (isTmaRef.current && !hasTmaAppLockAliveMarker())");
    expect(body).toContain("clearTmaAppLockAlive();");
    expect(body).toContain("issueServerLock()");
    expect(gateSrc).toContain('extensionFetch("/api/security/app-lock/lock"');
  });

  it("blocks pre-paint Home flash on cold TMA launch when serverLockState is unlocked", () => {
    expect(gateSrc).toContain("useLayoutEffect(");
    expect(gateSrc).toContain('setState({ kind: "checking" });');
  });

  it("enforces cold-launch lock if isTma flips true after status already resolved", () => {
    expect(gateSrc).toContain(
      'if (!isTma || state.kind !== "unlocked" || !appLockRequiredRef.current || hasTmaAppLockAliveMarker()) return;',
    );
  });

  it("clears the TMA alive marker on lockNow, lockForClose, and sign-out", () => {
    const occurrences = gateSrc.match(/clearTmaAppLockAlive\(\);/g) ?? [];
    expect(occurrences.length).toBeGreaterThanOrEqual(5);
  });

  it("ShellAppLockGate stays gated when /api/me is temporarily unavailable", () => {
    expect(shellGateSrc).toContain('session.status === "loading" || session.status === "unavailable"');
  });

  it("lockForClose and handleSharedUpdate never lock with empty methods (prevents false Create your PIN flash)", () => {
    expect(gateSrc).toContain(
      "if (!appLockRequiredRef.current || (!methods.pin && !methods.passkey && !methods.totp && methods.legacyPassword !== true)) return;",
    );
    expect(gateSrc).toContain(
      "if (!appLockRequiredRef.current || (!currentMethods.pin && !currentMethods.passkey && !currentMethods.totp && currentMethods.legacyPassword !== true))",
    );
  });

  it("fails closed on malformed /api/security/app-lock/status payloads instead of unlocking or showing create-pin", () => {
    expect(gateSrc).toContain('typeof data.required !== "boolean"');
    expect(gateSrc).toContain('typeof raw.required !== "boolean"');
  });

  it("lock route uses getRequestSession with structured logging and both lock/status set private, no-store", () => {
    expect(lockRouteSrc).toContain("getRequestSession()");
    expect(lockRouteSrc).toContain('log.warn("app-lock/lock failed to record server lock"');
    expect(lockRouteSrc).toContain('"Cache-Control", "private, no-store"');
    expect(statusRouteSrc).toContain('"Cache-Control": "private, no-store"');
  });
});
