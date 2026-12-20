"use client";

import type { NetworkMode } from "@/lib/network-mode";

export type ResumableDrawerKey = "swap" | "bridge";
export type ResumableDrawerSurface = "mobile" | "desktop";

/** Keep a resume marker at most 30 minutes so stale sessions never surprise the user. */
export const RESUMABLE_DRAWER_TTL_MS = 30 * 60_000;

const STORAGE_MARKER = ":resume_drawer:";

interface StoredResumableDrawer {
  userId: string;
  mode: NetworkMode;
  drawer: ResumableDrawerKey;
  surface: ResumableDrawerSurface;
  updatedAt: number;
}

function getSessionStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function resumableDrawerStorageKey(userId: string, mode: NetworkMode): string {
  return `fazer:u:${userId}${STORAGE_MARKER}${mode}`;
}

export function isResumableDrawerKey(value: unknown): value is ResumableDrawerKey {
  return value === "swap" || value === "bridge";
}

/**
 * Persists or clears the active Swap/Bridge drawer across App Lock unmount/remount cycles.
 * Stored in `sessionStorage` and strictly scoped by user ID, network mode, and surface.
 */
export function saveResumableDrawer(
  userId: string | null,
  mode: NetworkMode,
  drawer: ResumableDrawerKey | null,
  surface: ResumableDrawerSurface,
): void {
  if (!userId) return;
  const store = getSessionStorage();
  if (!store) return;
  const key = resumableDrawerStorageKey(userId, mode);
  try {
    if (drawer === null) {
      store.removeItem(key);
      return;
    }
    const payload: StoredResumableDrawer = {
      userId,
      mode,
      drawer,
      surface,
      updatedAt: Date.now(),
    };
    store.setItem(key, JSON.stringify(payload));
  } catch {
    // ignore quota / restricted WebView storage errors
  }
}

/**
 * Reads the resumable Swap/Bridge drawer for `(userId, mode, surface)`.
 * Malformed, mismatched, or expired entries are purged immediately.
 */
export function readResumableDrawer(
  userId: string | null,
  mode: NetworkMode,
  surface: ResumableDrawerSurface,
  nowMs: number = Date.now(),
): ResumableDrawerKey | null {
  if (!userId) return null;
  const store = getSessionStorage();
  if (!store) return null;
  const key = resumableDrawerStorageKey(userId, mode);
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredResumableDrawer> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.userId !== userId ||
      parsed.mode !== mode ||
      !isResumableDrawerKey(parsed.drawer) ||
      (parsed.surface !== "mobile" && parsed.surface !== "desktop") ||
      typeof parsed.updatedAt !== "number" ||
      !Number.isFinite(parsed.updatedAt) ||
      nowMs - parsed.updatedAt > RESUMABLE_DRAWER_TTL_MS ||
      parsed.updatedAt > nowMs + 60_000
    ) {
      store.removeItem(key);
      return null;
    }
    if (parsed.surface !== surface) return null;
    return parsed.drawer;
  } catch {
    try {
      store.removeItem(key);
    } catch {
      // ignore
    }
    return null;
  }
}

/** Removes all resumable drawer markers on logout or account switch. */
export function clearAllResumableDrawers(): void {
  const store = getSessionStorage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.includes(STORAGE_MARKER)) keys.push(key);
    }
    for (const key of keys) {
      store.removeItem(key);
    }
  } catch {
    // ignore
  }
}
