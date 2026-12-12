"use client";

import { useSyncExternalStore } from "react";
import {
  ACTIVE_USER_STORAGE_KEY,
  readUserScopedJson,
  scopedUserKey,
  writeUserScopedJson,
} from "./client-state-reset";
import type { SessionUser } from "./session-state";

/**
 * Non-sensitive session hydration cache: the last confirmed `/api/me` user summary
 * (`id`, `name`, `email`, `avatarUrl`), stored under the user-scoped key
 * `fazer:u:<userId>:session-user`. It lets app chrome (the desktop sidebar profile pill)
 * render instantly on refresh while the real session check runs. It is display-only:
 * nothing behind `RequireSession` trusts it, and `clearAllUserClientState` wipes it on
 * sign-out or account switch like every other user-scoped key.
 */
const SESSION_USER_SUFFIX = "session-user";

/** Validates a cached user summary: malformed payloads or another user's entry never render. */
export function parseSessionUserCache(raw: unknown, expectedUserId: string): SessionUser | null {
  if (typeof raw !== "object" || raw === null) return null;
  const u = raw as Record<string, unknown>;
  if (u.id !== expectedUserId) return null;
  if (typeof u.name !== "string" || typeof u.email !== "string") return null;
  if (u.avatarUrl !== null && typeof u.avatarUrl !== "string") return null;
  return { id: u.id as string, name: u.name, email: u.email, avatarUrl: u.avatarUrl };
}

function activeUserIdFromStorage(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_USER_STORAGE_KEY);
  } catch {
    return null;
  }
}

function rawScopedValue(userId: string): string | null {
  try {
    return window.localStorage.getItem(scopedUserKey(userId, SESSION_USER_SUFFIX));
  } catch {
    return null;
  }
}

// Memoized on (activeUserId, raw entry) so the snapshot keeps object identity between reads -
// `useSyncExternalStore` requires a stable result to avoid re-render loops.
let snapshotUserId: string | null | undefined;
let snapshotRaw: string | null | undefined;
let snapshotUser: SessionUser | null = null;

/** The last authenticated user summary, or null when none is cached / storage is unavailable. */
export function readSessionUserCache(): SessionUser | null {
  if (typeof window === "undefined") return null;
  const userId = activeUserIdFromStorage();
  const raw = userId ? rawScopedValue(userId) : null;
  if (userId === snapshotUserId && raw === snapshotRaw) return snapshotUser;
  snapshotUserId = userId;
  snapshotRaw = raw;
  snapshotUser = userId
    ? parseSessionUserCache(readUserScopedJson<unknown>(userId, SESSION_USER_SUFFIX), userId)
    : null;
  return snapshotUser;
}

const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) listener();
}

/** Persists the confirmed user summary; called by the session provider once `/api/me` verifies it. */
export function writeSessionUserCache(user: SessionUser): void {
  writeUserScopedJson(user.id, SESSION_USER_SUFFIX, {
    id: user.id,
    name: user.name,
    email: user.email,
    avatarUrl: user.avatarUrl,
  });
  notifyListeners();
}

function subscribeSessionUserCache(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === ACTIVE_USER_STORAGE_KEY ||
      event.key?.endsWith(SESSION_USER_SUFFIX)
    ) {
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * The cached user for instant chrome hydration. SSR and the hydration pass render null (the
 * skeleton), then the first post-hydration snapshot read swaps the real user in before paint -
 * so the profile bar appears on the first visible frame without a hydration mismatch.
 */
export function useCachedSessionUser(): SessionUser | null {
  return useSyncExternalStore(subscribeSessionUserCache, readSessionUserCache, () => null);
}
