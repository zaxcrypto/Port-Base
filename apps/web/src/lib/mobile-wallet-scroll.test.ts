import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const walletFile = (file: string) => readFileSync(join(__dirname, "..", "app", "(app)", "wallet", file), "utf8");
// The shell's frame and the hero card's markup live in their shared presentational modules.
const walletShell = walletFile("wallet-shell.tsx") + walletFile("wallet-shell-layout.tsx");
const walletOverview = walletFile("wallet-overview.tsx") + walletFile("wallet-hero-card.tsx");
const appShell = readFileSync(join(__dirname, "..", "components", "app-shell.tsx"), "utf8");

describe("mobile wallet first-scroll stability invariants", () => {
  it("disables CSS scroll anchoring and declares vertical touch panning on the wallet scroll container", () => {
    expect(walletShell).toContain("[overflow-anchor:none]");
    expect(walletShell).toContain("touch-pan-y");
  });

  it("never mutates the --hero-h spacer mid-scroll and attaches the scroll listener once", () => {
    expect(walletOverview).toContain("if (!heroHeightInitialized || scrollEl.scrollTop <= 0)");
    expect(walletOverview).toContain("pendingHeroHeightMeasure");
    expect(walletOverview).toContain("new ResizeObserver");
    // The scroll/measure effect must not tear down the scroll listener on balance/status updates.
    expect(walletOverview).toContain("}, [scrollRef, rootRef]);");
    expect(walletOverview).not.toContain(
      "}, [scrollRef, rootRef, remote.status, showNotice, totalPortfolio]);",
    );
  });

  it("keeps the floating hero background non-blocking so swipes over the hero scroll smoothly while controls remain tappable", () => {
    expect(walletOverview).toContain(
      "wallet-scroll-driven pointer-events-none absolute top-0 inset-x-0 bottom-[40px] md:bottom-0 z-10 bg-theme-hero",
    );
    expect(walletOverview).not.toContain(
      "wallet-scroll-driven pointer-events-auto absolute top-0 inset-x-0 bottom-[40px] md:bottom-0 z-10 bg-theme-hero",
    );
    // All interactive hero controls must keep pointer-events-auto.
    expect(walletOverview).toContain('aria-label="Open profile"');
    expect(walletOverview).toContain('aria-label="Open notifications"');
    expect(walletOverview).toContain("data-action-circle=");
    expect(walletOverview).toContain("pointer-events-auto grid size-12 md:size-14");
  });

  it("locks AppShell to Telegram stable viewport height when inside TMA with 100dvh fallback", () => {
    expect(appShell).toContain("h-[var(--tg-viewport-stable-height,100dvh)]");
  });

  it("binds hero scroll handling in useLayoutEffect and stamps scroll/hero hooks", () => {
    expect(walletOverview).toContain("useLayoutEffect(() => {");
    expect(walletOverview).toContain('data-wallet-hero-wrap="true"');
    expect(walletOverview).toContain("wrap.closest<HTMLDivElement>('[data-wallet-root=\"true\"]')");
    expect(walletOverview).toContain("root?.querySelector<HTMLDivElement>('[data-wallet-scroll=\"true\"]')");
    expect(walletShell).toContain('data-wallet-root="true"');
    expect(walletShell).toContain('data-wallet-scroll="true"');
    expect(walletOverview).not.toContain("--notice-space");
  });

  it("triggers bottom nav compact mode on the very first scroll via GPU CSS transform", () => {
    const appNav = readFileSync(join(__dirname, "..", "components", "app-nav.tsx"), "utf8");
    const globalsCss = readFileSync(join(__dirname, "..", "app", "globals.css"), "utf8");
    expect(appNav).toContain("useLayoutEffect(() => {");
    expect(appNav).not.toContain("if (prev === undefined) return;");
    expect(appNav).toContain("lastTops.get(el) ?? 0");
    expect(appNav).toContain('document.querySelector<HTMLElement>(\'[data-wallet-scroll="true"]\')');
    expect(appNav).toContain('data-mobile-nav-pill="true"');
    expect(appNav).toContain("moreEverOpened");
    expect(globalsCss).toContain('#mobile-bottom-nav[data-nav-compact="true"] [data-mobile-nav-pill="true"]');
  });

  it("gates SwipeableRow non-passive touchmove listener on active drag", () => {
    const swipeRow = readFileSync(join(__dirname, "..", "components", "swipeable-row.tsx"), "utf8");
    expect(swipeRow).toContain("if (!el || !enabled || !dragging) return;");
    expect(swipeRow).toContain("}, [enabled, dragging]);");
  });

  it("code-splits heavy off-screen drawers on /wallet with next/dynamic", () => {
    const files = [
      "app/(app)/wallet/wallet-overview.tsx",
      "app/(app)/wallet/wallet-shell.tsx",
      "components/wallet-tabs-section.tsx",
      "components/mobile-more-drawer.tsx",
      "components/aside-quick-start.tsx",
      "components/quick-settings-drawer.tsx",
      "components/app-nav.tsx",
    ];
    for (const rel of files) {
      const content = readFileSync(join(__dirname, "..", rel), "utf8");
      expect(content, rel).toContain('import dynamic from "next/dynamic";');
    }
  });
});
