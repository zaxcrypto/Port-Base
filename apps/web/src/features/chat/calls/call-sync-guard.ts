"use client";

/**
 * Monotonic call-state guard, cross-tab call sync bus, and adaptive backoff for active-call polling.
 *
 * Prevents two common real-time desyncs:
 * 1. Ghost ringing across tabs: accepting, declining, or ending a call in Tab A immediately
 *    broadcasts over BroadcastChannel (with localStorage fallback) so Tab B silences its ringtone
 *    or tears down without waiting for the next server poll.
 * 2. Out-of-order poll regressions: enforces monotonic forward phase ordering for the same call
 *    (idle -> incoming/outgoing -> connecting -> active -> ended) so a stale poll response can
 *    never regress an active/connecting call back to ringing or resurrect an ended call.
 */

export const CALL_SYNC_CHANNEL = "fazer:call-sync";
export const CALL_SYNC_STORAGE_KEY = "fazer:call_sync_ping";

export type CallSyncPhase = "idle" | "incoming" | "outgoing" | "connecting" | "active" | "ended";

export interface CallSyncEvent {
  type: "call-transition";
  callId: string;
  phase: CallSyncPhase;
  updatedAt: number;
  ownerTabId?: string;
}

const PHASE_RANK: Record<CallSyncPhase, number> = {
  idle: 0,
  incoming: 1,
  outgoing: 1,
  connecting: 2,
  active: 3,
  ended: 4,
};

const VALID_PHASES = new Set<string>(Object.keys(PHASE_RANK));

/**
 * True when transitioning from `currentPhase` to `nextPhase` is valid.
 * For the same callId, phases only move forward monotonically (`ended` is absorbing).
 * A brand-new callId may always enter from `idle` or replace an `ended` call.
 */
export function isMonotonicCallTransition(
  currentPhase: CallSyncPhase,
  nextPhase: CallSyncPhase,
  sameCall: boolean,
): boolean {
  if (!sameCall) {
    return currentPhase === "idle" || currentPhase === "ended" || nextPhase === "ended";
  }
  if (currentPhase === "ended") {
    return nextPhase === "ended";
  }
  return PHASE_RANK[nextPhase] >= PHASE_RANK[currentPhase];
}

/**
 * Adaptive exponential backoff with +/-20% jitter for active-call ledger polling on 429/5xx/network
 * errors: 3s -> 6s -> 12s -> 24s cap. Returns 0 when there are no consecutive failures.
 */
export function computeCallPollBackoffMs(
  consecutiveFailures: number,
  rand: () => number = Math.random,
): number {
  if (consecutiveFailures <= 0) return 0;
  const base = Math.min(24_000, 3_000 * Math.pow(2, consecutiveFailures - 1));
  const jitter = 0.8 + Math.min(1, Math.max(0, rand())) * 0.4;
  return Math.round(Math.min(24_000, base * jitter));
}

export function parseCallSyncEvent(raw: unknown): CallSyncEvent | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null) return null;
  const msg = value as Record<string, unknown>;
  if (
    msg.type === "call-transition" &&
    typeof msg.callId === "string" &&
    msg.callId.length > 0 &&
    msg.callId.length <= 120 &&
    typeof msg.phase === "string" &&
    VALID_PHASES.has(msg.phase) &&
    typeof msg.updatedAt === "number" &&
    Number.isFinite(msg.updatedAt)
  ) {
    return {
      type: "call-transition",
      callId: msg.callId,
      phase: msg.phase as CallSyncPhase,
      updatedAt: msg.updatedAt,
      ...(typeof msg.ownerTabId === "string" && msg.ownerTabId.length > 0
        ? { ownerTabId: msg.ownerTabId }
        : {}),
    };
  }
  return null;
}

export function postCallSyncEvent(event: Omit<CallSyncEvent, "type">): void {
  if (typeof window === "undefined") return;
  const payload: CallSyncEvent = { type: "call-transition", ...event };
  try {
    const channel = new BroadcastChannel(CALL_SYNC_CHANNEL);
    channel.postMessage(payload);
    channel.close();
  } catch {
    // BroadcastChannel unavailable in some embedded WebViews.
  }
  try {
    window.localStorage.setItem(
      CALL_SYNC_STORAGE_KEY,
      JSON.stringify({ ...payload, nonce: `${Date.now()}:${Math.random().toString(36).slice(2, 8)}` }),
    );
  } catch {
    // Storage write is best-effort.
  }
}

export function subscribeCallSyncEvent(listener: (event: CallSyncEvent) => void): () => void {
  if (typeof window === "undefined") return () => {};
  let channel: BroadcastChannel | null = null;
  const onStorage = (event: StorageEvent) => {
    if (event.key !== CALL_SYNC_STORAGE_KEY || !event.newValue) return;
    const parsed = parseCallSyncEvent(event.newValue);
    if (parsed) listener(parsed);
  };
  window.addEventListener("storage", onStorage);
  try {
    channel = new BroadcastChannel(CALL_SYNC_CHANNEL);
    channel.onmessage = (event) => {
      const parsed = parseCallSyncEvent(event.data);
      if (parsed) listener(parsed);
    };
  } catch {
    channel = null;
  }
  return () => {
    window.removeEventListener("storage", onStorage);
    channel?.close();
  };
}
