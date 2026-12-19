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
    // Standard unprefixed property must come last so LightningCSS never strips it in production builds.
    expect(css.indexOf("-webkit-backdrop-filter: none;\n  backdrop-filter: none;")).toBeGreaterThan(-1);
    // The opaque fallback exists and is theme-token driven (light + dark aware).
    expect(css).toContain("html[data-android-webview=\"true\"] .fazer-android-solid");
    expect(css).toContain("color-mix(in srgb, var(--card) 96%, transparent)");
    // The key frosted surfaces opt into the solid fallback.
    for (const file of ["src/components/app-nav.tsx", "src/components/dynamic-island-toast.tsx", "src/app/(app)/wallet/wallet-overview.tsx"]) {
      const content = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(content, file).toContain("fazer-android-solid");
    }
  });

  it("disables Light Mode SVG grain, hero glass blur, toast blur, drop-shadow-xs, and card shadows strictly under Android attribute", () => {
    expect(css).toContain('html[data-android-webview="true"] {\n  --grain: none;\n}');
    expect(css).toContain('html[data-android-webview="true"] .hero-liquid-glass');
    expect(css).toContain('html[data-android-webview="true"] .hero-liquid-glass-compact');
    expect(css).toContain('html[data-android-webview="true"] [data-sonner-toaster] .dynamic-island-toast');
    expect(css).toContain('html[data-android-webview="true"] .drop-shadow-xs');
    expect(css).toContain('html[data-android-webview="true"] .fazer-android-card');
    expect(css).toContain('html.dark[data-android-webview="true"] .fazer-android-card');
    // Hiding the bottom nav on drawer open keeps its GPU layer alive instead of display:none.
    const hideBlock = css.slice(css.indexOf("body.drawer-open #mobile-bottom-nav"), css.indexOf("/* Lock window scroll only"));
    expect(hideBlock).not.toContain("display: none");
    expect(hideBlock).toContain("visibility: hidden !important;");
  });

  it("keeps useLockBodyScroll singleton ref-counted with zero per-pixel DOM scans", () => {
    const lockSrc = readFileSync(resolve(process.cwd(), "src/lib/use-lock-body-scroll.ts"), "utf8");
    expect(lockSrc).toContain("if (lockCount === 0) {");
    expect(lockSrc).not.toContain("document.querySelector('[role=\"dialog\"]')");
  });

  it("removes FLIP layout props from idle QuickAction tiles and sheet drawers", () => {
    const asideSrc = readFileSync(resolve(process.cwd(), "src/components/aside-quick-start.tsx"), "utf8");
    expect(asideSrc).toContain("layout={isEditing}");
    for (const file of [
      "src/components/swap-drawer.tsx",
      "src/components/vaults-drawer.tsx",
      "src/components/cctp-bridge-drawer.tsx",
      "src/components/quick-settings-sheet.tsx",
      "src/features/vaults/components/vault-borrow-drawer.tsx",
    ]) {
      const content = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(content, file).not.toMatch(/^\s*layout$/m);
    }
  });

  it("uses async icon decoding, Android card shadow class, and idle drawer preloading on /wallet", () => {
    const tokenListSrc = readFileSync(resolve(process.cwd(), "src/components/token-chain-list.tsx"), "utf8");
    expect(tokenListSrc).toContain('decoding="async"');
    expect(tokenListSrc).not.toContain('decoding="sync"');
    expect(tokenListSrc).toContain("fazer-android-card");

    const walletShellSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/wallet/wallet-shell.tsx"), "utf8");
    expect(walletShellSrc).toContain("scheduleWalletDrawerPreload()");
  });

  it("isolates Android drawer paint, disables skeleton pulse layers, and limits Base Blue map filter cost", () => {
    expect(css).toContain('html[data-android-webview="true"] [data-slot="skeleton"]');
    expect(css).toContain("animation: none !important;");
    expect(css).toContain('html[data-android-webview="true"] [data-drawer-portal="true"] [role="dialog"]');
    expect(css).toContain("isolation: isolate;");
    expect(css).toContain("contain: layout style;");
    expect(css).toContain('html[data-android-webview="true"] .wallet-scroll-driven:not([data-hero-motion="true"])');
    expect(css).toContain('html[data-android-webview="true"][data-palette="base-blue"] .wallet-hero-map');

    const heroCardSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/wallet/wallet-hero-card.tsx"), "utf8");
    expect(heroCardSrc).toContain('data-hero-motion="true"');

    const drawerShellSrc = readFileSync(resolve(process.cwd(), "src/components/drawer-shell.tsx"), "utf8");
    expect(drawerShellSrc).toContain('data-drawer-portal="true"');
  });

  it("prevents idle GPU row layers, first-frame sheet opacity bleed, and Activity route destruction", () => {
    const swipeSrc = readFileSync(resolve(process.cwd(), "src/components/swipeable-row.tsx"), "utf8");
    expect(swipeSrc).toContain('dragging ? "transform-gpu" : "transition-transform duration-200 ease-out"');
    expect(swipeSrc).not.toContain('"relative transform-gpu"');

    const assetSheetSrc = readFileSync(resolve(process.cwd(), "src/components/asset-detail-sheet.tsx"), "utf8");
    expect(assetSheetSrc).toContain("hasNavigatedView ? { opacity: 0, x:");

    const appNavSrc = readFileSync(resolve(process.cwd(), "src/components/app-nav.tsx"), "utf8");
    expect(appNavSrc).toContain('className={showPending ? "hidden" : "contents"}');

    const swapViewSrc = readFileSync(resolve(process.cwd(), "src/components/swap-view.tsx"), "utf8");
    expect(swapViewSrc).not.toContain('decoding="sync"');
    expect(swapViewSrc).toContain("useLazyMount(receiveOpen)");

    const vaultsViewSrc = readFileSync(resolve(process.cwd(), "src/features/vaults/vaults-view.tsx"), "utf8");
    expect(vaultsViewSrc).toContain("useLazyMount(Boolean(depositVault))");
    expect(vaultsViewSrc).toContain("useLazyMount(Boolean(borrowMarket))");

    const profileViewSrc = readFileSync(resolve(process.cwd(), "src/features/profile/profile-view.tsx"), "utf8");
    expect(profileViewSrc).toContain("useLazyMount(editWizardOpen)");
    expect(profileViewSrc).toContain("useLazyMount(settingsSheetOpen)");
  });

  it("enforces audit catches: action circle SVG filter reset, muted pill contrast, scoped layoutIds, solid blur fallbacks, and lazy portals", () => {
    expect(css).toContain('html[data-android-webview="true"] [data-action-circle] svg');

    const assetSheetSrc = readFileSync(resolve(process.cwd(), "src/components/asset-detail-sheet.tsx"), "utf8");
    expect(assetSheetSrc).not.toContain("fazer-android-solid bg-muted/90");
    expect(assetSheetSrc).toContain("fazer-android-solid bg-card/95");

    const filtersSrc = readFileSync(resolve(process.cwd(), "src/features/vaults/components/vault-filters-bar.tsx"), "utf8");
    expect(filtersSrc).toContain("active-vault-network-filter-${");

    const appNavSrc = readFileSync(resolve(process.cwd(), "src/components/app-nav.tsx"), "utf8");
    expect(appNavSrc).toContain("active-bottom-tab-${");

    for (const file of [
      "src/features/chat/calls/call-island.tsx",
      "src/components/push-notifications.tsx",
      "src/features/vaults/components/earn-overview-hero.tsx",
    ]) {
      const content = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(content, file).toContain("fazer-android-solid");
    }

    const eligibilitySrc = readFileSync(resolve(process.cwd(), "src/app/landing/eligibility-flow.tsx"), "utf8");
    expect(eligibilitySrc).not.toContain("useLockBodyScroll");

    const bridgeClientSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/bridge/bridge-page-client.tsx"), "utf8");
    expect(bridgeClientSrc).toContain("useLazyMount(historyOpen)");

    const activitySrc = readFileSync(resolve(process.cwd(), "src/components/activity.tsx"), "utf8");
    expect(activitySrc).toContain("useLazyMount(open)");
  });
});
