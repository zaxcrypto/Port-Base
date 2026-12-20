"use client";

import { APP_LOCK_EVENT, parseSharedAppLockState } from "./app-lock-state";
import type { NetworkMode } from "./network-mode";
import type { MultiChainBalances } from "./use-live-wallet";
import { scopedUserKey } from "./user-scoped-key";
import { sanitizeMultichainForMode } from "./wallet-display-state";

/**
 * Persists the last-known good wallet display state (Arc balance + multichain map) per user
 * and network mode in localStorage, so a transient `/api/wallet` failure or slow cold start
 * never renders a panicking `$0.00` - the user sees their real last balance with a calm
 * syncing pill instead. Entries are strictly user-scoped: one account's balance can never
 * hydrate another account's sidebar or hero.
 */

export interface WalletDisplaySnapshot {
  userId: string;
  balance: string;
  multichain: MultiChainBalances;
  walletAddress: string;
  savedAt: number;
}

function storageKey(userId: string, mode: NetworkMode): string {
  return scopedUserKey(userId, `wallet-display:${mode}`);
}

function legacyStorageKey(mode: NetworkMode): string {
  return `fazer:wallet-display:${mode}`;
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function writeWalletDisplaySnapshot(
  userId: string | null,
  mode: NetworkMode,
  snapshot: Omit<WalletDisplaySnapshot, "savedAt" | "userId">,
): void {
  const ls = storage();
  if (!ls || !userId || !snapshot.walletAddress) return;
  try {
    const cleanMultichain = sanitizeMultichainForMode(mode, snapshot.multichain);
    const full: WalletDisplaySnapshot = {
      ...snapshot,
      multichain: cleanMultichain,
      userId,
      savedAt: Date.now(),
    };
    ls.setItem(storageKey(userId, mode), JSON.stringify(full));
  } catch {
    // Quota or privacy-mode failures are best-effort only; the live path still works.
  }
}

export function readWalletDisplaySnapshot(expectedUserId: string | null, mode: NetworkMode): WalletDisplaySnapshot | null {
  if (!expectedUserId) return null;
  const ls = storage();
  if (!ls) return null;
  const key = storageKey(expectedUserId, mode);
  try {
    const raw = ls.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WalletDisplaySnapshot>;
    if (
      parsed.userId !== expectedUserId ||
      typeof parsed.balance !== "string" ||
      typeof parsed.walletAddress !== "string" ||
      typeof parsed.savedAt !== "number" ||
      typeof parsed.multichain !== "object" ||
      parsed.multichain === null
    ) {
      ls.removeItem(key);
      return null;
    }
    const rawMultichain = parsed.multichain as MultiChainBalances;
    const cleanMultichain = sanitizeMultichainForMode(mode, rawMultichain);
    const cleaned: WalletDisplaySnapshot = {
      userId: expectedUserId,
      balance: parsed.balance,
      multichain: cleanMultichain,
      walletAddress: parsed.walletAddress,
      savedAt: parsed.savedAt,
    };
    if (Object.keys(cleanMultichain).length !== Object.keys(rawMultichain).length) {
      try {
        ls.setItem(key, JSON.stringify(cleaned));
      } catch {
        // Best-effort self-heal rewrite; the in-memory return value is already sanitized.
      }
    }
    return cleaned;
  } catch {
    try {
      ls.removeItem(key);
    } catch {
      // ignore
    }
    return null;
  }
}

export function clearWalletDisplaySnapshots(): void {
  const ls = storage();
  if (!ls) return;
  try {
    for (const mode of ["testnet", "mainnet"] as const) {
      ls.removeItem(legacyStorageKey(mode));
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < ls.length; i += 1) {
      const key = ls.key(i);
      if (key?.startsWith("fazer:u:") && key.includes(":wallet-display:")) keysToRemove.push(key);
    }
    for (const key of keysToRemove) ls.removeItem(key);
  } catch {
    // ignore
  }
}

let lockListenerAttached = false;

/**
 * Wipes persisted balances the moment App Lock engages anywhere in the tab: a locked session
 * must not leave financial state sitting in storage. Attached lazily on first use so importing
 * the module stays side-effect-free for tests.
 */
export function attachWalletSnapshotLockGuard(): void {
  if (lockListenerAttached || typeof window === "undefined") return;
  lockListenerAttached = true;
  window.addEventListener(APP_LOCK_EVENT, (event) => {
    try {
      const state = parseSharedAppLockState((event as CustomEvent<string>).detail ?? null);
      if (state?.locked) clearWalletDisplaySnapshots();
    } catch {
      // Malformed events are best-effort only.
    }
  });
}
