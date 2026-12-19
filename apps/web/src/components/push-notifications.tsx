"use client";

import { Bell, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { useSession } from "@/components/session";
import { APP_LOCK_EVENT } from "@/lib/app-lock-state";
import { isMinimalExtensionWindow } from "@/lib/focused-pay";
import { appLockBlocksLiveReads } from "@/lib/use-live-wallet";
import { scopedUserKey } from "@/lib/user-scoped-key";
import { cn } from "@/lib/utils";

const DISMISS_KEY = "fazer.push.banner.dismissedAt";
const DISABLED_KEY = "fazer.push.disabled";
const DISMISS_FOR_MS = 7 * 24 * 60 * 60 * 1000;

let syncedPushEndpoint: string | null = null;
let inFlightPushSync: Promise<string | null> | null = null;
// Push teardown fires at most once per endpoint per page session: a double disable (banner +
// settings row, or a logout racing the effect cleanup) must not repeat the DELETE.
let lastUnsubscribedPushEndpoint: string | null = null;
let inFlightPushUnsubscribe: Promise<void> | null = null;

const PUSH_SYNCED_ENDPOINT_SUFFIX = "push-endpoint";
const PUSH_SYNCED_ENDPOINT_TTL_MS = 12 * 60 * 60 * 1000;

// The in-memory flag alone meant every page load and every unlock re-POSTed
// /api/notifications/push/subscribe; persist the last synced endpoint per user (cleared on
// sign-out / account switch by clearAllUserClientState) so repeats within the TTL are skipped.
function readSyncedPushEndpoint(userId: string | null): string | null {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(scopedUserKey(userId, PUSH_SYNCED_ENDPOINT_SUFFIX));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { endpoint?: unknown; syncedAt?: unknown };
    if (typeof parsed.endpoint !== "string" || typeof parsed.syncedAt !== "number") return null;
    if (Date.now() - parsed.syncedAt > PUSH_SYNCED_ENDPOINT_TTL_MS) return null;
    return parsed.endpoint;
  } catch {
    return null;
  }
}

function writeSyncedPushEndpoint(userId: string | null, endpoint: string): void {
  if (!userId) return;
  try {
    localStorage.setItem(
      scopedUserKey(userId, PUSH_SYNCED_ENDPOINT_SUFFIX),
      JSON.stringify({ endpoint, syncedAt: Date.now() }),
    );
  } catch {
    // ignore storage restrictions
  }
}

async function subscribeAndSyncPush(userId: string | null): Promise<string | null> {
  if (inFlightPushSync) return inFlightPushSync;
  inFlightPushSync = (async () => {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await registration.update().catch(() => undefined);
    await navigator.serviceWorker.ready.catch(() => registration);
    const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    if (!key) return null;
    const subscription =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(key) as BufferSource,
      }));
    const endpoint = subscription.endpoint;
    const alreadySynced = syncedPushEndpoint ?? readSyncedPushEndpoint(userId);
    if (alreadySynced === endpoint) return endpoint;
    lastUnsubscribedPushEndpoint = null;
    const json = subscription.toJSON();
    const res = await fetch("/api/notifications/push/subscribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
    });
    if (!res.ok) throw new Error(`Push subscribe failed (${res.status})`);
    syncedPushEndpoint = endpoint;
    writeSyncedPushEndpoint(userId, endpoint);
    return endpoint;
  })().finally(() => {
    inFlightPushSync = null;
  });
  return inFlightPushSync;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padded = base64.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function isIos(): boolean {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

function isStandalone(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches === true
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export type PushSupport = "supported" | "unsupported" | "ios-standalone-required" | "denied";

/**
 * Forces already-installed service workers to check for a fresh script whenever Fazer mounts
 * or becomes visible again. Browser update checks can otherwise leave an old worker pinned for
 * hours, which is unsafe because older workers owned notification click behavior.
 */
const SW_UPDATE_COOLDOWN_MS = 5 * 60_000;

export function useServiceWorkerLifecycle(): void {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    let stopped = false;
    let lastCheckedAt = 0;
    const updateRegistration = () => {
      if (stopped || document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastCheckedAt < SW_UPDATE_COOLDOWN_MS) return;
      lastCheckedAt = now;
      void navigator.serviceWorker
        .getRegistration("/")
        .then((registration) => registration?.update())
        .catch(() => undefined);
    };
    queueMicrotask(updateRegistration);
    const onVisibility = () => {
      if (document.visibilityState === "visible") updateRegistration();
    };
    const onFocus = () => updateRegistration();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, []);
}

export interface PushNotificationsState {
  support: PushSupport;
  permission: NotificationPermission | "unsupported";
  enabled: boolean;
  busy: boolean;
  enable: () => Promise<boolean>;
  disable: () => Promise<void>;
  test: () => Promise<void>;
}

/**
 * Registers /sw.js, owns the current device's PushSubscription, and mirrors it to
 * push_subscriptions. Other devices keep their own endpoint rows.
 */
export function usePushNotifications(options?: { enabled?: boolean }): PushNotificationsState {
  const active = options?.enabled !== false;
  const { session } = useSession();
  const [support, setSupport] = useState<PushSupport>("unsupported");
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    queueMicrotask(() => {
      const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
      if (!supported) {
        setSupport(isIos() && !isStandalone() ? "ios-standalone-required" : "unsupported");
        setPermission("unsupported");
        return;
      }
      setSupport(Notification.permission === "denied" ? "denied" : "supported");
      setPermission(Notification.permission);
    });
  }, [active]);

  const sessionUserId = session.status === "signed-in" ? session.user.id : null;

  const refresh = useCallback(async () => {
    if (!active || session.status !== "signed-in" || appLockBlocksLiveReads() || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      if (session.status !== "signed-in") syncedPushEndpoint = null;
      setEnabled(false);
      return;
    }
    const permissionNow = "Notification" in window ? Notification.permission : "default";
    const optedOut = (() => {
      try {
        return localStorage.getItem(DISABLED_KEY) === "1";
      } catch {
        return false;
      }
    })();

    // Auto-register /sw.js and sync the device's PushSubscription whenever browser permission is
    // already "granted" and the user has not explicitly turned push off. Incoming calls previously
    // masked missing SW subscriptions via client-side `new Notification(...)`, leaving webhook pushes empty.
    if (permissionNow === "granted" && !optedOut && process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) {
      try {
        const endpoint = await subscribeAndSyncPush(sessionUserId);
        if (endpoint) {
          setEnabled(true);
          return;
        }
      } catch {
        // Fall through to read any existing local registration state.
      }
    }

    const registration = await navigator.serviceWorker.getRegistration("/sw.js").catch(() => null);
    void registration?.update().catch(() => undefined);
    const subscription = await registration?.pushManager.getSubscription().catch(() => null);
    setEnabled(Boolean(subscription));
  }, [active, session.status, sessionUserId]);

  useEffect(() => {
    if (!active) return;
    queueMicrotask(() => void refresh());
    const onAppLock = () => {
      if (!appLockBlocksLiveReads()) void refresh();
    };
    window.addEventListener(APP_LOCK_EVENT, onAppLock);
    const onPermission = () => {
      const permission = "Notification" in window ? Notification.permission : "unsupported";
      setPermission(permission);
      setSupport(permission === "denied" ? "denied" : "supported");
    };
    document.addEventListener("visibilitychange", onPermission);
    return () => {
      document.removeEventListener("visibilitychange", onPermission);
      window.removeEventListener(APP_LOCK_EVENT, onAppLock);
    };
  }, [active, refresh]);

  const enable = useCallback(async (): Promise<boolean> => {
    if (session.status !== "signed-in") return false;
    if (support === "ios-standalone-required") {
      toast.error("Add Fazer to Home Screen to enable push notifications on iPhone", { duration: 8000 });
      return false;
    }
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      toast.error("Push notifications are not supported in this browser");
      return false;
    }
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      setPermission(permission);
      setSupport(permission === "denied" ? "denied" : "supported");
      if (permission !== "granted") {
        toast.error("Notifications are blocked in browser settings");
        return false;
      }

      try {
        localStorage.removeItem(DISABLED_KEY);
      } catch {
        // ignore storage restrictions
      }
      syncedPushEndpoint = null;
      const endpoint = await subscribeAndSyncPush(sessionUserId);
      if (!endpoint) throw new Error("Missing NEXT_PUBLIC_VAPID_PUBLIC_KEY");
      setEnabled(true);
      toast.success("Push notifications enabled");
      return true;
    } catch (error) {
      console.warn("push subscribe failed", error instanceof Error ? error.message : error);
      toast.error("Could not enable push notifications");
      return false;
    } finally {
      setBusy(false);
    }
  }, [session.status, sessionUserId, support]);

  const disable = useCallback(async () => {
    if (!("serviceWorker" in navigator)) return;
    setBusy(true);
    try {
      try {
        localStorage.setItem(DISABLED_KEY, "1");
      } catch {
        // ignore storage restrictions
      }
      syncedPushEndpoint = null;
      const registration = await navigator.serviceWorker.getRegistration("/sw.js");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        const endpoint = subscription.endpoint;
        if (endpoint !== lastUnsubscribedPushEndpoint) {
          lastUnsubscribedPushEndpoint = endpoint;
          if (!inFlightPushUnsubscribe) {
            inFlightPushUnsubscribe = fetch("/api/notifications/push/unsubscribe", {
              method: "DELETE",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ endpoint }),
            })
              .then(() => undefined)
              .catch(() => undefined)
              .finally(() => {
                inFlightPushUnsubscribe = null;
              });
          }
          await inFlightPushUnsubscribe;
        }
        await subscription.unsubscribe().catch(() => undefined);
      }
      setEnabled(false);
      toast.success("Push notifications disabled");
    } finally {
      setBusy(false);
    }
  }, []);

  const test = useCallback(async () => {
    const res = await fetch("/api/notifications/push/test", { method: "POST" }).catch(() => null);
    if (!res?.ok) toast.error("Could not send test notification");
  }, []);

  return { support, permission, enabled, busy, enable, disable, test };
}

/** Slim top opt-in banner, shown only to signed-in users who have not decided yet. */
export function PushPermissionBanner() {
  useServiceWorkerLifecycle();
  const minimal = isMinimalExtensionWindow();
  const { session } = useSession();
  const push = usePushNotifications({ enabled: !minimal });
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    if (minimal) return;
    queueMicrotask(() => {
      const dismissedAt = Number(localStorage.getItem(DISMISS_KEY) ?? 0);
      setDismissed(Number.isFinite(dismissedAt) && Date.now() - dismissedAt < DISMISS_FOR_MS);
    });
  }, [minimal]);

  if (minimal || session.status !== "signed-in" || dismissed || push.enabled || push.permission !== "default") return null;

  const iosTip = push.support === "ios-standalone-required";
  return (
    <div className="fixed inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-[9990] flex justify-center px-3 pointer-events-none">
      <div className="pointer-events-auto flex w-full max-w-[560px] items-center gap-3 rounded-2xl border border-border/60 fazer-android-solid bg-card/95 px-3.5 py-3 shadow-xl shadow-black/10 backdrop-blur-xl">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Bell className="size-4 stroke-[2.25]" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-semibold text-foreground">Enable push notifications</p>
          <p className={cn("text-[12px] leading-snug text-muted-foreground", !iosTip && "truncate")}>
            {iosTip
              ? "Add Fazer to Home Screen to enable instant push notifications on iPhone."
              : "Never miss instant calls, payments, or updates."}
          </p>
        </div>
        {!iosTip && (
          <button
            type="button"
            disabled={push.busy}
            onClick={() => void push.enable()}
            className="h-8 shrink-0 rounded-full bg-primary px-4 text-[12.5px] font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
          >
            Enable
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            localStorage.setItem(DISMISS_KEY, String(Date.now()));
            setDismissed(true);
          }}
          className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"
          aria-label="Not now"
        >
          <X className="size-4" />
        </button>
      </div>
    </div>
  );
}
