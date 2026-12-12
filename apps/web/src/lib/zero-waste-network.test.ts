import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_ROOT = resolve(__dirname, "..", "..");
const readWeb = (rel: string) => readFileSync(resolve(WEB_ROOT, rel), "utf8");

describe("Zero-waste network, polling, and pre-unlock invariants", () => {
  it("gates global GatewayProvider wallet reads on an active Gateway surface", () => {
    const gateway = readWeb("src/features/gateway/gateway-context.tsx");
    expect(gateway).toContain('const isGatewaySurfaceOpen = Boolean(pathname?.startsWith("/gateway") || isGatewayDrawerOpen);');
    expect(gateway).toContain("enabled: !minimal && isGatewaySurfaceOpen");
    expect(gateway).toContain("includeNotifications: false");
    expect(gateway).toContain("if (isMinimalExtensionWindow() || !isGatewaySurfaceOpen) return;");
    expect(gateway).toContain("if (appLockBlocksLiveReads()) return;");
  });

  it("gates closed drawers and NotificationsBell so unvisited surfaces never trigger wallet/multichain fan-out", () => {
    const receive = readWeb("src/components/receive-drawer.tsx");
    expect(receive).toContain("enabled: isOpen");
    expect(receive).toContain("includeMultiChain: false");
    expect(receive).toContain("subscribeStream: false");

    const portfolio = readWeb("src/components/portfolio-drawer.tsx");
    expect(portfolio).toContain("enabled: isOpen");
    expect(portfolio).toContain("subscribeStream: isOpen");

    const bell = readWeb("src/components/notifications-bell.tsx");
    expect(bell).toContain("useLiveWallet({ includeMultiChain: false })");
  });

  it("prevents pre-unlock wallet, push-subscribe, and 423 stream leaks", () => {
    const wallet = readWeb("src/lib/use-live-wallet.ts");
    expect(wallet).toContain("const isAppLockEngaged = clientAppLockState ?? appLockLocked;");
    expect(wallet).toContain("const effectiveEnabled = enabled && (!isTma || authReady) && !isAppLockEngaged;");
    expect(wallet).toContain("remote.error.status === 401 || remote.error.status === 423");
    expect(wallet).toContain("if (appLockBlocksLiveReads()) return;");

    const push = readWeb("src/components/push-notifications.tsx");
    expect(push).toContain("appLockBlocksLiveReads()");
    expect(push).toContain("SW_UPDATE_COOLDOWN_MS");
    expect(push).toContain('document.visibilityState === "hidden"');
  });

  it("disables eager viewport prefetching on Home/Shell links and pauses hidden promo timers", () => {
    const promo = readWeb("src/components/wallet-promo-banner.tsx");
    expect(promo).toContain("if (typeof document !== \"undefined\" && document.hidden) return;");
    expect(promo.match(/prefetch=\{false\}/g)?.length).toBeGreaterThanOrEqual(2);

    const account = readWeb("src/components/account.tsx");
    expect(account.match(/prefetch=\{false\}/g)?.length).toBeGreaterThanOrEqual(4);

    const appNav = readWeb("src/components/app-nav.tsx");
    expect(appNav).toContain('<Link href="/wallet" prefetch={false}');

    const overview = readWeb("src/app/(app)/wallet/wallet-overview.tsx") + readWeb("src/app/(app)/wallet/wallet-hero-card.tsx");
    expect(overview).toContain('<Link href={href ?? "#"} prefetch={false}');

    const activity = readWeb("src/components/activity.tsx");
    expect(activity).toContain('<Link href="/activity" prefetch={false}>');

    const settingsSheet = readWeb("src/features/profile/settings-sheet.tsx");
    expect(settingsSheet.match(/prefetch=\{false\}/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("deduplicates simultaneous focus and visibilitychange active-call wakes while keeping push wakes instant", () => {
    const calls = readWeb("src/features/chat/calls/call-context.tsx");
    expect(calls).toContain("IDLE_WAKE_COOLDOWN_MS");
    expect(calls).toContain("void syncActiveCall(true);");
    expect(calls).toContain('window.addEventListener("fazer:call-push", onPushWake);');
  });
});
