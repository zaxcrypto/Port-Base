import { APP_LOCK_SYNC_KEY, asAppLockSyncHint, type AppLockSyncHint } from "./messages.ts";

/**
 * The worker's mirror of the page-shared App Lock hint (`fazer:app_lock_state`, relayed both ways
 * by fazer-sync.ts). The server is the lock authority: when its sync or status answers report the
 * account unlocked - which is always the case while the feature is switched off, because an
 * unarmed account can never be locked - this mirror must converge to unlocked too. Without that,
 * one stale `{ locked: true }` hint outlives the feature itself and fazer-sync re-injects it into
 * every fresh fazer.pro partition on load, re-locking users who turned App Lock off - the same
 * stigma loop the website fixed in its own storage.
 */

/** The smallest storage surface the mirror needs, so tests can drive it with a plain map. */
export interface AppLockMirrorStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/**
 * The hint shape written for server truth. `lastActiveAt` rides along at the write time because
 * the page-side parser requires it and an unlocked hint should read as fresh activity, exactly
 * like the website's own heal write; for a locked hint only `updatedAt` carries meaning (the
 * web gate bounds locked writes by `updatedAt` freshness, never by `lastActiveAt`).
 */
export function appLockSyncHintForServerTruth(locked: boolean, at: number): AppLockSyncHint {
  return { locked, lastActiveAt: at, updatedAt: at };
}

/**
 * Whether the stored hint should be rewritten for server truth. Writes happen only on a real
 * divergence (or a malformed/missing hint), never while the mirror already agrees - otherwise
 * every sync response would churn storage listeners across every Fazer tab. A hint newer than
 * the server answer itself wins: it carries information the server did not have when the answer
 * was produced (a lock that happened while the request was in flight), so it is never clobbered.
 */
export function shouldMirrorAppLockSyncHint(existing: AppLockSyncHint | null, locked: boolean, at: number): boolean {
  if (existing && existing.locked === locked) return false;
  if (existing && existing.updatedAt > at) return false;
  return true;
}

/**
 * Read-compare-write convergence of the mirror key toward server truth. Best-effort by design:
 * storage failures leave the next sync to retry.
 */
export async function mirrorAppLockSyncHintToServerTruth(
  storage: AppLockMirrorStorage,
  locked: boolean,
  at: number,
): Promise<boolean> {
  try {
    const stored = await storage.get(APP_LOCK_SYNC_KEY);
    const existing = asAppLockSyncHint(stored[APP_LOCK_SYNC_KEY]);
    if (!shouldMirrorAppLockSyncHint(existing, locked, at)) return false;
    await storage.set({ [APP_LOCK_SYNC_KEY]: appLockSyncHintForServerTruth(locked, at) });
    return true;
  } catch {
    return false;
  }
}
