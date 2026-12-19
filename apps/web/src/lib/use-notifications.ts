"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  notificationsDeleteResponse,
  notificationsReadResponse,
  notificationsResponse,
  type NotificationFilter,
  type NotificationItemDto,
  type NotificationsResponse,
} from "@/lib/api/contract";
import { isAuthLatched } from "@/lib/auth-latch";
import { extensionFetch } from "@/lib/extension-bridge";
import { beginNotificationsListFetch } from "@/lib/notifications-inflight";
import {
  getSharedUnreadNotifications,
  setSharedUnreadNotifications,
  subscribeToNotificationEvents,
} from "@/lib/use-live-wallet";
import {
  isLiveNotificationFresh,
  liveNotificationOccurrenceKey,
  rememberLiveNotificationKeys,
} from "@/lib/live-notification-ledger";
import type { NetworkMode } from "@/lib/network-mode";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";

const PAGE_SIZE = 10;
const CACHE_TTL_MS = 30_000;

interface CachedPage {
  data: NotificationsResponse;
  fetchedAt: number;
}

const pageCache = new Map<string, CachedPage>();

function cacheKey(mode: NetworkMode, filter: NotificationFilter, page: number) {
  return `${mode}:${filter}:${page}`;
}

function readFreshCache(key: string): NotificationsResponse | null {
  const entry = pageCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= CACHE_TTL_MS) return null;
  return entry.data;
}

function writeCache(key: string, data: NotificationsResponse) {
  pageCache.set(key, { data, fetchedAt: Date.now() });
}

export function clearNotificationsClientCache() {
  pageCache.clear();
}

export const NOTIFICATIONS_CHANGED_EVENT = "fazer:notifications-changed";

/**
 * Dispatched by client flows (swap, vaults) after an action that produces a new notification,
 * so open notification UIs invalidate their cached pages and refetch.
 */
export function dispatchNotificationsChanged(): void {
  clearNotificationsClientCache();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
}

export function formatNotificationTime(iso: string, nowMs = Date.now()): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

async function requestNotificationsPage(
  mode: NetworkMode,
  filter: NotificationFilter,
  page: number,
  signal: AbortSignal,
): Promise<NotificationsResponse | null> {
  if (isAuthLatched()) return null;
  const params = new URLSearchParams({
    page: String(page),
    limit: String(PAGE_SIZE),
    filter,
  });
  const res = await extensionFetch(`/api/notifications?${params.toString()}`, {
    headers: networkModeHeaders(undefined, mode),
    cache: "no-store",
    signal,
  });
  if (!res.ok) return null;
  const parsed = notificationsResponse.safeParse(await res.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

export function useNotifications(options?: {
  enabled?: boolean;
  filter?: NotificationFilter;
  page?: number;
}) {
  const enabled = options?.enabled ?? true;
  const filter: NotificationFilter = options?.filter ?? "all";
  const page = Math.max(1, options?.page ?? 1);
  const [networkMode] = useNetworkMode();
  const activeKey = cacheKey(networkMode, filter, page);

  const [pages, setPages] = useState<Record<string, NotificationsResponse>>({});
  const [unreadCount, setUnreadCount] = useState<number>(
    () => getSharedUnreadNotifications(networkMode) ?? 0,
  );
  const [hasAnyNotifications, setHasAnyNotifications] = useState<boolean>(false);
  const [isDeletingAll, setIsDeletingAll] = useState<boolean>(false);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const abortRef = useRef<AbortController | null>(null);
  const previousModeRef = useRef<NetworkMode>(networkMode);

  useEffect(() => {
    if (previousModeRef.current === networkMode) return;
    previousModeRef.current = networkMode;
    clearNotificationsClientCache();
    setPages({});
    setHasAnyNotifications(false);
    // The shared unread snapshot is per-mode: the bell shows this mode's own count, never the last.
    setUnreadCount(getSharedUnreadNotifications(networkMode) ?? 0);
  }, [networkMode]);

  useEffect(() => {
    if (!enabled) {
      abortRef.current?.abort();
      return;
    }

    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;

    let cancelled = false;
    void (async () => {
      const fresh = reloadNonce === 0 ? readFreshCache(activeKey) : null;
      if (fresh) {
        if (cancelled || controller.signal.aborted) return;
        rememberLiveNotificationKeys(fresh.items.map((item) => liveNotificationOccurrenceKey(item.id, item.createdAt)));
        setPages((prev) => (prev[activeKey] === fresh ? prev : { ...prev, [activeKey]: fresh }));
        setUnreadCount(fresh.unreadCount);
        setSharedUnreadNotifications(fresh.unreadCount, { networkMode });
        if (filter === "all") {
          setHasAnyNotifications(fresh.totalCount > 0);
        } else if (fresh.totalCount > 0 || fresh.unreadCount > 0) {
          setHasAnyNotifications(true);
        }
        return;
      }

      const endFetch = beginNotificationsListFetch();
      try {
        const data = await requestNotificationsPage(networkMode, filter, page, controller.signal);
        if (!data || cancelled || controller.signal.aborted) return;
        rememberLiveNotificationKeys(data.items.map((item) => liveNotificationOccurrenceKey(item.id, item.createdAt)));
        writeCache(activeKey, data);
        setPages((prev) => ({ ...prev, [activeKey]: data }));
        setUnreadCount(data.unreadCount);
        setSharedUnreadNotifications(data.unreadCount, { networkMode });
        if (filter === "all") {
          setHasAnyNotifications(data.totalCount > 0);
        } else if (data.totalCount > 0 || data.unreadCount > 0) {
          setHasAnyNotifications(true);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
      } finally {
        endFetch();
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [enabled, networkMode, filter, page, activeKey, reloadNonce]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onChanged = () => {
      clearNotificationsClientCache();
      if (enabled) setReloadNonce((n) => n + 1);
    };
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
  }, [enabled]);

  useEffect(() => {
    return subscribeToNotificationEvents((payload) => {
      // Cross-mode events are never this hook's count: only the matching mode may bump the bell.
      if (payload.networkMode && payload.networkMode !== networkMode) return;
      if (payload.cleared === true) {
        clearNotificationsClientCache();
        const emptyPage: NotificationsResponse = {
          items: [],
          notifications: [],
          unreadCount: 0,
          page: 1,
          pageSize: PAGE_SIZE,
          totalCount: 0,
          totalPages: 0,
          hasPrevious: false,
          hasNext: false,
        };
        setPages({ [`${networkMode}:all:1`]: emptyPage, [activeKey]: emptyPage });
        setHasAnyNotifications(false);
        setUnreadCount(0);
        setSharedUnreadNotifications(0, { networkMode });
        return;
      }
      setUnreadCount(payload.unreadCount);
      if (
        payload.notificationId &&
        isLiveNotificationFresh({ createdAt: payload.createdAt, category: payload.category })
      ) {
        clearNotificationsClientCache();
        if (enabled) {
          setReloadNonce((n) => n + 1);
        }
      }
    });
  }, [activeKey, enabled, networkMode]);

  const currentData = pages[activeKey] ?? null;
  const items: NotificationItemDto[] = useMemo(() => currentData?.items ?? [], [currentData]);
  const totalCount = currentData?.totalCount ?? 0;
  const totalPages = currentData?.totalPages ?? 0;
  const hasPrevious = currentData?.hasPrevious ?? page > 1;
  const hasNext = currentData?.hasNext ?? false;
  const isLoading = enabled && currentData === null;

  const markRead = useCallback(
    async (id: string) => {
      const target = items.find((n) => n.id === id);
      if (target && target.readAt !== null) return;

      const optimisticIso = new Date().toISOString();
      clearNotificationsClientCache();
      setPages((prev) => {
        const next: Record<string, NotificationsResponse> = {};
        for (const [k, v] of Object.entries(prev)) {
          const updated = v.items.map((n) =>
            n.id === id && n.readAt === null ? { ...n, readAt: optimisticIso } : n,
          );
          next[k] = {
            ...v,
            items: updated,
            notifications: updated,
            unreadCount: Math.max(0, v.unreadCount - 1),
          };
        }
        return next;
      });
      const nextCount = Math.max(0, unreadCount - 1);
      setUnreadCount(nextCount);
      setSharedUnreadNotifications(nextCount, { networkMode });

      try {
        const res = await extensionFetch("/api/notifications/read", {
          method: "POST",
          headers: networkModeHeaders({ "content-type": "application/json" }, networkMode),
          body: JSON.stringify({ id }),
        });
        if (!res.ok) return;
        const parsed = notificationsReadResponse.safeParse(await res.json().catch(() => null));
        if (parsed.success) {
          setUnreadCount(parsed.data.unreadCount);
          setSharedUnreadNotifications(parsed.data.unreadCount, { networkMode });
        }
      } catch {
        // keep optimistic state
      }
    },
    [items, networkMode, unreadCount],
  );

  const markAllRead = useCallback(async () => {
    if (unreadCount === 0 && items.every((n) => n.readAt !== null)) return;

    const optimisticIso = new Date().toISOString();
    clearNotificationsClientCache();
    setPages((prev) => {
      const next: Record<string, NotificationsResponse> = {};
      for (const [k, v] of Object.entries(prev)) {
        const updated = v.items.map((n) => (n.readAt === null ? { ...n, readAt: optimisticIso } : n));
        next[k] = { ...v, items: updated, notifications: updated, unreadCount: 0 };
      }
      return next;
    });
    setUnreadCount(0);
    setSharedUnreadNotifications(0, { networkMode });

    try {
      const res = await extensionFetch("/api/notifications/read", {
        method: "POST",
        headers: networkModeHeaders({ "content-type": "application/json" }, networkMode),
        body: JSON.stringify({ all: true }),
      });
      if (!res.ok) return;
      const parsed = notificationsReadResponse.safeParse(await res.json().catch(() => null));
      if (parsed.success) {
        setUnreadCount(parsed.data.unreadCount);
        setSharedUnreadNotifications(parsed.data.unreadCount, { networkMode });
      }
    } catch {
      // keep optimistic state
    }
  }, [items, networkMode, unreadCount]);

  const clearAll = useCallback(async (): Promise<boolean> => {
    if (isDeletingAll) return false;
    setIsDeletingAll(true);
    abortRef.current?.abort();
    try {
      const res = await extensionFetch("/api/notifications", {
        method: "DELETE",
        headers: networkModeHeaders(undefined, networkMode),
        cache: "no-store",
      });
      if (!res.ok) return false;
      const parsed = notificationsDeleteResponse.safeParse(await res.json().catch(() => null));
      if (!parsed.success) return false;

      clearNotificationsClientCache();
      const emptyPage: NotificationsResponse = {
        items: [],
        notifications: [],
        unreadCount: 0,
        page: 1,
        pageSize: PAGE_SIZE,
        totalCount: 0,
        totalPages: 0,
        hasPrevious: false,
        hasNext: false,
      };
      setPages({ [`${networkMode}:all:1`]: emptyPage, [activeKey]: emptyPage });
      setHasAnyNotifications(false);
      setUnreadCount(parsed.data.unreadCount);
      setSharedUnreadNotifications(parsed.data.unreadCount, { networkMode });
      return true;
    } catch {
      return false;
    } finally {
      setIsDeletingAll(false);
    }
  }, [activeKey, isDeletingAll, networkMode]);

  const reload = useCallback(() => {
    clearNotificationsClientCache();
    setReloadNonce((n) => n + 1);
  }, []);

  return {
    items,
    unreadCount,
    page,
    pageSize: PAGE_SIZE,
    totalCount,
    totalPages,
    hasPrevious,
    hasNext,
    hasAnyNotifications,
    isLoading,
    isDeletingAll,
    markRead,
    markAllRead,
    clearAll,
    reload,
  };
}
