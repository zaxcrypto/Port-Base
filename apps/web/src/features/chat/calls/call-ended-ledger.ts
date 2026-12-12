/**
 * The persistent ended-call blocklist. Every terminal call transition (ended, declined,
 * cancelled, missed, failed) records its callId here so a stale rehydration snapshot or a
 * mirrored orb state can never resurrect a dead call after a reload - even minutes later.
 *
 * The same schema lives in three places with identical semantics:
 * - the Fazer tab's localStorage (durable across sessions and tabs),
 * - the tab's sessionStorage (survives the microphone-permission reload in this tab),
 * - the extension's chrome.storage.local under the same key string (written through the
 *   fazer-sync bridge), so the background worker enforces the exact same blocklist.
 *
 * Ids are opaque random call row identifiers, never reused, so a terminal entry can never
 * collide with a future call. The list is bounded to the most recent MAX_ENDED_CALL_IDS entries.
 *
 * The extension mirror of this logic lives in apps/extension/src/call-sync.ts; both sides use
 * the same key string, cap and merge semantics, and their tests share vectors - change both together.
 */

export const ENDED_CALL_IDS_STORAGE_KEY = "fazer.call.endedIds.v1";
/** Window event the fazer-sync content script forwards into extension storage. */
export const ENDED_CALL_EVENT = "fazer:call-ended";
export const MAX_ENDED_CALL_IDS = 200;

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem?: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

/** Validates a stored ledger row: a plain array of non-empty call id strings. */
export function asEndedCallIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > 120) continue;
    if (ids.includes(entry)) continue;
    ids.push(entry);
  }
  return ids.slice(-MAX_ENDED_CALL_IDS);
}

/**
 * Merges additions into the ledger: deduped, insertion-ordered with the newest last, capped
 * at MAX_ENDED_CALL_IDS. Shared merge semantics with the extension side - keep in sync.
 */
export function mergeEndedCallIds(existing: readonly string[], additions: readonly string[]): string[] {
  const merged: string[] = [];
  const present = new Set<string>();
  for (const id of existing) {
    if (!id || present.has(id)) continue;
    present.add(id);
    merged.push(id);
  }
  for (const id of additions) {
    if (typeof id !== "string" || id.length === 0 || id.length > 120) continue;
    if (present.has(id)) {
      // Re-marking moves the id to the newest slot without duplicating it.
      merged.splice(merged.indexOf(id), 1);
    } else {
      present.add(id);
    }
    merged.push(id);
  }
  return merged.slice(-MAX_ENDED_CALL_IDS);
}

function safeGet(storage: StorageLike | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSet(storage: StorageLike | null, key: string, value: string): void {
  try {
    storage?.setItem?.(key, value);
  } catch {
    // Hardened browser modes can refuse storage writes; the ledger is best-effort there.
  }
}

function defaultLocalStorage(): StorageLike | null {
  return typeof window !== "undefined" ? window.localStorage : null;
}

function defaultSessionStorage(): StorageLike | null {
  return typeof window !== "undefined" ? window.sessionStorage : null;
}

/** Reads the union ledger across every storage the ids live in. */
export function readEndedCallIds(storages?: (StorageLike | null)[]): string[] {
  const sources = storages ?? [defaultLocalStorage(), defaultSessionStorage()];
  let merged: string[] = [];
  for (const storage of sources) {
    const raw = safeGet(storage, ENDED_CALL_IDS_STORAGE_KEY);
    if (!raw) continue;
    try {
      merged = mergeEndedCallIds(merged, asEndedCallIds(JSON.parse(raw)));
    } catch {
      // Corrupt rows contribute nothing.
    }
  }
  return merged;
}

/** True when the callId is already terminal according to the persisted blocklist. */
export function isEndedCallId(callId: string, storages?: (StorageLike | null)[]): boolean {
  if (!callId) return false;
  return readEndedCallIds(storages).includes(callId);
}

/**
 * Marks a call as terminal in both web storages, then raises the window event the extension's
 * fazer-sync bridge forwards into chrome.storage.local so the worker enforces the same blocklist.
 * Returns the merged ledger (useful for tests).
 */
export function noteEndedCallId(callId: string, storages?: (StorageLike | null)[]): string[] {
  if (typeof callId !== "string" || callId.length === 0) return readEndedCallIds(storages);
  const sources = storages ?? [defaultLocalStorage(), defaultSessionStorage()];
  for (const storage of sources) {
    const raw = safeGet(storage, ENDED_CALL_IDS_STORAGE_KEY);
    let existing: string[] = [];
    if (raw) {
      try {
        existing = asEndedCallIds(JSON.parse(raw));
      } catch {
        existing = [];
      }
    }
    const next = mergeEndedCallIds(existing, [callId]);
    safeSet(storage, ENDED_CALL_IDS_STORAGE_KEY, JSON.stringify(next));
  }
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent(ENDED_CALL_EVENT, { detail: { callId } }));
    } catch {
      // Propagation is best-effort; the worker also learns terminal transitions from its own poll.
    }
  }
  return readEndedCallIds(storages);
}
