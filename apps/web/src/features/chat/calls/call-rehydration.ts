/**
 * Small serializable snapshot that lets a ringing or live call survive the page reload Chrome
 * asks for after microphone permission changes in site settings. It contains no tokens, keys,
 * SDP, private key material, or media data - only identifiers and display fields already visible in the UI.
 */

import { isEndedCallId } from "./call-ended-ledger";

export const CALL_REHYDRATION_STORAGE_KEY = "fazer.call.rehydration.v1";
export const CALL_REHYDRATION_SESSION_KEY = "fazerCallRehydration";
export const CALL_REHYDRATION_EVENT = "fazer:call-rehydration-state";

export function shouldPollActiveCallLedger(phase: "idle" | "outgoing" | "incoming" | "connecting" | "active"): boolean {
  return phase === "incoming" || phase === "outgoing" || phase === "connecting";
}

/**
 * Bounded fallback cadences while SSE/Web Push remain the primary instant delivery path.
 * Idle and healthy active calls perform zero periodic ledger polling.
 */
export const HANDSHAKE_SIGNAL_FALLBACK_MS = 1_500;
export const RECONNECT_SIGNAL_FALLBACK_MS = 3_000;
export const RING_LEDGER_FALLBACK_MS = 6_000;

/**
 * Hard restore window for ringing snapshots: a ring older than 30s is never rehydrated,
 * measured from the server createdAt when present, else the snapshot's updatedAt. Deliberately
 * tighter than the server's 45s ring TTL so a restored ring still has time to be answered or
 * authoritatively swept instead of outliving the real call. The extension mirror validation in
 * apps/extension/src/call-sync.ts uses the same limit - change both together.
 */
export const CALL_REHYDRATION_RING_LIMIT_MS = 30_000;

export interface RehydratedCallRecord {
  id: string;
  conversationId: string;
  status: "ringing" | "accepted";
  callerId: string;
  calleeId: string;
  callerKeyVersion: number;
  calleeKeyVersion: number;
  /** Server ring creation timestamp; retained so reloads cannot restart the 45s ring TTL. */
  createdAt?: string;
}

export interface RehydratedCallPeer {
  id: string;
  name: string;
  handle: string;
  avatar: string;
  activeKeyVersion?: number | null;
}

export interface CallRehydrationSnapshot {
  version: 1;
  callId: string;
  peerHandle: string;
  direction: "incoming" | "outgoing";
  phase: "incoming" | "outgoing" | "connecting" | "active";
  startedAt: number | null;
  updatedAt: number;
  acceptWanted: boolean;
  micAccessNeeded: boolean;
  call: RehydratedCallRecord;
  peer: RehydratedCallPeer;
}

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem?: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function asCall(value: unknown): RehydratedCallRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  if (
    typeof input.id !== "string" ||
    typeof input.conversationId !== "string" ||
    (input.status !== "ringing" && input.status !== "accepted") ||
    typeof input.callerId !== "string" ||
    typeof input.calleeId !== "string" ||
    !isFiniteNumber(input.callerKeyVersion) ||
    !isFiniteNumber(input.calleeKeyVersion)
  ) {
    return null;
  }
  return {
    id: input.id,
    conversationId: input.conversationId,
    status: input.status,
    callerId: input.callerId,
    calleeId: input.calleeId,
    callerKeyVersion: input.callerKeyVersion,
    calleeKeyVersion: input.calleeKeyVersion,
    ...(typeof input.createdAt === "string" ? { createdAt: input.createdAt } : {}),
  };
}

function asPeer(value: unknown): RehydratedCallPeer | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  if (
    typeof input.id !== "string" ||
    typeof input.name !== "string" ||
    typeof input.handle !== "string" ||
    typeof input.avatar !== "string"
  ) {
    return null;
  }
  // Public keys are deliberately not restored from storage even if an old or tampered row has
  // them: /api/chat/calls/active is the only trusted source for key material after reload.
  return {
    id: input.id,
    name: input.name,
    handle: input.handle,
    avatar: input.avatar,
    ...(typeof input.activeKeyVersion === "number" || input.activeKeyVersion === null
      ? { activeKeyVersion: input.activeKeyVersion as number | null }
      : {}),
  };
}

export function asCallRehydrationSnapshot(value: unknown): CallRehydrationSnapshot | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  const call = asCall(input.call);
  const peer = asPeer(input.peer);
  const phase = input.phase;
  const direction = input.direction;
  if (
    input.version !== 1 ||
    typeof input.callId !== "string" ||
    typeof input.peerHandle !== "string" ||
    (direction !== "incoming" && direction !== "outgoing") ||
    (phase !== "incoming" && phase !== "outgoing" && phase !== "connecting" && phase !== "active") ||
    !isFiniteNumber(input.updatedAt) ||
    !call ||
    !peer ||
    call.id !== input.callId
  ) {
    return null;
  }
  return {
    version: 1,
    callId: input.callId,
    peerHandle: input.peerHandle,
    direction,
    phase,
    startedAt: isFiniteNumber(input.startedAt) ? input.startedAt : null,
    updatedAt: input.updatedAt,
    acceptWanted: input.acceptWanted === true,
    micAccessNeeded: input.micAccessNeeded === true,
    call,
    peer,
  };
}

/** Stale ringing rows are useless after the ring timeout; accepted rows get a wider crash-recovery window. */
export function freshCallRehydrationSnapshot(
  snapshot: CallRehydrationSnapshot | null,
  nowMs = Date.now(),
): CallRehydrationSnapshot | null {
  if (!snapshot) return null;
  const ringing = snapshot.phase === "incoming" || snapshot.phase === "outgoing";
  const createdAtMs = ringing && snapshot.call.createdAt ? Date.parse(snapshot.call.createdAt) : NaN;
  const ageBasisMs = ringing && Number.isFinite(createdAtMs) ? createdAtMs : snapshot.updatedAt;
  const age = nowMs - ageBasisMs;
  if (!Number.isFinite(age) || age < 0) return null;
  const limitMs = ringing ? CALL_REHYDRATION_RING_LIMIT_MS : 12 * 60 * 60_000;
  return age <= limitMs ? snapshot : null;
}

function removeStoredSnapshot(storage: StorageLike | null): void {
  try {
    storage?.removeItem?.(CALL_REHYDRATION_STORAGE_KEY);
  } catch {
    // Session storage can be unavailable in hardened browser modes.
  }
}

/**
 * Reads the persisted reload snapshot fail-closed. Three kinds of rows are deleted on sight
 * instead of merely ignored, so no later fallback path can ever pick them up again:
 * expired rows (a ring past its 30s restore window or an accepted row past 12h), rows whose
 * callId is already terminal in the ended-call blocklist, and rows that do not parse at all
 * once they claim the current version.
 */
export function readCallRehydrationSnapshot(
  storage: StorageLike | null = typeof window !== "undefined" ? window.sessionStorage : null,
  nowMs = Date.now(),
  ledgerStorages?: (StorageLike | null)[],
): CallRehydrationSnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CALL_REHYDRATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = asCallRehydrationSnapshot(JSON.parse(raw));
    if (!parsed) return null;
    if (isEndedCallId(parsed.callId, ledgerStorages)) {
      removeStoredSnapshot(storage);
      return null;
    }
    const fresh = freshCallRehydrationSnapshot(parsed, nowMs);
    if (!fresh) {
      removeStoredSnapshot(storage);
      return null;
    }
    return fresh;
  } catch {
    return null;
  }
}

export function writeCallRehydrationSnapshot(
  snapshot: CallRehydrationSnapshot,
  storage: StorageLike | null = typeof window !== "undefined" ? window.sessionStorage : null,
): void {
  if (!storage?.setItem) return;
  try {
    storage.setItem(CALL_REHYDRATION_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Session storage can be unavailable in hardened browser modes.
  }
}

export function clearCallRehydrationSnapshot(
  storage: StorageLike | null = typeof window !== "undefined" ? window.sessionStorage : null,
): void {
  if (!storage?.removeItem) return;
  try {
    storage.removeItem(CALL_REHYDRATION_STORAGE_KEY);
  } catch {
    // Session storage can be unavailable in hardened browser modes.
  }
}

/** Raw existence probe for the reconciliation wipe: true when any snapshot row is stored at all. */
export function hasStoredRehydrationSnapshot(
  storage: StorageLike | null = typeof window !== "undefined" ? window.sessionStorage : null,
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(CALL_REHYDRATION_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}
