const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const OWNER_QUERY_TIMEOUT_MS = 2_000;
export const MAX_OWNER_REQUERIES = 2;

export type BridgeOwnerState =
  | { status: "pending" }
  | { status: "unknown" }
  | { status: "absent" }
  | { status: "owned"; callId: string };

export interface BridgeOwnerMessage {
  status?: unknown;
  callId: unknown;
  seq?: unknown;
  reqId?: unknown;
}

/**
 * Tracks authoritative extension offscreen call ownership inside a framed Side Panel iframe.
 * Distinguishes pending, unknown (timed-out without evidence of absence), confirmed absent, and
 * owned states while rejecting stale async replies using monotonic sequence numbers, request
 * correlation IDs, and session generations.
 */
export class BridgeOwnerController {
  private state: BridgeOwnerState = { status: "absent" };
  private generation = 0;
  private lastSeq = 0;
  private latestReqId = 0;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;

  getState(): BridgeOwnerState {
    return this.state;
  }

  getGeneration(): number {
    return this.generation;
  }

  ownedCallId(): string | null {
    return this.state.status === "owned" ? this.state.callId : null;
  }

  isPending(): boolean {
    return this.state.status === "pending";
  }

  isUnknown(): boolean {
    return this.state.status === "unknown";
  }

  /** True while ownership has neither been confirmed absent nor confirmed owned. */
  isUnconfirmed(): boolean {
    return this.state.status === "pending" || this.state.status === "unknown";
  }

  isConfirmedAbsent(): boolean {
    return this.state.status === "absent";
  }

  /**
   * Starts a framed ownership query: marks state pending until a correlated reply or push arrives.
   * If OWNER_QUERY_TIMEOUT_MS elapses without evidence of absence, transitions to "unknown"
   * (never "absent") and invokes optional onTimeout so callers can run a bounded re-query.
   */
  beginQuery(onTimeout?: () => void): { generation: number; reqId: number } {
    this.clearTimer();
    this.generation += 1;
    this.lastSeq = 0;
    this.latestReqId += 1;
    const gen = this.generation;
    const reqId = this.latestReqId;
    this.state = { status: "pending" };
    if (typeof setTimeout === "function") {
      this.pendingTimer = setTimeout(() => {
        if (this.generation !== gen || this.state.status !== "pending") return;
        this.state = { status: "unknown" };
        this.pendingTimer = null;
        onTimeout?.();
      }, OWNER_QUERY_TIMEOUT_MS);
    }
    return { generation: gen, reqId };
  }

  /**
   * Issues a bounded re-query without discarding a newer generation, keeping state "pending"
   * until answered or transitioning back to "unknown" on timeout.
   */
  requery(expectedGeneration: number, onTimeout?: () => void): number | null {
    if (expectedGeneration !== this.generation) return null;
    this.clearTimer();
    this.latestReqId += 1;
    const reqId = this.latestReqId;
    if (this.state.status === "unknown" || this.state.status === "pending") {
      this.state = { status: "pending" };
    }
    if (typeof setTimeout === "function") {
      this.pendingTimer = setTimeout(() => {
        if (this.generation !== expectedGeneration || this.state.status !== "pending") return;
        this.state = { status: "unknown" };
        this.pendingTimer = null;
        onTimeout?.();
      }, OWNER_QUERY_TIMEOUT_MS);
    }
    return reqId;
  }

  /**
   * Applies an incoming `fazer/call-owner/state` message if and only if it belongs to the active
   * generation and is strictly newer than any already-applied sequence/request.
   * A delayed reply arriving after timeout (state === "unknown") is still accepted when valid.
   */
  applyMessage(msg: BridgeOwnerMessage, expectedGeneration: number): boolean {
    if (expectedGeneration !== this.generation) return false;
    if (typeof msg.reqId === "number" && Number.isFinite(msg.reqId) && msg.reqId < this.latestReqId) {
      return false;
    }
    if (typeof msg.seq === "number" && Number.isFinite(msg.seq)) {
      if (msg.seq <= this.lastSeq) return false;
      this.lastSeq = msg.seq;
    }
    if (msg.status === "unknown") {
      this.clearTimer();
      this.state = { status: "unknown" };
      return true;
    }
    const rawId = msg.callId;
    if (msg.status === "absent") {
      if (rawId !== null) return false;
      this.clearTimer();
      this.state = { status: "absent" };
      return true;
    }
    if (msg.status === "owned") {
      if (!(typeof rawId === "string" && UUID_RE.test(rawId))) return false;
      this.clearTimer();
      this.state = { status: "owned", callId: rawId };
      return true;
    }
    if (rawId !== null && !(typeof rawId === "string" && UUID_RE.test(rawId))) {
      return false;
    }
    this.clearTimer();
    this.state = rawId === null ? { status: "absent" } : { status: "owned", callId: rawId };
    return true;
  }

  /** Resets on unmount, navigation, or account switch so late completions are dropped. */
  reset(nextState: BridgeOwnerState = { status: "absent" }): void {
    this.clearTimer();
    this.generation += 1;
    this.lastSeq = 0;
    this.state = nextState;
  }

  /** Test helper to pin an authoritative owned callId synchronously. */
  setOwnedForTest(callId: string | null): void {
    this.clearTimer();
    this.generation += 1;
    this.lastSeq = 0;
    this.state = callId && UUID_RE.test(callId) ? { status: "owned", callId } : { status: "absent" };
  }

  private clearTimer(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }
}

/**
 * Pure ownership gate for automatic call termination timers (handshake timeout, ring cutoff,
 * and 5-minute active duration cap). A mirror may render elapsed timers, but only the local
 * owner holding an active media engine (and not superseded by or awaiting the extension owner)
 * may call endRemote automatically.
 */
export function canEnforceAutomaticEnd(params: {
  callId: string;
  hasLocalEngine: boolean;
  extensionOwnedId: string | null;
  bridgeUnconfirmed: boolean;
  isPanel: boolean;
}): boolean {
  if (!params.hasLocalEngine) return false;
  if (params.extensionOwnedId === params.callId) return false;
  if (params.isPanel && params.bridgeUnconfirmed) return false;
  return true;
}

/**
 * Pure ownership gate for callee accept: refuses to claim a web lease while the framed panel's
 * owner state is pending or unknown, or when the offscreen extension already owns the call.
 */
export function canAttemptCalleeAccept(params: {
  callId: string;
  extensionOwnedId: string | null;
  bridgeUnconfirmed: boolean;
  isPanel: boolean;
}): boolean {
  if (params.extensionOwnedId === params.callId) return false;
  if (params.isPanel && params.bridgeUnconfirmed) return false;
  return true;
}

/**
 * Claims the web lease and re-checks ownership afterward; if ownership changed while awaiting
 * the claim, immediately releases the newly acquired lease so no orphan lock remains.
 */
export async function claimAndRecheckWebLease(params: {
  callId: string;
  claim: (callId: string) => Promise<boolean>;
  release: (callId: string) => void;
  canAccept: () => boolean;
}): Promise<boolean> {
  if (!params.canAccept()) return false;
  const acquired = await params.claim(params.callId);
  if (!acquired) return false;
  if (!params.canAccept()) {
    params.release(params.callId);
    return false;
  }
  return true;
}
