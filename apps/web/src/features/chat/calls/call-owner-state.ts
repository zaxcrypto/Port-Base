const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const OWNER_QUERY_TIMEOUT_MS = 2_000;

export type BridgeOwnerState =
  | { status: "pending" }
  | { status: "absent" }
  | { status: "owned"; callId: string };

export interface BridgeOwnerMessage {
  callId: unknown;
  seq?: unknown;
  reqId?: unknown;
}

/**
 * Tracks authoritative extension offscreen call ownership inside a framed Side Panel iframe.
 * Distinguishes pending, confirmed absent, and owned states while rejecting stale async replies
 * using monotonic sequence numbers, request correlation IDs, and session generations.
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

  isConfirmedAbsent(): boolean {
    return this.state.status === "absent";
  }

  /**
   * Starts a framed ownership query: marks state pending until a correlated reply or push arrives,
   * or until OWNER_QUERY_TIMEOUT_MS elapses so a missing extension reply cannot deadlock forever.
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
        this.state = { status: "absent" };
        this.pendingTimer = null;
        onTimeout?.();
      }, OWNER_QUERY_TIMEOUT_MS);
    }
    return { generation: gen, reqId };
  }

  /**
   * Applies an incoming `fazer/call-owner/state` message if and only if it belongs to the active
   * generation and is strictly newer than any already-applied sequence/request.
   * Returns true when accepted and false when dropped as stale or malformed.
   */
  applyMessage(msg: BridgeOwnerMessage, expectedGeneration: number): boolean {
    if (expectedGeneration !== this.generation) return false;
    const rawId = msg.callId;
    if (rawId !== null && !(typeof rawId === "string" && UUID_RE.test(rawId))) {
      return false;
    }
    if (typeof msg.reqId === "number" && Number.isFinite(msg.reqId) && msg.reqId < this.latestReqId) {
      return false;
    }
    if (typeof msg.seq === "number" && Number.isFinite(msg.seq)) {
      if (msg.seq <= this.lastSeq) return false;
      this.lastSeq = msg.seq;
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
 * owner holding an active media engine (and not superseded by the offscreen extension owner)
 * may call endRemote automatically.
 */
export function canEnforceAutomaticEnd(params: {
  callId: string;
  hasLocalEngine: boolean;
  extensionOwnedId: string | null;
  bridgePending: boolean;
  isPanel: boolean;
}): boolean {
  if (!params.hasLocalEngine) return false;
  if (params.extensionOwnedId === params.callId) return false;
  if (params.isPanel && params.bridgePending) return false;
  return true;
}

/**
 * Pure ownership gate for callee accept: refuses to claim a web lease while the framed panel's
 * initial owner lookup is still pending or when the offscreen extension already owns the call.
 */
export function canAttemptCalleeAccept(params: {
  callId: string;
  extensionOwnedId: string | null;
  bridgePending: boolean;
  isPanel: boolean;
}): boolean {
  if (params.extensionOwnedId === params.callId) return false;
  if (params.isPanel && params.bridgePending) return false;
  return true;
}
