/**
 * Per-instance presence write debounce for `/api/chat/stream`.
 *
 * Mechanism: SSE clients rotate connections roughly every 50s. Without debouncing, each
 * rotation caused a full offline publish plus a full online publish (DB upsert of
 * `lastSeenAt` plus a `presence:status` fan-out to every peer) - pure churn, because the
 * user never actually left.
 *
 * - Online side (`presenceConnect`): the DB upsert and peer publish happen at most once
 *   per PRESENCE_ONLINE_REANNOUNCE_MS per user. A rotation reconnect inside that window is
 *   silently absorbed. The window refreshes on every connect, so a continuously connected
 *   user never re-announces - peers already know they are online. Exception: if an offline
 *   transition was actually committed since the last online write (the user genuinely left
 *   and came back), the connect always re-announces so peers never see a stale "offline".
 * - Offline side (`presenceDisconnect`): the offline commit is never suppressed, only
 *   delayed by PRESENCE_OFFLINE_DEBOUNCE_MS. A rotation reconnect (~3s) cancels the pending
 *   commit before it fires, so no offline/online flap is ever published. A user who truly
 *   closes all chat tabs commits offline within the debounce delay - well inside a minute.
 *
 * First-connect correctness: a brand-new user has no state, so the first connect always
 * announces online promptly.
 *
 * Per-instance note: presence connection counts in `chat-events.ts` are already
 * per-instance, so this debounce matches that granularity exactly.
 */

/** Suppress online re-announces inside this window after the last online presence write. */
export const PRESENCE_ONLINE_REANNOUNCE_MS = 60_000;

/** Delay before an offline transition is committed; cancelled if the user reconnects first. */
export const PRESENCE_OFFLINE_DEBOUNCE_MS = 8_000;

interface PresenceState {
  lastOnlineWriteAt: number;
  offlineCommittedSinceOnlineWrite: boolean;
  offlineTimer: ReturnType<typeof setTimeout> | null;
}

const globalForPresence = globalThis as unknown as {
  __fazerChatPresence?: Map<string, PresenceState>;
};

function getStates(): Map<string, PresenceState> {
  if (!globalForPresence.__fazerChatPresence) {
    globalForPresence.__fazerChatPresence = new Map();
  }
  return globalForPresence.__fazerChatPresence;
}

function stateFor(userId: string): PresenceState {
  const states = getStates();
  let s = states.get(userId);
  if (!s) {
    s = { lastOnlineWriteAt: 0, offlineCommittedSinceOnlineWrite: true, offlineTimer: null };
    states.set(userId, s);
  }
  return s;
}

/**
 * Called when a user's first concurrent chat stream connects. Cancels any pending offline
 * commit and reports whether the caller should write `lastSeenAt` and publish
 * `presence:status` online to peers.
 */
export function presenceConnect(userId: string, now = Date.now()): { announce: boolean } {
  const s = stateFor(userId);
  if (s.offlineTimer) {
    clearTimeout(s.offlineTimer);
    s.offlineTimer = null;
  }
  const announce =
    s.offlineCommittedSinceOnlineWrite || now - s.lastOnlineWriteAt >= PRESENCE_ONLINE_REANNOUNCE_MS;
  if (announce) {
    s.offlineCommittedSinceOnlineWrite = false;
  }
  // Refresh the window on every connect: a user who stays connected (rotating or not) is
  // known-online to peers already, so re-announcing is pure churn.
  s.lastOnlineWriteAt = now;
  return { announce };
}

/**
 * Called when a user's last concurrent chat stream disconnects. The offline commit
 * (DB write plus peer publish) runs after PRESENCE_OFFLINE_DEBOUNCE_MS unless a reconnect
 * cancels it first. The commit runs at most once per disconnect batch; it is never
 * suppressed entirely, so genuine departures always become visible.
 */
export function presenceDisconnect(userId: string, commit: () => void): void {
  const s = stateFor(userId);
  if (s.offlineTimer) {
    clearTimeout(s.offlineTimer);
    s.offlineTimer = null;
  }
  s.offlineTimer = setTimeout(() => {
    s.offlineTimer = null;
    s.offlineCommittedSinceOnlineWrite = true;
    try {
      commit();
    } catch {
      // Non-fatal presence commit failure
    }
  }, PRESENCE_OFFLINE_DEBOUNCE_MS);
  s.offlineTimer.unref?.();
}

/** Test-only helper: clears all debounce state. */
export function resetChatPresenceForTests(): void {
  for (const s of getStates().values()) {
    if (s.offlineTimer) clearTimeout(s.offlineTimer);
  }
  getStates().clear();
}
