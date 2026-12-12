import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiRequest } from "./api/client";

const root = join(__dirname, "..");
const useApiSrc = readFileSync(join(root, "lib/api/use-api.ts"), "utf8");
const gateSrc = readFileSync(join(root, "components/app-lock-gate.tsx"), "utf8");
const liveWalletSrc = readFileSync(join(root, "lib/use-live-wallet.ts"), "utf8");
const telegramSrc = readFileSync(join(root, "lib/telegram-context.tsx"), "utf8");

describe("cross-context API auth defaults", () => {
  it("apiRequest defaults to include credentials and no-store cache", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 })) as typeof fetch;
    await apiRequest("/api/wallet", z.object({}), {}, fetchImpl);
    const init = vi.mocked(fetchImpl).mock.calls[0]?.[1];
    expect(init?.credentials).toBe("include");
    expect(init?.cache).toBe("no-store");
  });
});

describe("Telegram WebView wallet loading hardening", () => {
  it("useApi uses an explicit AbortController timeout that always settles inflight state", () => {
    expect(useApiSrc).toContain("new AbortController()");
    expect(useApiSrc).toContain("setTimeout(() => controller.abort(), timeoutMs)");
    expect(useApiSrc).toContain("clearTimeout(timeout)");
    expect(useApiSrc).not.toContain("AbortSignal.timeout(timeoutMs)");
    expect(useApiSrc).toContain("remote: { ...s.remote, refreshing: false }");
  });

  it("use-live-wallet waits for Telegram auth, reloads after sign-in, and defers unauthenticated SSE", () => {
    expect(liveWalletSrc).toContain("WALLET_FETCH_TIMEOUT_MS = 12_000");
    expect(liveWalletSrc).toContain("useTelegramWebApp()");
    expect(liveWalletSrc).toContain("const effectiveEnabled = enabled && (!isTma || authReady)");
    expect(liveWalletSrc).toContain('window.addEventListener("fazer:session-signed-in", onSessionSignedIn)');
    expect(liveWalletSrc).toContain('invalidateApiCache("/api/wallet")');
    expect(liveWalletSrc).toContain('remote.status !== "loading"');
    expect(liveWalletSrc).toContain('remote.error.status === 401');
    expect(liveWalletSrc).toContain("withCredentials: true");
    expect(liveWalletSrc).toContain('credentials: "include"');
  });

  it("Telegram session exchange calls include cookies and bypass cached auth responses", () => {
    const exchange = telegramSrc.slice(telegramSrc.indexOf('fetch("/api/auth/tma/exchange"'), telegramSrc.indexOf('fetch("/api/auth/tma/exchange"') + 450);
    const silent = telegramSrc.slice(telegramSrc.indexOf('fetch("/api/auth/telegram-mini-app"'), telegramSrc.indexOf('fetch("/api/auth/telegram-mini-app"') + 450);
    for (const block of [exchange, silent]) {
      expect(block).toContain('credentials: "include"');
      expect(block).toContain('cache: "no-store"');
    }
  });
});

describe("extension overlay App Lock authentication", () => {
  it("AppLockGate uses extensionFetch for proxied auth routes", () => {
    for (const path of [
      "/api/security/app-lock/status",
      "/api/security/app-lock/verify",
      "/api/security/app-lock/lock",
      "/api/security/app-lock/extend",
      "/api/auth/2fa/verify/passkey/options",
    ]) {
      expect(gateSrc).toContain(`extensionFetch("${path}"`);
    }
  });

  it("AppLockGate distinguishes expired sessions from bad PIN, TOTP, and passkey attempts", () => {
    expect(gateSrc).toContain('res.status === 401 && body?.error?.code !== "PASSKEY_INVALID"');
    expect(gateSrc).toContain('verRes.status === 401 && body?.error?.code !== "PASSKEY_INVALID"');
    expect(gateSrc).toContain("Your session expired. Sign in again to continue.");
    expect(gateSrc).toContain("requestSessionRefresh()");
    expect(gateSrc).toContain("Incorrect PIN. Try again.");
    expect(gateSrc).toContain("That code did not work. Try again.");
  });
});
