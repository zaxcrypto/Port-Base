import type { ChatCallLog } from "../types";
import type { ActiveCallPeer, CallOutcome, LiveCall } from "./call-context";

export const CALL_RING_TIMEOUT_MS = 45_000;
export const CALL_MAX_DURATION_SEC = 300;
export const CALL_WARNING_REMAINING_SEC = 30;

export function callRemainingSec(elapsedSec: number): number {
  return Math.max(0, CALL_MAX_DURATION_SEC - Math.max(0, Math.floor(elapsedSec)));
}

export function isCallEndingSoon(elapsedSec: number): boolean {
  const s = Math.max(0, Math.floor(elapsedSec));
  return s >= CALL_MAX_DURATION_SEC - CALL_WARNING_REMAINING_SEC && s < CALL_MAX_DURATION_SEC;
}

export function isCallDurationExceeded(elapsedSec: number): boolean {
  return Math.max(0, Math.floor(elapsedSec)) >= CALL_MAX_DURATION_SEC;
}

export function ringTimeoutRemainingMs(createdAtIso: string | undefined, nowMs: number, fallbackStartedAtMs: number): number {
  const startedAtMs = createdAtIso && Number.isFinite(Date.parse(createdAtIso)) ? Date.parse(createdAtIso) : fallbackStartedAtMs;
  return Math.max(0, CALL_RING_TIMEOUT_MS - Math.max(0, nowMs - startedAtMs));
}

/** Short human label for a call's system-message log row and inbox preview. */
export function callLogText(call: ChatCallLog, isOutgoing: boolean): string {
  switch (call.status) {
    case "missed":
      return isOutgoing ? "Missed call" : "Missed call";
    case "declined":
      return "Call declined";
    case "cancelled":
      return "Call cancelled";
    case "failed":
      return "Call failed";
    case "ringing":
      return isOutgoing ? "Outgoing call" : "Incoming call";
    default: {
      const duration = formatCallDuration(call.durationSec);
      return duration ? `Voice call · ${duration}` : "Voice call";
    }
  }
}

/** mm:ss / h:mm:ss for a call duration in seconds. */
export function formatCallDuration(durationSec: number | null): string | null {
  if (durationSec === null || durationSec === undefined) return null;
  const total = Math.max(0, Math.round(durationSec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Island sub-state derived from the provider's call phase, pure so the UI just renders it. */
export type CallIslandMode =
  | "hidden"
  | "incoming"      // banner
  | "outgoing"      // compact pill, ringing out
  | "connecting"    // compact pill, media coming up
  | "active"        // compact pill, on a live call
  | "ended";        // brief outcome flash

export function islandMode(
  phase: "idle" | "outgoing" | "incoming" | "connecting" | "active",
  outcome: CallOutcome | null,
): CallIslandMode {
  if (outcome) return "ended";
  switch (phase) {
    case "incoming":
      return "incoming";
    case "outgoing":
      return "outgoing";
    case "connecting":
      return "connecting";
    case "active":
      return "active";
    default:
      return "hidden";
  }
}

/**
 * The verified status ladder, every rung maps to a real event, nothing optimistic:
 * requesting (call POST in flight) → waiting (call row exists) → ringing (callee device
 * acked) → exchanging keys (signal key + SDP/DTLS handshake) → connecting (DTLS up, ICE
 * finishing) → live (server-stamped connectedAt received → synced timer).
 */
export type CallStage =
  | "incoming"
  | "requesting"
  | "waiting"
  | "ringing"
  | "key_exchange"
  | "connecting"
  | "live";

export function callStage(opts: {
  phase: "idle" | "outgoing" | "incoming" | "connecting" | "active";
  callCreated: boolean;
  callAccepted: boolean;
  ringAcked: boolean;
  /** DTLS transport reached "connected" (engine's onSetupStage). */
  dtlsConnected: boolean;
  /** Server-stamped connectedAt arrived (call:connected event or /connected response). */
  timerSynced: boolean;
}): CallStage | null {
  if (opts.phase === "idle") return null;
  if (opts.phase === "incoming") return "incoming";
  if (opts.phase === "outgoing" && !opts.callAccepted) {
    if (!opts.callCreated) return "requesting";
    return opts.ringAcked ? "ringing" : "waiting";
  }
  if (opts.timerSynced) return "live";
  return opts.dtlsConnected ? "connecting" : "key_exchange";
}

/** The status line under the peer name for a live call. */
export function islandStatusText(opts: {
  stage: CallStage;
  reconnecting: boolean;
  durationSec: number;
}): string {
  if (opts.reconnecting && opts.stage === "live") return "Reconnecting…";
  switch (opts.stage) {
    case "incoming":
      return "Incoming call";
    case "requesting":
      return "Requesting…";
    case "waiting":
      return "Waiting…";
    case "ringing":
      return "Ringing…";
    case "key_exchange":
      return "Encrypting...";
    case "connecting":
      return "Connecting…";
    case "live":
      return opts.reconnecting
        ? "Reconnecting…"
        : (formatCallDuration(opts.durationSec) ?? "0:00");
  }
}

/** Seconds on the call timer from the server-stamped connect time, corrected for clock skew. */
export function callElapsedSec(connectedAtMs: number, nowMs: number, clockOffsetMs: number): number {
  return Math.max(0, Math.floor((nowMs + clockOffsetMs - connectedAtMs) / 1000));
}

/**
 * True only when a real peer identity exists for orb display: a non-empty handle (or, failing
 * that, a real display name) that is not the server's "Fazer user" fallback. An incoming ring
 * without it must never reach the extension orb - that exact shape is the resurrected ghost pill.
 * The same rule is enforced extension-side in apps/extension/src/call-sync.ts - change both together.
 */
export function hasRealCallPeerIdentity(peerHandle: unknown, peerName?: unknown): boolean {
  const real = (value: unknown): boolean => {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    const stripped = trimmed.replace(/^@+/, "").trim();
    if (!stripped) return false;
    return stripped.toLowerCase() !== "fazer user";
  };
  return real(peerHandle) || real(peerName);
}

/**
 * The compact call snapshot dispatched on the `fazer:call-state` window event. The Fazer
 * extension's fazer-sync content script relays it to the background worker, which mirrors
 * it onto every website's top-center call island. `null` means no live call (island hides).
 */
export interface ExtensionCallState {
  callId: string;
  phase: "incoming" | "outgoing" | "encrypting" | "connecting" | "active";
  peerName: string;
  peerHandle: string;
  peerAvatar: string | null;
  /** Server-stamped connect time in epoch ms; the island timer runs off it locally. */
  startedAtMs: number | null;
  /** Server-stamped ring creation time in epoch ms when the state is still a ring. */
  ringStartedAtMs?: number;
  muted: boolean;
  /** ICE is disconnected and the owner is attempting bounded recovery. */
  reconnecting?: boolean;
  /** Remote speech energy for the orb voice bars while connected. */
  audioLevel?: number | null;
  /** Mic permission blocked or missing: the island surfaces a one-click open instead of dead air. */
  micNeeded?: boolean;
  /** Actionable accept failure copy for the extension pill. */
  errorLabel?: string;
}

export function callIslandSnapshot(opts: {
  phase: "idle" | "outgoing" | "incoming" | "connecting" | "active";
  call: Pick<LiveCall, "id" | "createdAt"> | null;
  peer: Pick<ActiveCallPeer, "name" | "handle" | "avatar"> | null;
  connectedAtMs: number | null;
  muted: boolean;
  reconnecting?: boolean;
  audioLevel?: number | null;
  micNeeded?: boolean;
  errorLabel?: string;
  stage?: CallStage | null;
}): ExtensionCallState | null {
  const { phase, call, peer, connectedAtMs, muted, reconnecting, audioLevel, micNeeded, errorLabel, stage } = opts;
  // Incoming rings stay on the orb across a Fazer reload too: the same pill renders Accept and
  // Decline in its incoming live mode instead of vanishing with the already-seen notification.
  if (phase === "idle" || !call) return null;
  const peerHandle = peer?.handle || peer?.name.match(/^@[A-Za-z0-9_.-]+$/)?.[0] || "";
  // An incoming ring without a real peer identity is ghost material: broadcasting it would draw
  // the "Fazer user - Incoming call" pill on every orb tab. The in-app island is unaffected, and
  // nothing is blocked by callId, so a handle arriving a beat later still publishes normally.
  if (phase === "incoming" && !hasRealCallPeerIdentity(peerHandle, peer?.name)) return null;
  // Keep the server's original ring stamp through connecting and live states. Permission-helper
  // restores and late worker restarts depend on that timestamp instead of restarting the 45s ring.
  const ringStartedAtMs = typeof call.createdAt === "string" ? Date.parse(call.createdAt) : NaN;
  const resolvedPhase: ExtensionCallState["phase"] =
    phase === "connecting" && stage === "key_exchange" ? "encrypting" : phase;
  return {
    callId: call.id,
    phase: resolvedPhase,
    ...(micNeeded === true ? { micNeeded: true as const } : {}),
    ...(typeof errorLabel === "string" && errorLabel.trim().length > 0 ? { errorLabel: errorLabel.trim() } : {}),
    peerName: peer?.name ?? peerHandle,
    peerHandle,
    peerAvatar: peer?.avatar ?? null,
    startedAtMs: phase === "active" ? connectedAtMs : null,
    ...(Number.isFinite(ringStartedAtMs) ? { ringStartedAtMs } : {}),
    muted,
    ...(reconnecting === true ? { reconnecting: true as const } : {}),
    ...(typeof audioLevel === "number" && Number.isFinite(audioLevel)
      ? { audioLevel: Math.max(0, Math.min(1, audioLevel)) }
      : {}),
  };
}

/** A call control action relayed from the extension's call island (mute / end / accept / decline). */
export interface ExtensionCallAction {
  action: "ACCEPT" | "DECLINE" | "TOGGLE_MUTE" | "END";
  callId: string | null;
}

export function asExtensionCallAction(value: unknown): ExtensionCallAction | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  const action = input.action;
  if (action !== "ACCEPT" && action !== "DECLINE" && action !== "TOGGLE_MUTE" && action !== "END") {
    return null;
  }
  return {
    action,
    callId: typeof input.callId === "string" && input.callId.length > 0 ? input.callId : null,
  };
}

/** localTime - serverTime offset: add to Date.now() to read the server's clock locally. */
export function clockOffsetMs(serverNowIso: string, localNowMs: number): number {
  return Date.parse(serverNowIso) - localNowMs;
}

/** The ended flash copy, matches iOS semantics for each terminal state. */
export function outcomeText(outcome: CallOutcome): string {
  switch (outcome.status) {
    case "ended": {
      const duration = formatCallDuration(outcome.durationSec);
      return duration ? `Call ended · ${duration}` : "Call ended";
    }
    case "declined":
      return "Call declined";
    case "missed":
      return outcome.isOutgoing ? "No answer" : "Missed call";
    case "cancelled":
      return "Call cancelled";
    case "busy":
      return "On another call";
    case "failed": {
      const detail = (outcome.detail ?? "").replace(/^failed:/, "");
      if (detail === "mic") return "Please turn on mic access";
      if (detail === "ice_servers" || detail === "ice") return "Call setup failed";
      return "Call failed";
    }
  }
}

/** Normalizes a Web Audio level (0..1 from an AnalyserNode) to a 5-bar height fraction. */
export function waveformBarLevel(rms: number, index: number, barCount = 5): number {
  if (!Number.isFinite(rms) || rms <= 0.004) return 0.12; // floor: flat little dots
  const center = (barCount - 1) / 2;
  const spread = 1 - Math.abs(index - center) / (center + 1); // middle bars tallest
  const scaled = Math.min(1, rms * 4); // speech RMS sits well below 0.25
  return Math.max(0.12, Math.min(1, scaled * (0.55 + 0.45 * spread) + 0.08));
}

/**
 * Builds the incoming-call state straight from a `call:ringing` event + the local
 * conversation cache, the fast path that skips GET /api/chat/calls/active entirely.
 * Returns null (fall back to the fetch) unless every field needed to ring + accept is
 * present, including the peer's public key at `callerKeyVersion`.
 */
export function incomingCallFromEvent(opts: {
  data: Record<string, unknown> | undefined;
  currentUserId: string;
  conversations: { id: string; friend: { id: string; userId?: string; name: string; handle: string; avatar: string; publicKeys?: Record<number, JsonWebKey>; activeKeyVersion?: number | null } }[];
}): { call: LiveCall; peer: ActiveCallPeer } | null {
  const info = (opts.data?.call ?? null) as {
    id?: string;
    status?: string;
    callerId?: string;
    calleeId?: string;
    conversationId?: string;
    callerKeyVersion?: number;
    calleeKeyVersion?: number;
    createdAt?: string;
  } | null;
  if (
    !info?.id ||
    info.status !== "ringing" ||
    !info.callerId ||
    info.calleeId !== opts.currentUserId ||
    !info.conversationId ||
    typeof info.callerKeyVersion !== "number" ||
    typeof info.calleeKeyVersion !== "number"
  ) {
    return null;
  }
  const friend = opts.conversations.find((c) => c.id === info.conversationId)?.friend;
  if (!friend?.publicKeys?.[info.callerKeyVersion]) return null;
  const peerId = friend.userId ?? friend.id;
  if (peerId !== info.callerId) return null;
  return {
    call: {
      id: info.id,
      conversationId: info.conversationId,
      status: "ringing",
      callerId: info.callerId,
      calleeId: info.calleeId,
      callerKeyVersion: info.callerKeyVersion,
      calleeKeyVersion: info.calleeKeyVersion,
      ...(typeof info.createdAt === "string" ? { createdAt: info.createdAt } : {}),
    },
    peer: {
      id: peerId,
      name: friend.name,
      handle: friend.handle,
      avatar: friend.avatar,
      publicKeys: friend.publicKeys,
      activeKeyVersion: friend.activeKeyVersion ?? null,
    },
  };
}
