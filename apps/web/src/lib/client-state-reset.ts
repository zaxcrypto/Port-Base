"use client";

import {
  ACTIVE_USER_STORAGE_KEY,
  getActiveUserId as getActiveUserIdInternal,
  setActiveUserIdInternal,
} from "@/lib/active-user";
import { clearChatCaches } from "@/features/chat/inbox-cache";
import { clearSharedAppLockState } from "@/lib/app-lock-state";
import { clearAllLocalChatKeys } from "@/lib/chat-keystore";
import { resetSharedFetchCache } from "@/lib/api/shared-fetch";
import { resetApiCache } from "@/lib/api/use-api";
import { clearAllResumableDrawers } from "@/lib/resumable-drawer";
import { EXPLICIT_LOGOUT_KEY, TMA_SIGNED_OUT_KEY } from "@/lib/telegram-web-app";
import { resetLiveWalletState } from "@/lib/use-live-wallet";
import { clearWalletDisplaySnapshots } from "@/lib/wallet-display-snapshot";
import { scopedUserKey as scopedUserKeyInternal } from "@/lib/user-scoped-key";
import { resetTwoFactorStatusCache } from "@/lib/use-two-factor-status";

/** Legacy global unscoped keys that must be purged immediately so old browsers self-clean. */
export const LEGACY_UNSCOPED_KEYS = [
  "fazer_cctp_v2_bridge_tx_state",
  "fazer_demo_vault_positions",
  "fazer_demo_vault_balance",
  "fazer_demo_vault_rewards",
  "fazer_demo_vault_transactions",
  "fazer_demo_wallet_created",
  "fazer:wallet-display:mainnet",
  "fazer:wallet-display:testnet",
] as const;

/**
 * ONLY non-sensitive device preferences & explicit sign-out flags survive logout.
 * Everything else in localStorage is wiped on logout or account switch.
 */
const PRESERVED_LOCAL_STORAGE_KEYS = new Set<string>([
  "theme",
  "fazer-palette-mainnet-v1",
  "fazer-palette-testnet-v1",
  "fazer-palette-v3",
  "fazer-toast-position",
  TMA_SIGNED_OUT_KEY,
  EXPLICIT_LOGOUT_KEY,
]);

type ResetListener = () => void;
const resetListeners = new Set<ResetListener>();
function getLocalStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function getSessionStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Builds a strictly user-scoped localStorage key: `fazer:u:<userId>:<suffix>`. */
export function scopedUserKey(userId: string, suffix: string): string {
  return scopedUserKeyInternal(userId, suffix);
}

/**
 * Reads a user-scoped JSON envelope `{ userId, data }` from localStorage.
 * If the stored `userId` is missing or does not match `expectedUserId`, the entry is
 * immediately deleted and `null` is returned.
 */
export function readUserScopedJson<T>(expectedUserId: string | null, suffix: string): T | null {
  if (!expectedUserId) return null;
  const store = getLocalStorage();
  if (!store) return null;
  const key = scopedUserKey(expectedUserId, suffix);
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: unknown; data?: unknown } | null;
    if (!parsed || typeof parsed !== "object" || parsed.userId !== expectedUserId || !("data" in parsed)) {
      store.removeItem(key);
      return null;
    }
    return parsed.data as T;
  } catch {
    try {
      store.removeItem(key);
    } catch {
      // ignore
    }
    return null;
  }
}

/** Writes a user-scoped JSON envelope `{ userId, data }` to localStorage. */
export function writeUserScopedJson<T>(userId: string | null, suffix: string, data: T): void {
  if (!userId) return;
  const store = getLocalStorage();
  if (!store) return;
  try {
    store.setItem(scopedUserKey(userId, suffix), JSON.stringify({ userId, data }));
  } catch {
    // ignore quota / sandbox errors
  }
}

/** Removes a user-scoped key from localStorage. */
export function removeUserScopedKey(userId: string | null, suffix: string): void {
  if (!userId) return;
  const store = getLocalStorage();
  if (!store) return;
  try {
    store.removeItem(scopedUserKey(userId, suffix));
  } catch {
    // ignore
  }
}

/** Unconditionally deletes legacy unscoped keys so existing browsers self-clean on load. */
export function purgeLegacyUnscopedKeys(): void {
  const store = getLocalStorage();
  if (!store) return;
  try {
    for (const key of LEGACY_UNSCOPED_KEYS) {
      store.removeItem(key);
    }
  } catch {
    // ignore
  }
}

export { ACTIVE_USER_STORAGE_KEY, getActiveUserId, onActiveUserChange } from "@/lib/active-user";
export { resetActiveUserGuardForTest } from "@/lib/active-user";

/** Subscribes a React Provider / store to reset its in-memory state on logout or user switch. */
export function onClientStateReset(listener: ResetListener): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

/**
 * Layer 1 Defense: Wipes ALL user-specific client storage (localStorage + sessionStorage,
 * preserving ONLY non-sensitive device theme & explicit TMA sign-out flag), resets ALL
 * module-level caches/SSE streams, and notifies every mounted React Provider to reset
 * its in-memory state immediately.
 */
export function clearAllUserClientState(options?: { preserveActiveUserId?: string }): void {
  const nextActiveUser = options?.preserveActiveUserId ?? null;

  // 1. Wipe all user-specific localStorage keys (preserve ONLY theme & TMA sign-out flag)
  const ls = getLocalStorage();
  if (ls) {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < ls.length; i += 1) {
        const key = ls.key(i);
        if (key && !PRESERVED_LOCAL_STORAGE_KEYS.has(key)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        ls.removeItem(key);
      }
      if (nextActiveUser) {
        ls.setItem(ACTIVE_USER_STORAGE_KEY, nextActiveUser);
      }
    } catch {
      // ignore storage errors in private/restricted WebViews
    }
  }

  // 2. Wipe all sessionStorage keys (claim OAuth handles, payment IDs, wizard drafts)
  clearAllResumableDrawers();
  const ss = getSessionStorage();
  if (ss) {
    try {
      ss.clear();
    } catch {
      // ignore
    }
  }

  // 3. Clear all module-level caches, active SSE streams & App Lock state
  clearSharedAppLockState();
  clearChatCaches();
  void clearAllLocalChatKeys();
  resetApiCache();
  resetSharedFetchCache();
  resetLiveWalletState();
  clearWalletDisplaySnapshots();
  resetTwoFactorStatusCache();

  // 4. Notify all mounted React Context Providers (Bridge, Gateway, Vault, Chat) to reset
  for (const listener of resetListeners) {
    try {
      listener();
    } catch {
      // never let one provider failure skip the remaining wipes
    }
  }

  setActiveUserIdInternal(nextActiveUser);
}

/**
 * Session User-ID Mismatch Guard: Called by SessionProvider whenever `/api/me` resolves
 * to a signed-in user BEFORE authenticated views render.
 *
 * If the browser previously held state for a different `userId` (e.g. interrupted logout,
 * direct OAuth account switch, crashed tab, or shared WebView), wipes ALL client state
 * synchronously before activating the new user.
 */
export function guardActiveUserSession(nextUserId: string): { switched: boolean } {
  purgeLegacyUnscopedKeys();

  const ls = getLocalStorage();
  let storedUserId: string | null = null;
  try {
    storedUserId = ls?.getItem(ACTIVE_USER_STORAGE_KEY) ?? null;
  } catch {
    storedUserId = null;
  }

  const previousUserId = getActiveUserIdInternal() ?? storedUserId;
  const switched = Boolean(previousUserId && previousUserId !== nextUserId);

  if (switched) {
    clearAllUserClientState({ preserveActiveUserId: nextUserId });
  } else {
    try {
      ls?.setItem(ACTIVE_USER_STORAGE_KEY, nextUserId);
    } catch {
      // ignore
    }
    setActiveUserIdInternal(nextUserId);
  }

  return { switched };
}
