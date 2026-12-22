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
    expect(calls).not.toContain('window.addEventListener("fazer:notification-event", onPushWake)');
    expect(calls).toContain('event.category === "call"');
    expect(calls).toContain('event.notificationId === callRef.current?.id');
    expect(calls).toContain('if (force) pushQueued = true');
    expect(calls).toContain('const wantsPoll = inHandshake || (phase === "active" && reconnecting)');
    expect(calls).not.toContain('const wantsPoll = phase === "outgoing"');
  });

  it("idle-wakes on a 60s cooldown and never from hidden tabs", () => {
    const calls = readWeb("src/features/chat/calls/call-context.tsx");
    expect(calls).toContain("const IDLE_WAKE_COOLDOWN_MS = 60_000;");
    expect(calls).toContain('document.visibilityState !== "visible") return;');
    expect(calls).toContain("void syncActiveCall(true);");
  });

  it("chat focus wakes skip the inbox refetch while the SSE is connected or within 60s", () => {
    const chat = readWeb("src/features/chat/chat-context.tsx");
    expect(chat).toContain("const CHAT_FOCUS_REFRESH_COOLDOWN_MS = 60_000;");
    expect(chat).toContain("chatStreamConnectedRef.current = true;");
    expect(chat).toContain("chatStreamConnectedRef.current = false;");
    expect(chat).toContain("if (chatStreamConnectedRef.current) return;");
    expect(chat).toContain("lastConversationsRefreshAtRef.current < CHAT_FOCUS_REFRESH_COOLDOWN_MS");
    expect(chat).toContain('e2eeStatusRef.current !== "ready"');
    expect(chat).toContain('window.addEventListener("fazer:session-signed-in", onSignedIn)');
  });

  it("settings reads reuse a 60s client TTL and drop visibility reloads inside 60s", () => {
    const hook = readWeb("src/lib/use-spend-settings.ts");
    expect(hook).toContain("export const SPEND_SETTINGS_VISIBILITY_COOLDOWN_MS = 60_000;");
    expect(hook).toContain('useApi("/api/settings", settingsResponse, { enabled, modeIsolated: true, ttlMs: 60_000 })');
    expect(hook).toContain("SPEND_SETTINGS_VISIBILITY_COOLDOWN_MS) return;");
    expect(hook).toContain('window.addEventListener("fazer:settings-updated", handleSettingsUpdated)');
    // UTC midnight rollover stays immediate so daily-spent resets render on the day boundary.
    expect(hook).toContain("const rollover = setTimeout(reload");
  });

  it("hot auth-adjacent reads parallelize their rate-limit and lock-gate DB calls", () => {
    const latest = readWeb("src/app/api/notifications/latest/route.ts");
    expect(latest.indexOf("Promise.all([")).toBeLessThan(latest.indexOf("rawDeclineCall"));
    expect(latest).toContain("limitRequest(`notifications-latest:${user.id}`, 120),");
    expect(latest).toContain("requireAppLockReadAccess(db(), request, user.id),");
    expect(latest.indexOf("if (limited) return limited;")).toBeLessThan(latest.indexOf("if (lockBlock) return lockBlock;"));

    const settingsRoute = readWeb("src/app/api/settings/route.ts");
    expect(settingsRoute).toContain("const [lockBlock, limited] = await Promise.all([");
    expect(settingsRoute.indexOf("if (lockBlock) return lockBlock;")).toBeLessThan(settingsRoute.indexOf("if (limited) return limited;"));
  });

  it("/api/me builds its MFA block from one userMfaSettings read and skips the runtime default when a mode is stored", () => {
    const me = readWeb("src/app/api/me/route.ts");
    expect(me).toContain(".from(userMfaSettings)");
    expect(me).toContain("meMfaSummaryFromRow(mfaRows[0]");
    expect(me).not.toContain("getMfaStatus");
    expect(me).toContain("modeRows !== null && !modeRows[0]?.selectedNetworkMode");
    expect(me).toContain("resolveRuntimeDefaultNetworkMode(db())");
    expect(me).toContain('"private, no-store"');
  });
});
