/**
 * Shared live-call sync plumbing for the extension: the web CallProvider publishes compact
 * snapshots, the background worker rebroadcasts them to every orb tab, and each tab morphs
 * its floating orb notification pill into the live call pill (see orb-notifications.ts).
 */

import { type CallIslandPhase, type CallIslandState } from "./orb-notifications.ts";

export type { CallIslandPhase, CallIslandState } from "./orb-notifications.ts";
export { callIslandStatusText, formatCallIslandTimer } from "./orb-notifications.ts";

export const CALL_STATE_MESSAGE = "fazer/call-state" as const;
/** Content scripts ask for the currently tracked call on mount (new tab opened mid-call). */
export const CALL_STATE_QUERY_MESSAGE = "fazer/call-state-query" as const;
/** Call control actions: orb tab -> background -> owning Fazer tab -> CallProvider. */
export const CALL_ACTION_MESSAGE = "fazer/call-action" as const;
/** The window event the fazer-sync content script raises inside the Fazer page itself. */
export const CALL_ACTION_EVENT = "fazer:call-action" as const;
export const CALL_STATE_EVENT = "fazer:call-state" as const;
export const CALL_REHYDRATION_EVENT = "fazer:call-rehydration-state" as const;
export const CALL_REHYDRATION_SESSION_KEY = "fazerCallRehydration" as const;
export const CALL_MIC_PERMISSION_EVENT = "fazer:mic-permission" as const;
export const CALL_MIC_PERMISSION_MESSAGE = "fazer/call-mic-permission" as const;
export const MIC_PERMISSION_STORAGE_KEY = "fazerMicPermission" as const;
/**
 * The persistent ended-call blocklist key, shared verbatim with the web side
 * (apps/web/src/features/chat/calls/call-ended-ledger.ts): same key string, same plain-array
 * schema, same 200-id cap and merge semantics. Ids are never reused, so a terminal entry can
 * never collide with a future call - change both sides together.
 */
export const ENDED_CALL_IDS_STORAGE_KEY = "fazer.call.endedIds.v1" as const;
export const MAX_ENDED_CALL_IDS = 200;
/** Window event the web CallProvider dispatches when any call reaches a terminal state. */
export const CALL_ENDED_EVENT = "fazer:call-ended" as const;
/** Runtime message fazer-sync uses to propagate ended ids into the worker's chrome.storage.local ledger. */
export const CALL_ENDED_SYNC_MESSAGE = "fazer/call-ended-sync" as const;
/**
 * Hard restore window for ringing snapshots, shared with the web rehydration module: a ring
 * older than 30s (server createdAt when present, else snapshot updatedAt) is never rehydrated.
 * Tighter than the 45s live-ring TTL on purpose - the live pill TTLs are unchanged.
 */
export const CALL_REHYDRATION_RING_LIMIT_MS = 30_000;
/** Freshness required before the worker may introduce a server-discovered incoming ring. */
export const ACTIVE_CALL_RING_FRESHNESS_MS = 30_000;

/** Validates a stored ended-call ledger row: a plain array of non-empty call id strings. */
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
 * Merges additions into the ended-call ledger: deduped, insertion-ordered with the newest last,
 * capped at MAX_ENDED_CALL_IDS. Same semantics as the web side - keep in sync.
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
      merged.splice(merged.indexOf(id), 1);
    } else {
      present.add(id);
    }
    merged.push(id);
  }
  return merged.slice(-MAX_ENDED_CALL_IDS);
}

/**
 * True only when a real peer identity exists for orb display: a non-empty handle (or, failing
 * that, a real display name) that is not the server's "Fazer user" fallback. An incoming ring
 * without it must never create orb state - that exact shape is the resurrected ghost pill.
 * Same rule as apps/web/src/features/chat/calls/call-log.ts - change both together.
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
 * Validates GET /api/chat/calls/active for the worker's zero-Fazer-tab ring path. The endpoint
 * hydrates `peer` as the other participant, so `peer.id === call.callerId` is the exact incoming
 * direction proof and needs no user id to cross the extension boundary. Only fresh server-created
 * ringing calls become orb state; accepted calls, outgoing rings, malformed rows, stale rows, and
 * identity-less rows are all rejected before the ended-call ledger is consulted by the caller.
 */
export function asActiveCallRingingIslandState(value: unknown, nowMs = Date.now()): CallIslandState | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  const call = typeof input.call === "object" && input.call !== null ? (input.call as Record<string, unknown>) : null;
  const peer = typeof input.peer === "object" && input.peer !== null ? (input.peer as Record<string, unknown>) : null;
  if (!call || !peer) return null;
  if (
    typeof call.id !== "string" ||
    call.id.length === 0 ||
    call.id.length > 120 ||
    call.status !== "ringing" ||
    typeof call.callerId !== "string" ||
    call.callerId.length === 0 ||
    typeof call.calleeId !== "string" ||
    call.calleeId.length === 0 ||
    call.callerId === call.calleeId ||
    typeof call.conversationId !== "string" ||
    typeof call.callerKeyVersion !== "number" ||
    typeof call.calleeKeyVersion !== "number" ||
    peer.id !== call.callerId ||
    typeof peer.name !== "string" ||
    typeof peer.handle !== "string" ||
    typeof peer.avatar !== "string"
  ) {
    return null;
  }
  const handle = peer.handle.trim();
  const name = peer.name.trim();
  if (!hasRealCallPeerIdentity(handle, name)) return null;
  const createdAtMs = typeof call.createdAt === "string" ? Date.parse(call.createdAt) : NaN;
  if (!Number.isFinite(createdAtMs)) return null;
  const ageMs = nowMs - createdAtMs;
  if (ageMs < -5_000 || ageMs > ACTIVE_CALL_RING_FRESHNESS_MS) return null;
  return {
    callId: call.id,
    phase: "incoming",
    peerName: name || handle,
    peerHandle: handle,
    peerAvatar: peer.avatar.length > 0 ? peer.avatar : null,
    startedAtMs: null,
    ringStartedAtMs: createdAtMs,
    muted: false,
  };
}

/**
 * Validates GET /api/chat/calls/active after either side has accepted. Unlike the ringing
 * discovery parser this direction is deliberately neutral: the tab switch healing path needs the
 * same live state whether this user was caller or callee.
 */
export function asActiveCallLiveIslandState(value: unknown): CallIslandState | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  const call = typeof input.call === "object" && input.call !== null ? (input.call as Record<string, unknown>) : null;
  const peer = typeof input.peer === "object" && input.peer !== null ? (input.peer as Record<string, unknown>) : null;
  if (!call || !peer) return null;
  if (
    typeof call.id !== "string" ||
    call.id.length === 0 ||
    call.id.length > 120 ||
    (call.status !== "accepted" && call.status !== "active" && call.status !== "connected") ||
    typeof call.callerId !== "string" ||
    call.callerId.length === 0 ||
    typeof call.calleeId !== "string" ||
    call.calleeId.length === 0 ||
    call.callerId === call.calleeId ||
    typeof peer.name !== "string" ||
    typeof peer.handle !== "string" ||
    typeof peer.avatar !== "string"
  ) {
    return null;
  }
  const handle = peer.handle.trim();
  const name = peer.name.trim();
  if (!hasRealCallPeerIdentity(handle, name)) return null;
  const connectedAtMs = typeof call.connectedAt === "string" ? Date.parse(call.connectedAt) : NaN;
  const connected = Number.isFinite(connectedAtMs);
  return {
    callId: call.id,
    phase: connected ? "active" : "connecting",
    peerName: name || handle,
    peerHandle: handle,
    peerAvatar: peer.avatar.length > 0 ? peer.avatar : null,
    startedAtMs: connected ? connectedAtMs : null,
    muted: false,
  };
}

export type MicPermissionState = "granted" | "prompt" | "denied";

export function asMicPermissionState(value: unknown): MicPermissionState | null {
  return value === "granted" || value === "prompt" || value === "denied" ? value : null;
}

/** Both prompt and denied states use a normal browser tab so Chrome's address bar and settings work reliably. */
export function micPermissionHelperSurface(_state: MicPermissionState | null): "tab" {
  return "tab";
}

export type CallIslandAction = "ACCEPT" | "DECLINE" | "TOGGLE_MUTE" | "END";

const PHASES = new Set<CallIslandPhase>(["incoming", "outgoing", "encrypting", "connecting", "active"]);

/** Validates a cross-context call-state payload; anything unexpected becomes null (pill hidden). */
export function asCallIslandState(value: unknown): CallIslandState | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  const phase = typeof input.phase === "string" ? (input.phase as CallIslandPhase) : null;
  if (typeof input.callId !== "string" || input.callId.length === 0 || !phase || !PHASES.has(phase)) {
    return null;
  }
  const peerName = typeof input.peerName === "string" ? input.peerName : "";
  const peerHandle = typeof input.peerHandle === "string" ? input.peerHandle : "";
  // An incoming ring without a real peer identity is ghost material and never becomes orb state.
  // Connecting/active states are exempt: the user explicitly engaged with those calls, and the
  // block is not keyed by callId, so a late-arriving handle upgrades the same call normally.
  if (phase === "incoming" && !hasRealCallPeerIdentity(peerHandle, peerName)) return null;
  return {
    callId: input.callId,
    phase,
    peerName,
    peerHandle,
    peerAvatar: typeof input.peerAvatar === "string" ? input.peerAvatar : null,
    startedAtMs:
      typeof input.startedAtMs === "number" && Number.isFinite(input.startedAtMs) ? input.startedAtMs : null,
    ...(typeof input.ringStartedAtMs === "number" && Number.isFinite(input.ringStartedAtMs)
      ? { ringStartedAtMs: input.ringStartedAtMs }
      : {}),
    muted: input.muted === true,
    ...(input.reconnecting === true ? { reconnecting: true as const } : {}),
    ...(typeof input.audioLevel === "number" && Number.isFinite(input.audioLevel)
      ? { audioLevel: Math.max(0, Math.min(1, input.audioLevel)) }
      : {}),
    ...(input.micNeeded === true ? { micNeeded: true as const } : {}),
    ...(typeof input.errorLabel === "string" && input.errorLabel.trim().length > 0
      ? { errorLabel: input.errorLabel.trim().slice(0, 120) }
      : {}),
  };
}

/** Type-guarded read of a `fazer/call-state` runtime message (background <-> content). */
export function isCallStateMessage(value: unknown): value is { type: typeof CALL_STATE_MESSAGE; state: CallIslandState | null } {
  if (typeof value !== "object" || value === null) return false;
  const input = value as Record<string, unknown>;
  return input.type === CALL_STATE_MESSAGE && (input.state === null || asCallIslandState(input.state) !== null);
}

/**
 * Validates the web reload snapshot mirrored into chrome.storage.session and converts it into
 * orb display state. It is a fallback only; key material, SDP, tokens, and media never cross here.
 */
export function asCallRehydrationIslandState(value: unknown, nowMs = Date.now()): CallIslandState | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  const phase = typeof input.phase === "string" ? (input.phase as CallIslandPhase) : null;
  const updatedAt = typeof input.updatedAt === "number" && Number.isFinite(input.updatedAt) ? input.updatedAt : null;
  if (
    input.version !== 1 ||
    typeof input.callId !== "string" ||
    input.callId.length === 0 ||
    (input.direction !== "incoming" && input.direction !== "outgoing") ||
    typeof input.peerHandle !== "string" ||
    !phase ||
    !PHASES.has(phase) ||
    updatedAt === null
  ) {
    return null;
  }
  const age = nowMs - updatedAt;
  if (!Number.isFinite(age) || age < 0) return null;
  const ringing = phase === "incoming" || phase === "outgoing";
  const limitMs = ringing ? CALL_REHYDRATION_RING_LIMIT_MS : 12 * 60 * 60_000;
  if (age > limitMs) return null;

  const call = typeof input.call === "object" && input.call !== null ? (input.call as Record<string, unknown>) : null;
  const peer = typeof input.peer === "object" && input.peer !== null ? (input.peer as Record<string, unknown>) : null;
  if (
    !call ||
    call.id !== input.callId ||
    (call.status !== "ringing" && call.status !== "accepted") ||
    typeof call.callerId !== "string" ||
    typeof call.calleeId !== "string" ||
    typeof call.callerKeyVersion !== "number" ||
    typeof call.calleeKeyVersion !== "number" ||
    !peer ||
    typeof peer.id !== "string" ||
    typeof peer.name !== "string" ||
    typeof peer.handle !== "string" ||
    typeof peer.avatar !== "string"
  ) {
    return null;
  }
  const handle = peer.handle.length > 0
    ? peer.handle
    : typeof input.peerHandle === "string"
      ? input.peerHandle
      : "";
  const name = typeof peer.name === "string" ? peer.name : handle;
  // An incoming ring snapshot without a real peer identity is exactly the resurrected
  // "Fazer user - Incoming call" ghost pill: it never converts into orb state. The in-app
  // island does not depend on this mirror, and the block is not keyed by callId, so a snapshot
  // rewritten once the real handle arrives upgrades the same call normally.
  if (input.direction === "incoming" && phase === "incoming" && !hasRealCallPeerIdentity(handle, name)) {
    return null;
  }
  const callCreatedAtMs = typeof call.createdAt === "string" ? Date.parse(call.createdAt) : NaN;
  const ringStartedAtMs = ringing && Number.isFinite(callCreatedAtMs) ? callCreatedAtMs : undefined;
  if (ringing && ringStartedAtMs !== undefined && nowMs - ringStartedAtMs > CALL_REHYDRATION_RING_LIMIT_MS) return null;
  return {
    callId: input.callId,
    phase,
    peerName: name,
    peerHandle: handle,
    peerAvatar: typeof peer.avatar === "string" && peer.avatar.length > 0 ? peer.avatar : null,
    startedAtMs:
      phase === "active" && typeof input.startedAt === "number" && Number.isFinite(input.startedAt) ? input.startedAt : null,
    ...(ringStartedAtMs !== undefined ? { ringStartedAtMs } : {}),
    muted: false,
    ...(input.micAccessNeeded === true ? { micNeeded: true as const } : {}),
  };
}

const ACTIONS = new Set<CallIslandAction>(["ACCEPT", "DECLINE", "TOGGLE_MUTE", "END"]);

export interface CallActionMessage {
  type: typeof CALL_ACTION_MESSAGE;
  action: CallIslandAction;
  callId?: string | null;
  micPermissionOverride?: MicPermissionState;
}

export function isCallActionMessage(value: unknown): value is CallActionMessage {
  if (typeof value !== "object" || value === null) return false;
  const input = value as Record<string, unknown>;
  if (input.type !== CALL_ACTION_MESSAGE || typeof input.action !== "string" || !ACTIONS.has(input.action as CallIslandAction)) {
    return false;
  }
  if (input.micPermissionOverride !== undefined && asMicPermissionState(input.micPermissionOverride) === null) return false;
  return input.callId === undefined || input.callId === null || typeof input.callId === "string";
}
