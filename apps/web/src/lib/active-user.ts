"use client";

/** Tracks which account owns the current browser tab's persisted client state. */
export const ACTIVE_USER_STORAGE_KEY = "fazer:active_user_id";

type UserChangeListener = (userId: string | null) => void;

const userChangeListeners = new Set<UserChangeListener>();
let activeUserId: string | null = null;

/** Returns the currently active authenticated userId (if known in this tab). */
export function getActiveUserId(): string | null {
  return activeUserId;
}

/** Subscribes to active authenticated userId transitions (`null` when signed out). */
export function onActiveUserChange(listener: UserChangeListener): () => void {
  userChangeListeners.add(listener);
  return () => {
    userChangeListeners.delete(listener);
  };
}

/** Updates the active user and notifies subscribers when the account changes. */
export function setActiveUserIdInternal(nextUserId: string | null): void {
  if (activeUserId === nextUserId) return;
  activeUserId = nextUserId;
  for (const listener of userChangeListeners) {
    try {
      listener(nextUserId);
    } catch {
      // never let one listener block others
    }
  }
}

/** Test helper to reset in-memory activeUserId between unit tests. */
export function resetActiveUserGuardForTest(): void {
  activeUserId = null;
}
