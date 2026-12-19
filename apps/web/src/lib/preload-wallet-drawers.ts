"use client";

let preloaded = false;

interface NetworkInfoLike {
  saveData?: boolean;
}

/**
 * Warms the hottest lazy-loaded drawer JS chunks once during idle time after /wallet settles.
 * Zero API requests and zero React mounts - only module downloads so first tap opens instantly.
 */
export function scheduleWalletDrawerPreload(): () => void {
  if (preloaded || typeof window === "undefined") return () => {};

  const nav = window.navigator as Navigator & { connection?: NetworkInfoLike };
  if (nav.connection?.saveData) return () => {};

  const run = () => {
    if (preloaded) return;
    preloaded = true;
    void import("@/components/mobile-more-drawer");
    void import("@/components/asset-detail-sheet");
    void import("@/components/send-drawer");
    void import("@/components/swap-drawer");
    void import("@/components/receive-drawer");
    void import("@/components/claim-drawer");
    void import("@/components/vaults-drawer");
    void import("@/components/user-profile-drawer");
    void import("@/components/notifications-drawer");
    void import("@/features/vaults/components/vault-borrow-drawer");
  };

  if (typeof window.requestIdleCallback === "function") {
    const idleId = window.requestIdleCallback(run, { timeout: 2200 });
    return () => window.cancelIdleCallback?.(idleId);
  }

  const timer = window.setTimeout(run, 1500);
  return () => window.clearTimeout(timer);
}
