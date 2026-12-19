import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isAndroidUserAgent } from "./android-webview";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
const providersSrc = readFileSync(resolve(process.cwd(), "src/components/providers.tsx"), "utf8");

describe("isAndroidUserAgent", () => {
  it("detects Android Chrome and Android WebView user agents", () => {
    const androidChrome =
      "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro Build/UQ1A.240105.004) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.6167.143 Mobile Safari/537.36";
    const androidWebView =
      "Mozilla/5.0 (Linux; Android 13; SM-G991B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36";
    const telegramAndroidWebView =
      "Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36 Telegram-Android/10.5.0";
    for (const ua of [androidChrome, androidWebView, telegramAndroidWebView]) {
      expect(isAndroidUserAgent(ua), ua).toBe(true);
    }
  });

  it("never flags iOS WKWebView or desktop browsers", () => {
    const iPhone =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
    const iPad =
      "Mozilla/5.0 (iPad; CPU OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1";
    const mac =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36";
    const windows =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36";
    for (const ua of [iPhone, iPad, mac, windows]) {
      expect(isAndroidUserAgent(ua), ua).toBe(false);
    }
  });
});

describe("Android WebView blur fallback scoping", () => {
  it("stamps data-android-webview from providers and scopes every override to it", () => {
    expect(providersSrc).toContain('document.documentElement.setAttribute("data-android-webview", "true")');
    expect(providersSrc).toContain("isAndroidUserAgent(navigator.userAgent)");
    // The whole override block lives strictly under the android attribute - never global.
    const scopeCount = css.split('html[data-android-webview="true"]').length - 1;
    expect(scopeCount).toBeGreaterThanOrEqual(8);
    expect(css).not.toMatch(/^\.backdrop-blur/m);
    for (const cls of [
      ".backdrop-blur-2xl",
      ".backdrop-blur-xl",
      ".backdrop-blur-md",
      ".backdrop-saturate-150",
      ".backdrop-saturate-\\[180\\%\\]",
    ]) {
      expect(css).toContain(`html[data-android-webview="true"] ${cls}`);
    }
    expect(css).toContain("backdrop-filter: none;");
    expect(css).toContain("-webkit-backdrop-filter: none;");
    // The opaque fallback exists and is theme-token driven (light + dark aware).
    expect(css).toContain("html[data-android-webview=\"true\"] .fazer-android-solid");
    expect(css).toContain("color-mix(in srgb, var(--card) 96%, transparent)");
    // The key frosted surfaces opt into the solid fallback.
    for (const file of ["src/components/app-nav.tsx", "src/components/dynamic-island-toast.tsx", "src/app/(app)/wallet/wallet-overview.tsx"]) {
      const content = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(content, file).toContain("fazer-android-solid");
    }
  });
});
