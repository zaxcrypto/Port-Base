"use client";

/** Tracks which account owns the current browser tab's persisted client state. */
export const ACTIVE_USER_STORAGE_KEY = "fazer:active_user_id";

type UserChangeListener = (userId: string | null) => void;
type CallsEnabledListener = (enabled: boolean) => void;

const userChangeListeners = new Set<UserChangeListener>();
const callsEnabledListeners = new Set<CallsEnabledListener>();
let activeUserId: string | null = null;
let callsEnabledForActiveUser = false;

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

/** Whether voice calls are enabled for the currently signed-in user (hydrated from `/api/me`). */
export function getCallsEnabled(): boolean {
  return callsEnabledForActiveUser;
}

/** Subscribes to changes in voice-call availability for the active user. */
export function onCallsEnabledChange(listener: CallsEnabledListener): () => void {
  callsEnabledListeners.add(listener);
  return () => {
    callsEnabledListeners.delete(listener);
  };
}

/** Updates whether voice calls are enabled for the active user and notifies subscribers. */
export function setCallsEnabledInternal(enabled: boolean): void {
  if (callsEnabledForActiveUser === enabled) return;
  callsEnabledForActiveUser = enabled;
  for (const listener of callsEnabledListeners) {
    try {
      listener(enabled);
    } catch {
      // never let one listener block others
    }
  }
}

/** Updates the active user and notifies subscribers when the account changes. */
export function setActiveUserIdInternal(nextUserId: string | null): void {
  if (activeUserId === nextUserId) return;
  activeUserId = nextUserId;
  if (nextUserId === null) setCallsEnabledInternal(false);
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
  callsEnabledForActiveUser = false;
}
