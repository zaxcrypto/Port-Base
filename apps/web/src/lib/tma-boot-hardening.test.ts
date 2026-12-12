import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearExplicitLogout,
  EXPLICIT_LOGOUT_KEY,
  hasExplicitLogout,
  markExplicitLogout,
  TMA_SIGNED_OUT_KEY,
} from "@/lib/telegram-web-app";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("explicit logout localStorage helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("marks, reads, and clears both logout flags together", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });

    expect(hasExplicitLogout()).toBe(false);
    markExplicitLogout();
    expect(store.get(TMA_SIGNED_OUT_KEY)).toBe("1");
    expect(store.get(EXPLICIT_LOGOUT_KEY)).toBe("1");
    expect(hasExplicitLogout()).toBe(true);

    clearExplicitLogout();
    expect(store.has(TMA_SIGNED_OUT_KEY)).toBe(false);
    expect(store.has(EXPLICIT_LOGOUT_KEY)).toBe(false);
    expect(hasExplicitLogout()).toBe(false);
  });

  it("treats either legacy or boot-era flag as an explicit logout and fails closed on storage errors", () => {
    const store = new Map<string, string>([[EXPLICIT_LOGOUT_KEY, "1"]]);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    });
    expect(hasExplicitLogout()).toBe(true);

    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("denied");
        },
      },
    });
    expect(hasExplicitLogout()).toBe(false);
  });

  it("is SSR-safe when window is unavailable", () => {
    vi.stubGlobal("window", undefined);
    expect(hasExplicitLogout()).toBe(false);
    expect(() => markExplicitLogout()).not.toThrow();
    expect(() => clearExplicitLogout()).not.toThrow();
  });
});

describe("Telegram Mini App boot hardening", () => {
  it("layout suppresses frame-zero boot after explicit logout and always bounds the marker", () => {
    const layout = src("src/app/layout.tsx");
    expect(layout).toContain('bg-[#F7F8FA] dark:bg-[#0a0c11]');
    expect(layout).toContain('localStorage.getItem("fazer.tma.signedOut")==="1"');
    expect(layout).toContain('localStorage.getItem("fazer_explicit_logout")==="1"');
    expect(layout).toContain("/^auth_[A-Za-z0-9_-]{43}$/");
    expect(layout).toContain('setTimeout(function(){document.documentElement.removeAttribute("data-tma-boot")},${BOOT_SPLASH_DEADLINE_MS})');
    expect(layout).toContain('import { BOOT_SPLASH_DEADLINE_MS } from "@/lib/boot-timing"');
    expect(layout).not.toContain("cookies(");
  });

  it("client state reset preserves both explicit logout flags", () => {
    const reset = src("src/lib/client-state-reset.ts");
    expect(reset).toContain("EXPLICIT_LOGOUT_KEY");
    const preserved = reset.slice(reset.indexOf("PRESERVED_LOCAL_STORAGE_KEYS"), reset.indexOf("type ResetListener"));
    expect(preserved).toContain("TMA_SIGNED_OUT_KEY,");
    expect(preserved).toContain("EXPLICIT_LOGOUT_KEY,");
  });

  it("session sign-out marks both flags, cross-tab revalidation watches both, and signed-in clears them", () => {
    const session = src("src/components/session.tsx");
    expect(session).toContain("markExplicitLogout()");
    expect(session).toContain("event.key === EXPLICIT_LOGOUT_KEY");
    expect(session).toContain("clearExplicitLogout()");
    expect(session).toContain('pathname !== "/panel" && session.status === "loading"');
  });

  it("explicit sign-in initiation clears the logout flag", () => {
    const form = src("src/app/sign-in/sign-in-form.tsx");
    expect(form).toContain('import { clearExplicitLogout } from "@/lib/telegram-web-app"');
    expect(form.indexOf("clearExplicitLogout();\n    setPending(true);")).toBeGreaterThan(-1);
    expect(form.indexOf("clearExplicitLogout();\n    setEmailBusy(true);")).toBeGreaterThan(-1);
  });

  it("telegram provider uses themed WebView colors and bounded auth fetches", () => {
    const context = src("src/lib/telegram-context.tsx");
    expect(context).toContain("export const TMA_AUTH_TIMEOUT_MS = 3_000");
    expect(context).toContain('state.themeParams.bg_color ?? (isDark ? "#0a0c11" : "#F7F8FA")');
    expect(context).not.toContain('"#000000"');
    expect(context).toContain("new AbortController()");
    expect(context).toContain("setTimeout(() => controller.abort(), TMA_AUTH_TIMEOUT_MS)");
    expect(context).toContain("clearTimeout(timeout)");
    expect(context).toContain("authReady: !hasAuthCode && hasExplicitLogout()");
    expect(context).toContain("const watchdog = setTimeout(() => setAttemptDone(true), TMA_AUTH_TIMEOUT_MS)");
    expect(context).toContain("if (hasExplicitLogout()) return;");
    expect(context).toContain("clearExplicitLogout()");
  });

  it("gate hides the splash immediately after explicit logout and releases it at the shared boot deadline", () => {
    const gate = src("src/app/tma-gate.tsx");
    expect(gate).toContain("const explicitlySignedOut = hasExplicitLogout() && !hasAuthCode");
    expect(gate).toContain("hydrated && isTma && !explicitlySignedOut &&");
    expect(gate).toContain("Math.max(0, BOOT_SPLASH_DEADLINE_MS - performance.now())");
    expect(gate).toContain("setTimeout(() => setSplashTimedOut(true), remaining)");
    expect(gate).toContain("useSyncExternalStore(subscribeToHydration, () => true, () => false)");
    expect(gate).toContain("if (hydrated) document.documentElement.removeAttribute");
    expect(gate).toContain('showSplash && !splashTimedOut ? "grid" : "hidden"');
    expect(gate).toContain('showSplash && !splashTimedOut ? "hidden" : undefined');
  });
});
