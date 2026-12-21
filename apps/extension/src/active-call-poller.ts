import { asActiveCallLiveIslandState, asActiveCallRingingIslandState, type CallIslandState } from "./call-sync.ts";

/** Worker poll cadence while no ring is live. 30s still heals a missed ring through the server-side row while cutting idle Vercel invocations ~87% (15 -> 2 requests/min per idle browser). */
export const ACTIVE_CALL_IDLE_INTERVAL_MS = 30_000;
/** Faster bounded cadence while a ring or connecting call needs cross-surface healing. */
export const ACTIVE_CALL_RING_INTERVAL_MS = 2_000;
/** Unauthorized responses back off in memory so a signed-out browser is not hammered. */
export const ACTIVE_CALL_AUTH_BACKOFF_MS = 30_000;

export interface ActiveCallPollerSnapshot {
  state: CallIslandState | null;
  ownerTabId: number | null;
}

export type ActiveCallPollResult =
  | { polled: false; reason: "inactive" | "auth_backoff" | "in_flight" }
  | {
      polled: true;
      status: number;
      ring: "none" | "published" | "duplicate" | "occupied" | "owned" | "ended" | "invalid";
      cleared?: boolean;
      reason?: "unauthorized" | "error" | "empty" | "live";
    };

export interface ActiveCallPollerDeps {
  webOrigin: string;
  fetchFn: typeof fetch;
  getIdleState?: () => Promise<"active" | "idle" | "locked">;
  /**
   * The stored sign-in hint. Once a 401 marks the browser signed out, polling stops entirely instead
   * of backing off and retrying forever: there is no live call to discover for a dead session, and
   * the hint flipping back on the next sign-in re-enables the poller without any restart.
   */
  isSignedIn?: () => Promise<boolean> | boolean;
  getCurrentCall: () => ActiveCallPollerSnapshot;
  isCallEnded: (callId: string) => boolean;
  /** Publishes through the exact background ownership/ranking pipeline. Return false when occupied. */
  publishRinging: (state: CallIslandState) => Promise<boolean>;
  /** Handles the authoritative disappearance of a worker-owned incoming ring. */
  clearWorkerRinging: (callId: string) => Promise<void>;
  onLiveCallGone?: (callId: string) => Promise<void>;
  /** Fires when the server authoritatively confirms no live call exists while worker state is idle, so lingering push-delivered call toasts are cleared. */
  onAuthoritativeEmpty?: () => Promise<void> | void;
  /** Heals a locally ringing state when another surface already accepted the same call. */
  syncLiveCall?: (state: CallIslandState) => Promise<void>;
  onUnauthorized?: () => Promise<void> | void;
  onLog?: (event: string, data?: Record<string, unknown>) => void;
  now?: () => number;
}

/**
 * Authenticated service-worker polling of the canonical active-call route. This is deliberately
 * independent of notification rows: the orb can ring with zero Fazer tabs even when the worker
 * was asleep when the notification occurrence first appeared. The notification watcher remains
 * the terminal/ledger observer; this route only introduces fresh validated ringing calls and
 * clears a worker-owned incoming ring when the server proves that row disappeared.
 */
export function createActiveCallPoller(deps: ActiveCallPollerDeps) {
  const now = deps.now ?? (() => Date.now());
  let authBackoffUntil = 0;
  let lastEtag: string | null = null;
  let lastWasEmpty = false;
  let inFlight: Promise<ActiveCallPollResult> | null = null;

  async function pollInner(): Promise<ActiveCallPollResult> {
    const idleState = deps.getIdleState ? await deps.getIdleState().catch(() => "active" as const) : "active";
    if (idleState === "locked") return { polled: false, reason: "inactive" };
    if (deps.isSignedIn && !(await deps.isSignedIn())) return { polled: false, reason: "inactive" };
    if (now() < authBackoffUntil) return { polled: false, reason: "auth_backoff" };

    const requested = deps.getCurrentCall().state;
    const url = new URL("/api/chat/calls/active", deps.webOrigin).toString();
    let response: Response;
    try {
      response = await deps.fetchFn(url, {
        credentials: "include",
        redirect: "error",
        cache: "no-store",
        ...(lastEtag && !requested ? { headers: { "If-None-Match": lastEtag } } : {}),
      });
    } catch {
      return { polled: true, status: 0, ring: "none", reason: "error" };
    }
    if (response.status === 401 || response.status === 403) {
      lastEtag = null;
      lastWasEmpty = false;
      authBackoffUntil = now() + ACTIVE_CALL_AUTH_BACKOFF_MS;
      await deps.onUnauthorized?.();
      return { polled: true, status: response.status, ring: "none", reason: "unauthorized" };
    }
    if (response.status === 429) {
      const retryAfterSeconds = Number(response.headers.get("retry-after") ?? "");
      const backoffMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? Math.min(60_000, Math.ceil(retryAfterSeconds) * 1_000)
        : ACTIVE_CALL_AUTH_BACKOFF_MS;
      authBackoffUntil = now() + backoffMs;
      return { polled: true, status: response.status, ring: "none", reason: "error" };
    }
    if (response.status === 304) {
      const current = deps.getCurrentCall();
      if (lastWasEmpty || !current.state) {
        return { polled: true, status: 304, ring: "none", reason: "empty" };
      }
      return {
        polled: true,
        status: 304,
        ring: current.state.phase === "incoming" ? "duplicate" : "owned",
        reason: "live",
      };
    }
    if (!response.ok) return { polled: true, status: response.status, ring: "none", reason: "error" };

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { polled: true, status: response.status, ring: "invalid", reason: "error" };
    }

    const latest = deps.getCurrentCall().state;
    if (requested?.callId !== latest?.callId || requested?.phase !== latest?.phase) {
      return { polled: true, status: response.status, ring: "none", reason: "live" };
    }
    lastEtag = response.headers?.get?.("etag") ?? null;
    const ring = asActiveCallRingingIslandState(payload, now());
    if (ring) {
      lastWasEmpty = false;
      if (deps.isCallEnded(ring.callId)) {
        deps.onLog?.("active_call_ring_ended_blocked", { callId: ring.callId });
        return { polled: true, status: response.status, ring: "ended", reason: "live" };
      }
      const current = deps.getCurrentCall();
      if (current.state?.callId === ring.callId) {
        return {
          polled: true,
          status: response.status,
          ring: current.state.phase === "incoming" ? "duplicate" : "owned",
          reason: "live",
        };
      }
      if (current.state) {
        deps.onLog?.("active_call_ring_occupied", { callId: ring.callId, activeCallId: current.state.callId });
        return { polled: true, status: response.status, ring: "occupied", reason: "live" };
      }
      const published = await deps.publishRinging(ring);
      return {
        polled: true,
        status: response.status,
        ring: published ? "published" : "occupied",
        reason: "live",
      };
    }

    const live = asActiveCallLiveIslandState(payload);
    if (live && !deps.isCallEnded(live.callId)) {
      lastWasEmpty = false;
      await deps.syncLiveCall?.(live);
      return { polled: true, status: response.status, ring: "owned", reason: "live" };
    }

    const payloadRecord = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : null;
    const authoritativeEmpty = payloadRecord?.call === null;
    lastWasEmpty = authoritativeEmpty;
    const current = deps.getCurrentCall();
    if (
      authoritativeEmpty &&
      current.state?.phase === "incoming" &&
      current.ownerTabId === null &&
      !deps.isCallEnded(current.state.callId)
    ) {
      await deps.clearWorkerRinging(current.state.callId);
      return { polled: true, status: response.status, ring: "none", cleared: true, reason: "empty" };
    }
    if (authoritativeEmpty && current.state && current.state.phase !== "incoming" && current.state.phase !== "outgoing") {
      await deps.onLiveCallGone?.(current.state.callId);
    }
    if (authoritativeEmpty && !current.state) {
      await deps.onAuthoritativeEmpty?.();
    }
    return {
      polled: true,
      status: response.status,
      ring: payloadRecord?.call ? "invalid" : "none",
      reason: authoritativeEmpty ? "empty" : "live",
    };
  }

  return {
    poll(): Promise<ActiveCallPollResult> {
      if (inFlight) return Promise.resolve({ polled: false, reason: "in_flight" });
      inFlight = pollInner().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    async pollFresh(): Promise<ActiveCallPollResult> {
      if (inFlight) await inFlight.catch(() => undefined);
      if (inFlight) return { polled: false, reason: "in_flight" };
      inFlight = pollInner().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    resetBackoff(): void {
      authBackoffUntil = 0;
      lastEtag = null;
      lastWasEmpty = false;
    },
    intervalMs(): number {
      const current = deps.getCurrentCall();
      return current.state &&
        (current.state.phase === "incoming" || current.state.phase === "outgoing" || current.state.phase === "connecting")
        ? ACTIVE_CALL_RING_INTERVAL_MS
        : ACTIVE_CALL_IDLE_INTERVAL_MS;
    },
  };
}
