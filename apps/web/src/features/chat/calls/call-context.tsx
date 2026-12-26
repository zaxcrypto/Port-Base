"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "@/components/dynamic-island-toast";
import {
  getActiveUserId,
  getCallsEnabled,
  onActiveUserChange,
  onCallsEnabledChange,
} from "@/lib/active-user";
import { isExactAppLockExemptPath } from "@/lib/app-lock-state";
import { callSignalAad, decryptCallSignal, encryptCallSignal, type CallSignalPayload } from "@/lib/chat-crypto";
import {
  BridgeOwnerController,
  MAX_OWNER_REQUERIES,
  canAttemptCalleeAccept,
  canEnforceAutomaticEnd,
  claimAndRecheckWebLease,
} from "./call-owner-state";
import { isPinnedExtensionOrigin } from "@/lib/fazer-extension-ids";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { appLockBlocksLiveReads, subscribeToNotificationEvents } from "@/lib/use-live-wallet";
import { isAuthLatched } from "@/lib/auth-latch";
import { extensionFetch } from "@/lib/extension-bridge";
import { useChat } from "../chat-context";
import {
  computeCallPollBackoffMs,
  isMonotonicCallTransition,
  postCallSyncEvent,
  subscribeCallSyncEvent,
} from "./call-sync-guard";
import {
  CallEngine,
  HANDSHAKE_TIMEOUT_MS,
  acquireMicrophone,
  callErrorMessage,
  callFailureDetail,
  callMediaInstructions,
  callMediaNotice,
  coalesceRequests,
  executeCalleeAccept,
  getIceServers,
  prewarmIceServers,
  type CallFailureDetail,
  type CallQuality,
} from "./call-engine";
import { routeCallAudio, resetCallAudio, supportsAudioOutputSwitch } from "./call-audio-route";
import { SignalFallbackScheduler, classifySignalResponse, type SignalReadOutcome } from "./call-signal-scheduler";
import {
  CALL_REHYDRATION_EVENT,
  CALL_REHYDRATION_SESSION_KEY,
  HANDSHAKE_SIGNAL_FALLBACK_MS,
  RECONNECT_SIGNAL_FALLBACK_MS,
  RING_LEDGER_FALLBACK_MS,
  clearCallRehydrationSnapshot,
  hasStoredRehydrationSnapshot,
  readCallRehydrationSnapshot,
  shouldPollActiveCallLedger,
  writeCallRehydrationSnapshot,
  type CallRehydrationSnapshot,
} from "./call-rehydration";
import { noteEndedCallId } from "./call-ended-ledger";
import { CallTone } from "./call-tones";
import { CALL_MIC_PERMISSION_CHANNEL } from "./call-mic-permission";
import { isUuid } from "@/lib/uuid";
import {
  asExtensionCallAction,
  CALL_MAX_DURATION_SEC,
  callElapsedSec,
  isCallDurationExceeded,
  isCallEndingSoon,
  ringTimeoutRemainingMs,
  callIslandSnapshot,
  callStage as resolveCallStage,
  clockOffsetMs,
  hasRealCallPeerIdentity,
  incomingCallFromEvent,
  type CallStage,
} from "./call-log";

/**
 * Owns one live 1:1 call: signalling over /api/chat/calls/*, the WebRTC engine, ring tones and
 * the UI state the sheets render. SDP only ever travels as ciphertext the provider unwraps here;
 * the server sees opaque envelopes.
 */

export type CallPhase = "idle" | "outgoing" | "incoming" | "connecting" | "active";

export interface ActiveCallPeer {
  id: string;
  name: string;
  handle: string;
  avatar: string;
  publicKeys?: Record<number, JsonWebKey>;
  activeKeyVersion?: number | null;
}

export interface LiveCall {
  connectedAt?: string | null;
  id: string;
  conversationId: string;
  status: "ringing" | "accepted";
  callerId: string;
  calleeId: string;
  callerKeyVersion: number;
  calleeKeyVersion: number;
  /** Server ring creation time, present on current call DTOs and used for the hard 45s ring TTL. */
  createdAt?: string;
}

/** What the island shows after a call ends (declined/no answer/ended/busy/error). */
export interface CallOutcome {
  status: "ended" | "declined" | "missed" | "cancelled" | "failed" | "busy";
  detail?: string | null;
  durationSec: number | null;
  peerName: string;
  isOutgoing: boolean;
  /** Caller can redial on declined/missed/busy. */
  canCallAgain: boolean;
  conversationId?: string;
}

interface CallContextType {
  phase: CallPhase;
  call: LiveCall | null;
  peer: ActiveCallPeer | null;
  remoteStream: MediaStream | null;
  muted: boolean;
  speakerOn: boolean;
  speakerSupported: boolean;
  quality: CallQuality | null;
  reconnecting: boolean;
  expanded: boolean;
  setExpanded: (v: boolean) => void;
  /** Callee's device acknowledged the ring banner, caller flips Waiting… to Ringing…. */
  ringAcked: boolean;
  /** Verified status rung (requesting → waiting → ringing → key exchange → connecting → live). */
  callStage: CallStage | null;
  startedAtSec: number;
  outcome: CallOutcome | null;
  /** Permission/media warning shown inside the island while a call can still proceed. */
  mediaNotice: string | null;
  /** A call flow hit locked chat keys; the island renders the PIN wizard in place, no /chat redirect. */
  e2eeUnlockMode: "unlock" | "setup" | null;
  dismissE2eeUnlock: (cancelled?: boolean) => void;
  /** Remote speech energy for the waveform meter (null when the engine is not up). */
  readAudioLevel: () => Promise<number | null>;
  dismissOutcome: () => void;
  callAgain: () => void;
  startCall: (conversationId: string) => Promise<void>;
  acceptCall: () => Promise<void>;
  declineCall: () => Promise<void>;
  endCall: (reason?: "timeout" | "hangup" | "failed", detail?: CallFailureDetail) => Promise<void>;
  toggleMute: () => void;
  toggleSpeaker: () => void;
}

const CallContext = createContext<CallContextType | null>(null);

/**
 * Asks sw.js to close the call's OS push notification right away, so it never lingers after
 * the user accepts, declines, or hangs up on any surface. Best-effort: closing an already
 * closed (or never shown) notification is a no-op.
 */
function dismissCallOsNotification(callId: string): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const message = { type: "CALL_DISMISS_NOTIFICATION", callId };
  try {
    navigator.serviceWorker.controller?.postMessage(message);
    void navigator.serviceWorker.ready
      .then((registration) => registration.active?.postMessage(message))
      .catch(() => {});
  } catch {
    // Push dismissal is best-effort and never blocks the call flow.
  }
}


function isMicPermissionError(error: unknown): boolean {
  const name = error instanceof Error ? error.name : "";
  return name === "NotAllowedError" || name === "SecurityError";
}

async function microphonePermissionStatus(): Promise<PermissionStatus | null> {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) return null;
  try {
    return await navigator.permissions.query({ name: "microphone" as PermissionName });
  } catch {
    return null;
  }
}

function snapshotForCall(args: {
  call: LiveCall;
  peer: ActiveCallPeer;
  phase: CallPhase;
  currentUserId: string;
  connectedAtMs: number | null;
  acceptWanted: boolean;
  micAccessNeeded: boolean;
}): CallRehydrationSnapshot | null {
  const { call, peer, phase, currentUserId, connectedAtMs, acceptWanted, micAccessNeeded } = args;
  if (phase !== "incoming" && phase !== "outgoing" && phase !== "connecting" && phase !== "active") return null;
  const direction = call.callerId === currentUserId ? "outgoing" : "incoming";
  // Never persist an incoming ring that lacks a real peer identity: the snapshot is mirrored into
  // extension session storage, and that exact shape resurrects as the "Fazer user" ghost pill.
  // The in-app island keeps ringing regardless, and the block is not keyed by callId, so the
  // moment the peer's real handle arrives the very next state update persists normally.
  if (direction === "incoming" && phase === "incoming" && !hasRealCallPeerIdentity(peer.handle, peer.name)) {
    return null;
  }
  return {
    version: 1,
    callId: call.id,
    peerHandle: peer.handle,
    direction,
    phase,
    startedAt: connectedAtMs,
    updatedAt: Date.now(),
    acceptWanted,
    micAccessNeeded,
    call: { ...call },
    peer: {
      id: peer.id,
      name: peer.name,
      handle: peer.handle,
      avatar: peer.avatar,
      activeKeyVersion: peer.activeKeyVersion ?? null,
    },
  };
}

function publishCallRehydration(snapshot: CallRehydrationSnapshot | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(CALL_REHYDRATION_EVENT, {
      detail: { key: CALL_REHYDRATION_SESSION_KEY, snapshot },
    }),
  );
}

function publishExtensionCallState(detail: ReturnType<typeof callIslandSnapshot>): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("fazer:call-state", { detail }));
}

const EXTENSION_CALL_OWNER_STORAGE_KEY = "fazer.call.extensionOwner.v1";

/**
 * In-memory authoritative offscreen owner callId relayed from the extension Side Panel parent
 * frame via validated postMessage (`fazer/call-owner/state`). Needed because the iframe's
 * partitioned localStorage never receives fazer-sync.js broadcasts.
 */
const bridgeOwnerController = new BridgeOwnerController();

export function setBridgeOwnedCallIdForTests(callId: string | null): void {
  bridgeOwnerController.setOwnedForTest(callId);
}

/**
 * The extension-owned callee peer connection marker mirrored by fazer-sync (top-level tabs) or
 * the trusted extension parent frame (Side Panel iframe). When present for this call, this web
 * surface must render state only and never create a second answering RTCPeerConnection.
 */
function extensionOwnedCallId(): string | null {
  if (typeof window === "undefined") return null;
  const bridgeId = bridgeOwnerController.ownedCallId();
  if (bridgeId && isUuid(bridgeId)) return bridgeId;
  try {
    const value = window.localStorage.getItem(EXTENSION_CALL_OWNER_STORAGE_KEY);
    return value && isUuid(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * True for ANY route rendered inside the extension's Side Panel iframe (including /wallet,
 * /send, /swap, /vaults, /settings, /chat after client-side navigation), as well as /panel.
 * Top-level Fazer tabs have `window.parent === window`, so they continue owning media normally.
 */
export function isWalletPanel(): boolean {
  if (typeof window === "undefined") return false;
  if (/^\/panel(?:\/|$)/.test(window.location.pathname)) return true;
  if (window.parent === window) return false;
  return isPinnedExtensionOrigin(window.location.ancestorOrigins?.[0]);
}

const WEB_CALL_OWNER_PREFIX = "fazer.call.webOwner.v1:";
const WEB_CALL_OWNER_TTL_MS = 45_000;
const webCallOwnerId =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}`;
/** Held Web Lock release callbacks, keyed by call id. Keeping the lock open for the whole call
 * makes ownership survive hidden-tab timer throttling and disappear automatically on a crash. */
const webOwnerLockReleases = new Map<string, () => void>();
const webOwnerHeldLockCallIds = new Set<string>();

interface WebCallOwnerRecord {
  ownerId: string;
  at: number;
}

function webCallOwnerKey(callId: string): string {
  return `${WEB_CALL_OWNER_PREFIX}${callId}`;
}

function readWebCallOwner(callId: string): WebCallOwnerRecord | null {
  try {
    const raw = window.localStorage.getItem(webCallOwnerKey(callId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WebCallOwnerRecord>;
    if (typeof parsed.ownerId !== "string" || typeof parsed.at !== "number") return null;
    const heldByThisTab = parsed.ownerId === webCallOwnerId && webOwnerHeldLockCallIds.has(callId);
    if (!heldByThisTab && Date.now() - parsed.at > WEB_CALL_OWNER_TTL_MS) return null;
    return { ownerId: parsed.ownerId, at: parsed.at };
  } catch {
    return null;
  }
}

/**
 * Atomically elects one web tab as the answering callee for this call. When Web Locks exist the
 * winner keeps the lock open for the whole peer connection, so hidden-tab timer throttling cannot
 * accidentally expire ownership and a crashed tab releases it immediately. localStorage remains
 * the visible record and the expiry fallback for browsers without Web Locks.
 */
async function claimWebCallOwner(callId: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const writeOwnerRecord = (force = false): boolean => {
    const existing = readWebCallOwner(callId);
    if (!force && existing && existing.ownerId !== webCallOwnerId) return false;
    try {
      window.localStorage.setItem(
        webCallOwnerKey(callId),
        JSON.stringify({ ownerId: webCallOwnerId, at: Date.now() } satisfies WebCallOwnerRecord),
      );
      return true;
    } catch {
      return false;
    }
  };
  if (readWebCallOwner(callId)?.ownerId === webCallOwnerId) return true;
  const locks = navigator.locks;
  if (!locks?.request) return writeOwnerRecord();

  let resolveAcquired: ((claimed: boolean) => void) | null = null;
  let settled = false;
  const settle = (claimed: boolean) => {
    if (settled) return;
    settled = true;
    resolveAcquired?.(claimed);
  };
  const acquired = new Promise<boolean>((resolve) => {
    resolveAcquired = resolve;
  });
  void locks
    .request(`fazer-call-owner:${callId}`, { mode: "exclusive", ifAvailable: true }, async (lock) => {
      // Lock acquisition is authoritative: a crashed owner's localStorage row may still be fresh,
      // but its lock is gone, so the next tab must be able to take over immediately rather than
      // waiting for the no-Web-Locks expiry fallback.
      if (!lock || !writeOwnerRecord(true)) {
        settle(false);
        return;
      }
      webOwnerHeldLockCallIds.add(callId);
      await new Promise<void>((resolveRelease) => {
        webOwnerLockReleases.set(callId, () => {
          webOwnerLockReleases.delete(callId);
          webOwnerHeldLockCallIds.delete(callId);
          resolveRelease();
        });
        settle(true);
      });
    })
    .catch(() => settle(false));
  return acquired;
}

function isThisTabWebCallOwner(callId: string): boolean {
  if (typeof window === "undefined") return false;
  return readWebCallOwner(callId)?.ownerId === webCallOwnerId;
}

function refreshWebCallOwner(callId: string): void {
  if (typeof window === "undefined") return;
  try {
    const existing = readWebCallOwner(callId);
    if (existing?.ownerId !== webCallOwnerId) return;
    window.localStorage.setItem(
      webCallOwnerKey(callId),
      JSON.stringify({ ownerId: webCallOwnerId, at: Date.now() } satisfies WebCallOwnerRecord),
    );
  } catch {
    // Ownership expiry is the safe fallback when storage is unavailable.
  }
}

function releaseWebCallOwner(callId: string): void {
  if (typeof window === "undefined") return;
  try {
    const existing = readWebCallOwner(callId);
    if (existing?.ownerId === webCallOwnerId) window.localStorage.removeItem(webCallOwnerKey(callId));
  } catch {
    // Owner cleanup is best-effort; the timestamp bounds any orphaned record.
  }
  // Always close the held lock as well: localStorage may already be absent or expired, while
  // the Web Lock is the authoritative cross-tab ownership primitive.
  webOwnerLockReleases.get(callId)?.();
}

interface SignalRow {
  id: number;
  callId: string;
  fromUserId: string;
  kind: "offer" | "answer" | "ice" | "renegotiate";
  ciphertext: string;
  iv: string;
}

export function CallProvider({ children }: { children: React.ReactNode }) {
  const {
    currentUserId: chatUserId,
    e2eeStatus,
    myKeyVersion,
    conversations,
    settings,
    getConversationCryptoKey,
    subscribeChatEvents,
    activeConversationId,
    callsEnabled: chatCallsEnabled,
  } = useChat();
  const activeSessionUserId = useSyncExternalStore(onActiveUserChange, getActiveUserId, () => null);
  const sessionCallsEnabled = useSyncExternalStore(onCallsEnabledChange, getCallsEnabled, () => false);
  const callsAllowed = sessionCallsEnabled || chatCallsEnabled;
  // ChatProvider only bootstraps E2EE (and populates chatUserId) once a chat surface opens, and
  // CallProvider mounts above SessionProvider in Providers. Falling back to the active-user store
  // keeps incoming call sync, push wakeups, and CallIsland live on /wallet before opening /chat.
  const currentUserId = chatUserId ?? activeSessionUserId;
  const onAnotherSite = useOnAnotherSite();

  const [phase, setPhase] = useState<CallPhase>("idle");
  const [call, setCall] = useState<LiveCall | null>(null);
  const [peer, setPeer] = useState<ActiveCallPeer | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [muted, setMuted] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(false);
  const [quality, setQuality] = useState<CallQuality | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [ringAcked, setRingAcked] = useState(false);
  const [dtlsConnected, setDtlsConnected] = useState(false);
  const [connectedAtMs, setConnectedAtMs] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [micAccessNeeded, setMicAccessNeeded] = useState(false);
  const [micAcceptPending, setMicAcceptPending] = useState(false);
  const [micPermissionState, setMicPermissionState] = useState<PermissionState | null>(null);
  const [rehydrationChecked, setRehydrationChecked] = useState(false);
  const [startedAtSec, setStartedAtSec] = useState(0);
  const [e2eeUnlockMode, setE2eeUnlockMode] = useState<"unlock" | "setup" | null>(null);

  const engineRef = useRef<CallEngine | null>(null);
  const [mediaCallId, setMediaCallId] = useState<string | null>(null);
  const signalKeyRef = useRef<CryptoKey | null>(null);
  const lastSignalIdRef = useRef(0);
  const toneRef = useRef<CallTone | null>(null);
  const callRef = useRef<LiveCall | null>(null);
  const peerRef = useRef<ActiveCallPeer | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** Live mirror of speakerOn, engine callbacks read it without closing over state. */
  const speakerOnRef = useRef(false);
  /** Signals produced before the call row/key exist (caller makes the offer while POST is in flight). */
  const pendingSignalsRef = useRef<CallSignalPayload[]>([]);
  /** True while a call is being started optimistically (phase set, callId not yet known). */
  const startingRef = useRef(false);
  /** Server-clock offset (local − server ms), sampled from /connected or the SSE event ts. */
  const clockOffsetRef = useRef(0);
  /** The last live call id, kept after teardown so terminal transitions can close its OS push. */
  const lastCallIdRef = useRef<string | null>(null);
  /** The callId we already POSTed /connected for, idempotent client-side too. */
  const connectedPostedRef = useRef<string | null>(null);
  const warnedCallIdRef = useRef<string | null>(null);
  const cutoffCallIdRef = useRef<string | null>(null);
  const answeringCallIdRef = useRef<string | null>(null);
  const acceptInFlightRef = useRef<string | null>(null);
  const extensionCallErrorRef = useRef<string | null>(null);
  const pendingAutoAcceptCallIdRef = useRef<string | null>(null);
  const autoResumeAttemptedCallIdRef = useRef<string | null>(null);
  const micAutoRetriedCallIdRef = useRef<string | null>(null);
  /** Refreshes this tab's localStorage callee-owner lease for the whole life of its peer connection. */
  const webOwnerHeartbeatRef = useRef<number | null>(null);
  /** True once this page instance has owned a live call, so reload mounts never publish a false null. */
  const hadLiveCallRef = useRef(false);
  /** True once the first authoritative /active sync confirmed no live call and wiped leftovers. */
  const postSyncReconciledRef = useRef(false);
  const phaseRef = useRef<CallPhase>("idle");
  const e2eeStatusRef = useRef(e2eeStatus);
  /** Latest conversations for the SSE handler, without resubscribing on every change. */
  const conversationsRef = useRef(conversations);
  useEffect(() => {
    callRef.current = call;
    peerRef.current = peer;
  }, [call, peer]);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  useEffect(() => {
    e2eeStatusRef.current = e2eeStatus;
  }, [e2eeStatus]);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  const speakerSupported = supportsAudioOutputSwitch();

  const stopTone = useCallback(() => {
    toneRef.current?.stop();
    toneRef.current = null;
  }, []);

  /**
   * Moves the remote-audio element between earpiece (false) and loudspeaker (true).
   * Named sinks first ("communications"/earpiece for voice, speaker for loud), the OS
   * output picker as a last resort, false means nothing could switch on this device.
   */
  const applyAudioOutput = useCallback(
    (speaker: boolean): Promise<boolean> =>
      routeCallAudio(audioRef.current, speaker, {
        enumerate:
          typeof navigator !== "undefined" && navigator.mediaDevices?.enumerateDevices
            ? () => navigator.mediaDevices.enumerateDevices()
            : undefined,
        selectOutput:
          typeof navigator !== "undefined" &&
          "selectAudioOutput" in (navigator.mediaDevices ?? {})
            ? () =>
                (navigator.mediaDevices as MediaDevices & {
                  selectAudioOutput: () => Promise<MediaDeviceInfo>;
                }).selectAudioOutput()
            : undefined,
      }),
    [],
  );

  /** Remote speech energy for the island waveform, inbound-rtp stats, no AudioContext. */
  const readAudioLevel = useCallback(
    () => engineRef.current?.getRemoteAudioLevel() ?? Promise.resolve(null),
    [],
  );

  /** Records the terminal outcome so the island can flash it before hiding. */
  const recordOutcome = useCallback(
    (o: CallOutcome) => {
      setOutcome(o);
    },
    [],
  );

  const stopWebOwnerHeartbeat = useCallback(() => {
    if (webOwnerHeartbeatRef.current !== null) {
      clearInterval(webOwnerHeartbeatRef.current);
      webOwnerHeartbeatRef.current = null;
    }
  }, []);

  const startWebOwnerHeartbeat = useCallback(
    (callId: string) => {
      stopWebOwnerHeartbeat();
      refreshWebCallOwner(callId);
      webOwnerHeartbeatRef.current = window.setInterval(() => refreshWebCallOwner(callId), 10_000);
    },
    [stopWebOwnerHeartbeat],
  );

  const teardown = useCallback(() => {
    // Every terminal path funnels through here: ledger the callId before state is dropped so a
    // stale snapshot can never resurrect this call after a reload, even minutes later.
    const terminalCallId = callRef.current?.id ?? null;
    stopWebOwnerHeartbeat();
    if (terminalCallId) {
      noteEndedCallId(terminalCallId);
      dismissCallOsNotification(terminalCallId);
      releaseWebCallOwner(terminalCallId);
      postCallSyncEvent({ callId: terminalCallId, phase: "ended", updatedAt: Date.now() });
    }
    clearCallRehydrationSnapshot();
    publishCallRehydration(null);
    publishExtensionCallState(null);
    stopTone();
    void engineRef.current?.dispose();
    engineRef.current = null;
    setMediaCallId(null);
    signalKeyRef.current = null;
    lastSignalIdRef.current = 0;
    pendingSignalsRef.current = [];
    startingRef.current = false;
    setCall(null);
    setPeer(null);
    callRef.current = null;
    peerRef.current = null;
    setRemoteStream(null);
    phaseRef.current = "idle";
    setPhase("idle");
    setMuted(false);
    speakerOnRef.current = false;
    setSpeakerOn(false);
    setQuality(null);
    setReconnecting(false);
    setExpanded(false);
    setRingAcked(false);
    setDtlsConnected(false);
    setConnectedAtMs(null);
    clockOffsetRef.current = 0;
    connectedPostedRef.current = null;
    warnedCallIdRef.current = null;
    cutoffCallIdRef.current = null;
    answeringCallIdRef.current = null;
    acceptInFlightRef.current = null;
    extensionCallErrorRef.current = null;
    pendingAutoAcceptCallIdRef.current = null;
    setE2eeUnlockMode(null);
    autoResumeAttemptedCallIdRef.current = null;
    micAutoRetriedCallIdRef.current = null;
    setMediaNotice(null);
    setMicAccessNeeded(false);
    setMicAcceptPending(false);
    setStartedAtSec(0);
    // Release the remote element and its sink so the next call starts on the earpiece.
    const audio = audioRef.current;
    if (audio) {
      audio.srcObject = null;
      void resetCallAudio(audio);
    }
  }, [stopTone, stopWebOwnerHeartbeat]);

  /** Encrypts + POSTs one signal for the live call. Engine callback; queues while callId/key are pending. */
  const sendSignal = useCallback((payload: CallSignalPayload) => {
    const live = callRef.current;
    const key = signalKeyRef.current;
    const uid = currentUserId;
    if (!live || !key || !uid) {
      if (startingRef.current && pendingSignalsRef.current.length < 64) {
        pendingSignalsRef.current.push(payload);
      }
      return;
    }
    void (async () => {
      const { ciphertext, iv } = await encryptCallSignal(key, payload, callSignalAad(live.id, payload.type, uid));
      await fetch(`/api/chat/calls/${live.id}/signal`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: payload.type, ciphertext, iv }),
      }).catch(() => undefined);
    })();
  }, [currentUserId]);

  /** Sends every signal queued before the call row/key existed (early offer, early candidates). */
  const flushPendingSignals = useCallback(() => {
    const queued = pendingSignalsRef.current.splice(0);
    for (const payload of queued) sendSignal(payload);
  }, [sendSignal]);

  /** Fire-and-forget POST with keepalive and a single retry, used on instant-collapse paths. */
  const postWithRetry = useCallback((url: string, body?: Record<string, unknown>) => {
    const attempt = () =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        keepalive: true,
      });
    void attempt()
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      })
      .catch(() => attempt().catch(() => undefined));
  }, []);

  const endRemote = useCallback(
    async (reason?: "timeout" | "hangup" | "failed", detail?: CallFailureDetail) => {
      const live = callRef.current;
      const currentPeer = peerRef.current;
      if (live) {
        // Instant collapse: teardown first, the (idempotent) end request rides in the background.
        const isOutgoing = live.callerId === currentUserId;
        const status: CallOutcome["status"] =
          reason === "timeout" ? (live.status === "accepted" ? "ended" : "missed") : reason === "failed" ? "failed" : live.status === "accepted" ? "ended" : isOutgoing ? "cancelled" : "declined";
        recordOutcome({
          status,
          detail: detail ?? null,
          durationSec: live.status === "accepted" ? startedAtSec : null,
          peerName: currentPeer?.name ?? "Fazer user",
          isOutgoing,
          canCallAgain: isOutgoing && (status === "missed" || status === "declined"),
          conversationId: live.conversationId,
        });
        // Instant hangup: the peer sees {"t":"bye"} on the ctl channel in one RTT,
        // teardown happens locally right away, the end request rides in the background.
        engineRef.current?.sendBye();
        teardown();
        postWithRetry(`/api/chat/calls/${live.id}/end`, { reason, detail });
        return;
      }
      teardown();
    },
    [currentUserId, postWithRetry, recordOutcome, startedAtSec, teardown],
  );

  /** Pulls all signals addressed to me after the last seen id, decrypts, feeds the engine. */
  const pollSignals = useCallback(async (): Promise<SignalReadOutcome> => {
    const live = callRef.current;
    const key = signalKeyRef.current;
    const engine = engineRef.current;
    if (!live || !key || !engine) return { ok: true };
    const callId = live.id;
    const res = await fetch(`/api/chat/calls/${callId}/signals?after=${lastSignalIdRef.current}`, {
      cache: "no-store",
    }).catch(() => null);
    if (callRef.current?.id !== callId || engineRef.current !== engine) return { ok: true };
    if (!res?.ok) return classifySignalResponse(res);
    const body = (await res.json().catch(() => null)) as { signals?: SignalRow[] } | null;
    if (callRef.current?.id !== callId || engineRef.current !== engine) return { ok: true };
    if (!body || !Array.isArray(body.signals)) return { ok: false };
    const { signals } = body;
    const decoded: { kind: SignalRow["kind"]; payload: CallSignalPayload }[] = [];
    for (const signal of signals) {
      if (callRef.current?.id !== callId || engineRef.current !== engine) return { ok: true };
      lastSignalIdRef.current = Math.max(lastSignalIdRef.current, signal.id);
      if (signal.fromUserId === currentUserId) continue;
      try {
        const payload = await decryptCallSignal(
          key,
          signal.ciphertext,
          signal.iv,
          callSignalAad(signal.callId, signal.kind, signal.fromUserId),
        );
        if (callRef.current?.id !== callId || engineRef.current !== engine) return { ok: true };
        decoded.push({ kind: signal.kind, payload });
      } catch (error) {
        if (callRef.current?.id !== callId || engineRef.current !== engine) return { ok: true };
        // Undecryptable signals are dropped; a broken offer means the call can never connect.
        console.warn("call signal failed", error instanceof Error ? `${error.name}: ${error.message}` : error);
        if (signal.kind === "offer" || signal.kind === "renegotiate") {
          await endRemote("failed", "signal");
          return { ok: true };
        }
      }
    }
    let latestOfferIdx = -1;
    for (let i = 0; i < decoded.length; i++) {
      const p = decoded[i]!.payload;
      if ((p.type === "offer" || p.type === "renegotiate") && p.sdp) {
        latestOfferIdx = i;
      }
    }
    for (let i = 0; i < decoded.length; i++) {
      if (callRef.current?.id !== callId || engineRef.current !== engine) return { ok: true };
      const { payload } = decoded[i]!;
      if ((payload.type === "offer" || payload.type === "renegotiate") && payload.sdp && i < latestOfferIdx) {
        continue;
      }
      await engine.applyRemote(payload).catch((error) => {
        console.warn("call applyRemote failed", error instanceof Error ? `${error.name}: ${error.message}` : error);
      });
    }
    return { ok: true };
  }, [currentUserId, endRemote]);

  /** Builds the engine for the live call, wires callbacks, connects media, returns it. */
  const bootEngine = useCallback(
    async (role: "caller" | "callee", mic?: MediaStream, ice?: RTCIceServer[]): Promise<CallEngine> => {
      const iceServers =
        ice ??
        (await getIceServers().catch(() => {
          throw new Error("ICE_UNAVAILABLE");
        }));
      const engine = new CallEngine(role, iceServers, {
        sendSignal,
        onRemoteStream: (stream) => {
          setRemoteStream(stream);
          audioRef.current?.play().catch(() => undefined);
          // Re-bind the current route on every fresh stream: earpiece at call start
          // (speakerOn is false), or the user's speaker pick again if an ICE restart
          // replaced the stream mid-call.
          void applyAudioOutput(speakerOnRef.current);
        },
        onConnected: () => {
          stopTone();
          setPhase("active");
          setReconnecting(false);
          // Stamp connected_at server-side (first writer wins) so both timers run off
          // the same instant; the UI keeps "Connecting…" until that stamp arrives.
          const liveId = callRef.current?.id;
          if (liveId && connectedPostedRef.current !== liveId) {
            connectedPostedRef.current = liveId;
            void fetch(`/api/chat/calls/${liveId}/connected`, { method: "POST" })
              .then(async (res) => {
                if (!res.ok) return;
                const data = (await res.json()) as { connectedAt: string | null; serverNow?: string };
                if (data.connectedAt) {
                  if (data.serverNow) clockOffsetRef.current = clockOffsetMs(data.serverNow, Date.now());
                  setConnectedAtMs(Date.parse(data.connectedAt));
                }
              })
              .catch(() => undefined);
          }
        },
        onSetupStage: () => setDtlsConnected(true),
        onEnded: (reason, detail) => void endRemote(reason, detail),
        onQuality: setQuality,
        onReconnecting: setReconnecting,
      });
      if (engineRef.current) {
        void engineRef.current.dispose();
        engineRef.current = null;
      }
      engineRef.current = engine;
      setMediaCallId(callRef.current?.id ?? null);
      await engine.connect(mic);
      return engine;
    },
    [applyAudioOutput, endRemote, sendSignal, stopTone],
  );

  /** Shared E2EE key for the call's signals, chat-context caches it per (conversation, versions). */
  const deriveSignalKey = useCallback(
    async (
      conversationId: string,
      peerId: string,
      peerKeys: Record<number, JsonWebKey> | undefined,
      myVer: number,
      peerVer: number,
    ): Promise<CryptoKey | null> => {
      if (!currentUserId) return null;
      return getConversationCryptoKey(conversationId, peerId, peerKeys, myVer, peerVer);
    },
    [currentUserId, getConversationCryptoKey],
  );

  const failStart = useCallback(
    (peerName: string, detail: CallFailureDetail, conversationId?: string, msg?: string) => {
      recordOutcome({
        status: "failed",
        detail: detail === "mic" ? "mic" : null,
        durationSec: null,
        peerName,
        isOutgoing: true,
        canCallAgain: false,
        conversationId,
      });
      if (msg) toast.error(msg);
      teardown();
    },
    [recordOutcome, teardown],
  );

  const dismissOutcome = useCallback(() => setOutcome(null), []);
  const dismissE2eeUnlock = useCallback((cancelled = false) => {
    if (cancelled) pendingAutoAcceptCallIdRef.current = null;
    setE2eeUnlockMode(null);
  }, []);

  /** Locked chat keys pause a call behind the inline PIN wizard instead of a /chat redirect. */
  const requestE2eeUnlock = useCallback(() => {
    setE2eeUnlockMode(e2eeStatusRef.current === "needs_setup" ? "setup" : "unlock");
  }, []);

  const startCall = useCallback(
    async (conversationId: string) => {
      if (callRef.current || startingRef.current) return;
      if (onAnotherSite) {
        toast.error("Calls work on Fazer site");
        return;
      }
      if (e2eeStatus !== "ready" || !myKeyVersion) {
        // The Chat PIN sheet opens right here over the current page, never via /chat.
        if (e2eeStatus === "needs_unlock" || e2eeStatus === "needs_setup") {
          requestE2eeUnlock();
        }
        toast.error("Unlock chat to call");
        return;
      }
      const conv = conversations.find((c) => c.id === conversationId);
      const friend = conv?.friend;
      const calleeVersion = friend?.activeKeyVersion;
      if (!conv || !friend || !calleeVersion || !friend.publicKeys) {
        toast.error("Unlock chat to call");
        return;
      }
      const peerId = friend.userId ?? friend.id;
      const peerInfo: ActiveCallPeer = {
        id: peerId,
        name: friend.name,
        handle: friend.handle,
        avatar: friend.avatar,
        publicKeys: friend.publicKeys,
        activeKeyVersion: friend.activeKeyVersion,
      };

      // Optimistic island: "Calling…" renders this frame, before any await.
      startingRef.current = true;
      setPeer(peerInfo);
      peerRef.current = peerInfo;
      setPhase("outgoing");

      // Ask for the mic inside the user's click gesture BEFORE creating a call row. A denied
      // permission must stop here with a clear warning, never ring the peer and then "fail".
      const iceP = getIceServers().catch(() => {
        throw new Error("ICE_UNAVAILABLE");
      });
      const keyP = deriveSignalKey(conversationId, peerId, friend.publicKeys, myKeyVersion, calleeVersion);
      const micResult = await acquireMicrophone().then(
        (stream) => ({ stream, error: null as unknown | null }),
        (error: unknown) => ({ stream: null, error }),
      );
      if (micResult.error || !micResult.stream) {
        const notice = callMediaNotice(micResult.error);
        console.warn("call mic failed", micResult.error instanceof Error ? `${micResult.error.name}: ${micResult.error.message}` : micResult.error);
        setMediaNotice(notice);
        toast.error(notice, { description: callMediaInstructions(micResult.error), duration: 10_000 });
        recordOutcome({
          status: "failed",
          detail: "mic",
          durationSec: null,
          peerName: friend.name,
          isOutgoing: true,
          canCallAgain: false,
          conversationId,
        });
        teardown();
        return;
      }
      const mic = micResult.stream;
      const stopMic = () => mic.getTracks().forEach((track) => track.stop());
      // The user may have hung up while the permission prompt was still open.
      if (!startingRef.current) {
        stopMic();
        return;
      }
      setMediaNotice(null);

      // Now that audio is usable, create the call while ICE/key setup finishes in parallel.
      const engineP = Promise.all([Promise.resolve(mic), iceP]).then(async ([stream, ice]) => {
        const engine = await bootEngine("caller", stream, ice);
        await engine.makeOffer("offer");
        return engine;
      });
      engineP.catch(() => undefined); // settle handled below
      const res = await fetch("/api/chat/calls", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId, callerKeyVersion: myKeyVersion, calleeKeyVersion: calleeVersion }),
      }).catch(() => null);
      const killEngine = () => void engineP.then((e) => e.dispose()).catch(() => undefined);

      if (!res?.ok) {
        killEngine();
        stopMic();
        const body = (await res?.json().catch(() => null)) as { error?: { code?: string } } | null;
        const code = body?.error?.code;
        if (code === "BUSY") {
          recordOutcome({
            status: "busy",
            detail: null,
            durationSec: null,
            peerName: friend.name,
            isOutgoing: true,
            canCallAgain: true,
            conversationId,
          });
          teardown();
          if (settings.callNotifications !== false) {
            toneRef.current = new CallTone("busy");
            toneRef.current.start();
            setTimeout(() => stopTone(), 2_500);
          }
          return;
        }
        if (code === "CALLS_DISABLED") {
          toast.error("Calls disabled");
          teardown();
          return;
        }
        failStart(friend.name, "unknown", conversationId, "Call failed");
        return;
      }

      const { call: created } = (await res.json()) as { call: LiveCall; calleeOnline?: boolean };
      setCall(created);
      callRef.current = created;
      // ICE setup can finish before the call creation response.
      if (engineRef.current) setMediaCallId(created.id);
      // "Ringing…" comes only from the callee's real device ack (call:delivered).

      const [key, engine] = await Promise.all([keyP, engineP.catch((e: unknown) => e)]);
      // The user may have hung up while setup was still resolving, bail out cleanly.
      if (callRef.current?.id !== created.id) {
        if (engine instanceof CallEngine) void engine.dispose();
        else stopMic();
        return;
      }
      if (!key) {
        killEngine();
        stopMic();
        callRef.current = null;
        // callRef is already cleared for this bail-out, so teardown cannot ledger the id itself.
        noteEndedCallId(created.id);
        toast.error("Unlock chat to call");
        postWithRetry(`/api/chat/calls/${created.id}/end`, { reason: "failed" });
        teardown();
        return;
      }
      if (!(engine instanceof CallEngine)) {
        // ICE or engine boot failed after the call row was created, end it with detail.
        const detail: CallFailureDetail = callFailureDetail(engine);
        console.warn("call boot failed", engine instanceof Error ? `${engine.name}: ${engine.message}` : engine);
        stopMic();
        callRef.current = created;
        await endRemote("failed", detail);
        return;
      }
      signalKeyRef.current = key;
      startingRef.current = false;
      flushPendingSignals();
      if (settings.callNotifications !== false) {
        toneRef.current = new CallTone("ringback");
        toneRef.current.start();
      }
    },
    [bootEngine, conversations, deriveSignalKey, endRemote, e2eeStatus, failStart, flushPendingSignals, myKeyVersion, onAnotherSite, postWithRetry, recordOutcome, requestE2eeUnlock, settings.callNotifications, stopTone, teardown],
  );

  const callAgain = useCallback(() => {
    const target = outcome?.conversationId;
    setOutcome(null);
    if (target) void startCall(target);
  }, [outcome, startCall]);

  const acceptCall = useCallback(async () => {
    const live = callRef.current;
    const currentPeer = peerRef.current;
    if (!live || !currentPeer) return;
    if (acceptInFlightRef.current === live.id || engineRef.current) return;
    // Single-owner invariant: an offscreen extension document that already answered this call
    // owns the only callee RTCPeerConnection. A later Fazer tab or framed Side Panel awaiting
    // the initial bridge owner lookup must never claim a competing web lease.
    const canAccept = () =>
      canAttemptCalleeAccept({
        callId: live.id,
        extensionOwnedId: extensionOwnedCallId(),
        bridgeUnconfirmed: bridgeOwnerController.isUnconfirmed(),
        isPanel: isWalletPanel(),
      });
    const leased = await claimAndRecheckWebLease({
      callId: live.id,
      claim: claimWebCallOwner,
      release: (id) => {
        stopWebOwnerHeartbeat();
        releaseWebCallOwner(id);
      },
      canAccept,
    });
    if (!leased) return;
    // The visible lease must outlive a slow mic prompt and the whole connected call. The held
    // Web Lock is authoritative; this heartbeat covers browsers without Web Locks and keeps the
    // localStorage diagnostic record fresh for other tabs.
    startWebOwnerHeartbeat(live.id);

    acceptInFlightRef.current = live.id;
    extensionCallErrorRef.current = null;
    stopTone();
    setPhase("connecting");

    try {
      const acceptResult = await executeCalleeAccept<LiveCall>({
        acquireMic: acquireMicrophone,
        isStillLive: () => callRef.current?.id === live.id && extensionOwnedCallId() !== live.id,
        deriveKey: async () => {
          let activePeer = peerRef.current ?? currentPeer;
          if (!activePeer.publicKeys?.[live.callerKeyVersion]) {
            const activeRes = await extensionFetch("/api/chat/calls/active", { cache: "no-store" }).catch(() => null);
            if (activeRes?.ok) {
              const json = (await activeRes.json()) as { call: LiveCall | null; peer: ActiveCallPeer | null };
              if (!json.call || json.call.id !== live.id) {
                teardown();
                return null;
              }
              if (json.peer) {
                activePeer = json.peer;
                peerRef.current = json.peer;
                setPeer(json.peer);
              }
            }
          }
          return deriveSignalKey(
            live.conversationId,
            activePeer.id,
            activePeer.publicKeys,
            live.calleeKeyVersion,
            live.callerKeyVersion,
          );
        },
        postAccept: async () => {
          const res = await fetch(`/api/chat/calls/${live.id}/accept`, { method: "POST" }).catch(() => null);
          if (!res?.ok) return { ok: false };
          const data = (await res.json()) as { call: LiveCall };
          return { ok: true, call: data.call };
        },
      });

      if (acceptResult.status === "stale" || callRef.current?.id !== live.id) {
        // A loser in the web/offscreen ownership race must not keep its 45s local owner record:
        // that record exists only while this tab is genuinely preparing or holding the peer.
        stopWebOwnerHeartbeat();
        releaseWebCallOwner(live.id);
        return;
      }

      if (acceptResult.status === "mic_error") {
        stopWebOwnerHeartbeat();
        releaseWebCallOwner(live.id);
        const notice = callMediaNotice(acceptResult.error);
        console.warn(
          "call mic failed",
          acceptResult.error instanceof Error
            ? `${acceptResult.error.name}: ${acceptResult.error.message}`
            : acceptResult.error,
        );
        setMediaNotice(notice);
        extensionCallErrorRef.current = "Microphone permission required";
        setMicAccessNeeded(isMicPermissionError(acceptResult.error));
        setMicAcceptPending(true);
        toast.error(notice, { description: callMediaInstructions(acceptResult.error), duration: 10_000 });
        // A still-ringing call goes back to its incoming controls so the user can retry. An
        // already accepted post-reload call stays in connecting mode with the warning and its
        // End control; putting it back on Accept/Decline would misrepresent the server state.
        setPhase(live.status === "ringing" ? "incoming" : "connecting");
        publishExtensionCallState(
          callIslandSnapshot({
            phase: live.status === "ringing" ? "incoming" : "connecting",
            call: live,
            peer: currentPeer,
            connectedAtMs,
            muted,
            reconnecting,
            micNeeded: isMicPermissionError(acceptResult.error),
            errorLabel: "Microphone permission required",
          }),
        );
        if (live.status === "ringing" && settings.callNotifications !== false) {
          toneRef.current = new CallTone("ring");
          toneRef.current.start();
        }
        return;
      }

      if (acceptResult.status === "key_missing") {
        stopWebOwnerHeartbeat();
        releaseWebCallOwner(live.id);
        // Call was never flipped on the server if still ringing; remember to auto-accept once E2EE unlocks.
        // The Chat PIN sheet renders inline where the user already is - never a /chat redirect.
        if (callRef.current?.id === live.id) {
          setMicAcceptPending(false);
          if (e2eeStatusRef.current === "ready") {
            // A missing peer key cannot be repaired by asking for our PIN.
            pendingAutoAcceptCallIdRef.current = null;
            extensionCallErrorRef.current = "Call key unavailable";
            setPhase(live.status === "ringing" ? "incoming" : "connecting");
            toast.error("Call key unavailable. Try again.");
            return;
          }
          pendingAutoAcceptCallIdRef.current = live.id;
          extensionCallErrorRef.current = "Unlock chat to answer";
          toast.error("Unlock chat to answer this call");
          requestE2eeUnlock();
          setPhase(live.status === "ringing" ? "incoming" : "connecting");
          publishExtensionCallState(
            callIslandSnapshot({
              phase: live.status === "ringing" ? "incoming" : "connecting",
              call: live,
              peer: currentPeer,
              connectedAtMs,
              muted,
              reconnecting,
              micNeeded: micAccessNeeded,
              errorLabel: "Unlock chat to answer",
            }),
          );
        }
        return;
      }

      if (acceptResult.status === "accept_failed" || !acceptResult.call || !acceptResult.key || !acceptResult.mic) {
        setMicAcceptPending(false);
        // A lost response does not prove the server rejected the answer.
        // Leave the call to the active ledger instead of hanging up another owner.
        if (extensionOwnedCallId() === live.id) return;
        setPhase(callRef.current.status === "ringing" ? "incoming" : "connecting");
        toast.error("Could not answer");
        return;
      }

      extensionCallErrorRef.current = null;
      setMediaNotice(null);
      setMicAccessNeeded(false);
      setMicAcceptPending(false);
      pendingAutoAcceptCallIdRef.current = null;
      signalKeyRef.current = acceptResult.key;
      setCall(acceptResult.call);
      callRef.current = acceptResult.call;
      setPhase("connecting");

      try {
        const ice = await getIceServers().catch(() => {
          throw new Error("ICE_UNAVAILABLE");
        });
        if (callRef.current?.id !== live.id || extensionOwnedCallId() === live.id) {
          acceptResult.mic.getTracks().forEach((track) => track.stop());
          return;
        }
        const engine = await bootEngine("callee", acceptResult.mic, ice);
        flushPendingSignals();
        await pollSignals();
        if (callRef.current?.id === live.id && !engine.hasRemoteDescription()) {
          sendSignal({ type: "renegotiate" });
        }
      } catch (error) {
        acceptResult.mic.getTracks().forEach((track) => track.stop());
        if (callRef.current?.id !== live.id || extensionOwnedCallId() === live.id) return;
        console.warn("call boot failed", error instanceof Error ? `${error.name}: ${error.message}` : error);
        await endRemote("failed", callFailureDetail(error));
        toast.error(callErrorMessage(error));
      }
    } finally {
      if (!engineRef.current) {
        stopWebOwnerHeartbeat();
        releaseWebCallOwner(live.id);
      }
      if (acceptInFlightRef.current === live.id) {
        acceptInFlightRef.current = null;
      }
    }
  }, [bootEngine, connectedAtMs, deriveSignalKey, endRemote, flushPendingSignals, micAccessNeeded, muted, pollSignals, reconnecting, requestE2eeUnlock, sendSignal, settings.callNotifications, startWebOwnerHeartbeat, stopTone, stopWebOwnerHeartbeat, teardown]);

  const declineCall = useCallback(async () => {
    const live = callRef.current;
    engineRef.current?.sendBye();
    teardown();
    if (live) postWithRetry(`/api/chat/calls/${live.id}/decline`);
  }, [postWithRetry, teardown]);

  const endCall = useCallback(
    async (reason?: "timeout" | "hangup" | "failed", detail?: CallFailureDetail) => {
      await endRemote(reason, detail);
    },
    [endRemote],
  );

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      engineRef.current?.setMuted(!prev);
      return !prev;
    });
  }, []);

  const toggleSpeaker = useCallback(() => {
    if (!speakerSupported) {
      // WebViews without sink control (iOS WKWebView, Telegram iOS) can't move call
      // audio, say so instead of faking a state flip.
      toast.info("Audio output is controlled by your device");
      return;
    }
    const next = !speakerOn;
    void applyAudioOutput(next).then((routed) => {
      if (routed) {
        speakerOnRef.current = next;
        setSpeakerOn(next);
      } else {
        toast.info("Audio output is controlled by your device");
      }
    });
  }, [speakerSupported, speakerOn, applyAudioOutput]);

  /**
   * SSE `call:signal` events are the trigger; this coalesces bursts into one in-flight
   * fetch plus at most one queued run. The interval below is only a fallback.
   */
  const requestSignalsRef = useRef<() => void>(() => {});
  const markSignalProgressRef = useRef<() => void>(() => {});
  useEffect(() => {
    requestSignalsRef.current = coalesceRequests(() => pollSignals());
  }, [pollSignals]);
  const requestSignals = useCallback(() => requestSignalsRef.current(), []);

  // Fallback signal polling while the call can still change, plus handshake retry and hard
  // timeout so neither peer can ever stay stuck in "Exchanging encryption keys…" or "Connecting…".
  const ownsMedia = Boolean(mediaCallId && mediaCallId === call?.id);
  const inHandshake = ownsMedia && (phase === "connecting" || (phase === "outgoing" && call?.status === "accepted"));
  useEffect(() => {
    // The callee has no answer to fetch before pickup. SSE and the active
    // ledger both trigger immediate signaling when acceptance arrives.
    const wantsPoll = inHandshake || (phase === "active" && reconnecting);
    if (!wantsPoll || !ownsMedia) return;
    const intervalMs = inHandshake ? HANDSHAKE_SIGNAL_FALLBACK_MS : RECONNECT_SIGNAL_FALLBACK_MS;
    const scheduler = new SignalFallbackScheduler({
      run: () => pollSignals(),
      fallbackIntervalMs: intervalMs,
      isVisible: () => typeof document === "undefined" || document.visibilityState === "visible",
    });
    const prevRequest = requestSignalsRef.current;
    const prevProgress = markSignalProgressRef.current;
    requestSignalsRef.current = () => scheduler.requestNow();
    markSignalProgressRef.current = () => scheduler.markEventProgress();
    return () => {
      scheduler.dispose();
      requestSignalsRef.current = prevRequest;
      markSignalProgressRef.current = prevProgress;
    };
  }, [inHandshake, ownsMedia, phase, pollSignals, reconnecting]);

  useEffect(() => {
    if (!inHandshake || !call?.id) return;
    const callId = call.id;
    const isCallee = call.calleeId === currentUserId;
    const retryTimer =
      isCallee && phase === "connecting"
        ? setTimeout(() => {
            if (callRef.current?.id !== callId || phaseRef.current !== "connecting") return;
            if (engineRef.current && !engineRef.current.hasRemoteDescription()) {
              sendSignal({ type: "renegotiate" });
            }
            requestSignals();
          }, 3_500)
        : null;
    const hardTimeout = setTimeout(() => {
      if (callRef.current?.id !== callId || phaseRef.current === "active" || phaseRef.current === "idle") return;
      if (
        !canEnforceAutomaticEnd({
          callId,
          hasLocalEngine: Boolean(engineRef.current),
          extensionOwnedId: extensionOwnedCallId(),
          bridgeUnconfirmed: bridgeOwnerController.isUnconfirmed(),
          isPanel: isWalletPanel(),
        })
      ) {
        return;
      }
      void endRemote("failed", "ice");
    }, HANDSHAKE_TIMEOUT_MS);
    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      clearTimeout(hardTimeout);
    };
  }, [call?.calleeId, call?.id, currentUserId, endRemote, inHandshake, phase, requestSignals, sendSignal]);

  // Hard 45 second ring cutoff on the owner client, aligned with the server-side ring ledger.
  useEffect(() => {
    if ((phase !== "incoming" && phase !== "outgoing") || call?.status !== "ringing" || !call.id) return;
    const liveCallId = call.id;
    const remainingMs = ringTimeoutRemainingMs(call.createdAt, Date.now(), Date.now());
    const timeout = window.setTimeout(() => {
      if (callRef.current?.id !== liveCallId || callRef.current.status !== "ringing") return;
      if (extensionOwnedCallId() === liveCallId) return;
      if (isWalletPanel() && (bridgeOwnerController.isUnconfirmed() || !engineRef.current)) return;
      if (phaseRef.current !== "incoming" && phaseRef.current !== "outgoing") return;
      void endRemote("timeout");
    }, remainingMs);
    return () => clearTimeout(timeout);
  }, [phase, call?.id, call?.status, call?.createdAt, endRemote]);

  // Prewarm ICE credentials once chat E2EE is up, and again whenever a thread opens,
  // so connect() never waits on the credentials route.
  useEffect(() => {
    if (e2eeStatus === "ready" && currentUserId) prewarmIceServers();
  }, [e2eeStatus, currentUserId]);
  useEffect(() => {
    if (activeConversationId && e2eeStatus === "ready") prewarmIceServers();
  }, [activeConversationId, e2eeStatus]);

  // Call timer for the UI: runs off the server-stamped connectedAt, corrected for
  // clock skew, so both sides show the same elapsed time.
  useEffect(() => {
    if (phase !== "active" || connectedAtMs === null) return;
    const tick = () => {
      const elapsed = callElapsedSec(connectedAtMs, Date.now(), clockOffsetRef.current);
      setStartedAtSec(elapsed);
      const liveCallId = callRef.current?.id;
      if (!liveCallId) return;
      if (isCallEndingSoon(elapsed) && warnedCallIdRef.current !== liveCallId) {
        warnedCallIdRef.current = liveCallId;
        toast.info("30 seconds remaining in this call");
      }
      if (isCallDurationExceeded(elapsed) && cutoffCallIdRef.current !== liveCallId) {
        if (
          !canEnforceAutomaticEnd({
            callId: liveCallId,
            hasLocalEngine: Boolean(engineRef.current),
            extensionOwnedId: extensionOwnedCallId(),
            bridgeUnconfirmed: bridgeOwnerController.isUnconfirmed(),
            isPanel: isWalletPanel(),
          })
        ) {
          return;
        }
        cutoffCallIdRef.current = liveCallId;
        toast.info("Call ended - 5 min limit reached");
        void endRemote("timeout");
      }
    };
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [phase, connectedAtMs, endRemote]);

  // Failsafe while the server connected stamp is still missing: even a malformed or lost
  // /connected response cannot keep an accepted call open beyond five minutes.
  useEffect(() => {
    if (phase !== "active" || connectedAtMs !== null || !call?.id) return;
    const liveCallId = call.id;
    const timeout = window.setTimeout(() => {
      if (callRef.current?.id !== liveCallId || phaseRef.current !== "active") return;
      if (cutoffCallIdRef.current === liveCallId) return;
      if (
        !canEnforceAutomaticEnd({
          callId: liveCallId,
          hasLocalEngine: Boolean(engineRef.current),
          extensionOwnedId: extensionOwnedCallId(),
          bridgeUnconfirmed: bridgeOwnerController.isUnconfirmed(),
          isPanel: isWalletPanel(),
        })
      ) {
        return;
      }
      cutoffCallIdRef.current = liveCallId;
      toast.info("Call ended - 5 min limit reached");
      void endRemote("timeout");
    }, CALL_MAX_DURATION_SEC * 1_000);
    return () => clearTimeout(timeout);
  }, [phase, connectedAtMs, call?.id, endRemote]);

  // Keep the hidden audio element bound to the remote stream.
  useEffect(() => {
    if (audioRef.current && remoteStream && audioRef.current.srcObject !== remoteStream) {
      audioRef.current.srcObject = remoteStream;
      audioRef.current.play().catch(() => undefined);
    }
  }, [remoteStream]);

  /** Puts the incoming banner up, acks the ring to the caller and starts the tone. */
  const showIncoming = useCallback(
    (live: LiveCall, peerInfo: ActiveCallPeer) => {
      if (callRef.current || live.status !== "ringing") return;
      hadLiveCallRef.current = true;
      setCall(live);
      setPeer(peerInfo);
      callRef.current = live;
      peerRef.current = peerInfo;
      setPhase("incoming");
      // Publish immediately instead of waiting for React useEffect, which Chromium
      // throttles in background tabs woken by sw.js for an incoming call.
      if (extensionOwnedCallId() !== live.id) {
        publishExtensionCallState(
          callIslandSnapshot({
            phase: "incoming",
            call: live,
            peer: peerInfo,
            connectedAtMs: null,
            muted: false,
            reconnecting: false,
          }),
        );
      }
      // Tell the caller our banner is up, their "Waiting…" becomes "Ringing…".
      void fetch(`/api/chat/calls/${live.id}/ringing`, { method: "POST" }).catch(() => undefined);
      if (settings.callNotifications !== false) {
        toneRef.current = new CallTone("ring");
        toneRef.current.start();
      }
    },
    [settings.callNotifications],
  );

  /** Answers a specific ringing or resumed-accepted call whether the banner is already open or needs hydration from /active. */
  const answerIncomingCallById = useCallback(
    async (targetCallId: string) => {
      if (!targetCallId || !currentUserId) return;
      if (answeringCallIdRef.current === targetCallId || acceptInFlightRef.current === targetCallId) return;
      const existing = callRef.current;
      if (existing?.id === targetCallId && existing.status === "accepted" && engineRef.current && phaseRef.current !== "incoming") {
        return;
      }

      answeringCallIdRef.current = targetCallId;
      try {
        if (existing?.id === targetCallId && (existing.status === "ringing" || existing.status === "accepted") && peerRef.current) {
          await acceptCall();
          return;
        }
        const res = await extensionFetch("/api/chat/calls/active", { cache: "no-store" }).catch(() => null);
        if (!res?.ok) return;
        const json = (await res.json()) as { call: LiveCall | null; peer: ActiveCallPeer | null };
        const live = json.call;
        if (!live || live.id !== targetCallId || live.calleeId !== currentUserId || !json.peer) return;
        if (live.status !== "ringing" && live.status !== "accepted") return;
        callRef.current = live;
        peerRef.current = json.peer;
        setCall(live);
        setPeer(json.peer);
        setPhase(live.status === "accepted" ? "connecting" : "incoming");
        await acceptCall();
      } finally {
        if (answeringCallIdRef.current === targetCallId) {
          answeringCallIdRef.current = null;
        }
      }
    },
    [acceptCall, currentUserId],
  );

  // Reload hydration: restore the compact snapshot before the server ledger check runs, so the
  // island and the extension orb survive Chrome's microphone-permission reload without a gap.
  useEffect(() => {
    if (!currentUserId || rehydrationChecked) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const stored = readCallRehydrationSnapshot();
      if (!stored) {
        setRehydrationChecked(true);
        return;
      }
      const belongsToMe = stored.call.callerId === currentUserId || stored.call.calleeId === currentUserId;
      const restorable =
        stored.call.status === "accepted" ||
        (stored.direction === "incoming" && stored.phase === "incoming" && stored.call.status === "ringing") ||
        (stored.direction === "outgoing" && stored.phase === "outgoing" && stored.call.status === "ringing");
      if (!belongsToMe || !restorable || callRef.current) {
        if (!belongsToMe || !restorable) {
          clearCallRehydrationSnapshot();
          publishCallRehydration(null);
        }
        setRehydrationChecked(true);
        return;
      }

      const restoredPeer: ActiveCallPeer = { ...stored.peer };
      callRef.current = stored.call;
      peerRef.current = restoredPeer;
      setCall(stored.call);
      setPeer(restoredPeer);
      setPhase(stored.call.status === "accepted" && stored.phase === "incoming" ? "connecting" : stored.phase);
      setConnectedAtMs(stored.startedAt);
      setMicAccessNeeded(stored.micAccessNeeded);
      setMicAcceptPending(stored.acceptWanted && stored.call.calleeId === currentUserId);
      if (stored.micAccessNeeded) setMediaNotice("Please turn on mic access");
      if (stored.acceptWanted && stored.call.calleeId === currentUserId) {
        pendingAutoAcceptCallIdRef.current = stored.callId;
      }
      if (stored.call.status === "ringing" && settings.callNotifications !== false) {
        if (stored.phase === "incoming") {
          toneRef.current = new CallTone("ring");
          toneRef.current.start();
        } else if (stored.phase === "outgoing") {
          toneRef.current = new CallTone("ringback");
          toneRef.current.start();
        }
      }
      setRehydrationChecked(true);
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, rehydrationChecked, settings.callNotifications]);

  // Persist every live transition in sessionStorage and mirror it to chrome.storage.session
  // through fazer-sync. Normal end/decline paths clear it; reloading the page does not.
  useEffect(() => {
    if (!currentUserId || !rehydrationChecked) return;
    const snapshot =
      call && peer
        ? snapshotForCall({
            call,
            peer,
            phase,
            currentUserId,
            connectedAtMs,
            acceptWanted: micAcceptPending,
            micAccessNeeded,
          })
        : null;
    if (snapshot) {
      writeCallRehydrationSnapshot(snapshot);
    } else {
      clearCallRehydrationSnapshot();
    }
    publishCallRehydration(snapshot);
  }, [call, connectedAtMs, currentUserId, micAcceptPending, micAccessNeeded, peer, phase, rehydrationChecked]);

  // Watch Chrome's real microphone permission state separately from getUserMedia failures.
  // Site-settings changes are reflected here and survive the reload Chrome asks for.
  useEffect(() => {
    if (!currentUserId) return;
    let stopped = false;
    let status: PermissionStatus | null = null;
    const publish = () => {
      if (status) setMicPermissionState(status.state);
    };
    void microphonePermissionStatus().then((next) => {
      if (stopped || !next) return;
      status = next;
      publish();
      status.onchange = publish;
    });
    return () => {
      stopped = true;
      if (status) status.onchange = null;
    };
  }, [currentUserId]);

  // A granted OS/browser permission clears the warning and retries one pending Accept. Prompt or
  // denied states stay quiet until an explicit Accept actually fails in getUserMedia.
  useEffect(() => {
    if (!micPermissionState || !call || !currentUserId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || micPermissionState !== "granted") return;
      if (mediaNotice === "Please turn on mic access") setMediaNotice(null);
      if (micAccessNeeded) setMicAccessNeeded(false);
      if (
        micAcceptPending &&
        call.calleeId === currentUserId &&
        (phase === "incoming" || phase === "connecting") &&
        !engineRef.current &&
        micAutoRetriedCallIdRef.current !== call.id
      ) {
        micAutoRetriedCallIdRef.current = call.id;
        void acceptCall();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [acceptCall, call, currentUserId, mediaNotice, micAcceptPending, micAccessNeeded, micPermissionState, phase]);

  // The compact mic-permission popup broadcasts here after Chrome's native prompt is granted.
  useEffect(() => {
    if (!currentUserId || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CALL_MIC_PERMISSION_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; callId?: unknown } | undefined;
      if (data?.type !== "MIC_GRANTED") return;
      const callId = typeof data.callId === "string" && data.callId.length > 0 ? data.callId : null;
      setMicPermissionState("granted");
      setMediaNotice((current) => (current === "Please turn on mic access" ? null : current));
      setMicAccessNeeded(false);
      if (callId && (callRef.current?.id === callId || !callRef.current)) {
        void answerIncomingCallById(callId);
      } else if (!callId && callRef.current) {
        void acceptCall();
      }
    };
    return () => {
      channel.onmessage = null;
      channel.close();
    };
  }, [acceptCall, answerIncomingCallById, currentUserId]);

  // Realtime recovery & ledger sync: detects missed incoming calls, mid-call hangups during mic
  // prompts or reloads, and post-refresh accepted calls that still need WebRTC setup.
  useEffect(() => {
    if (!currentUserId || (!callsAllowed && !callRef.current)) return;
    let cancelled = false;

    let consecutivePollFailures = 0;
    let nextPollAllowedAt = 0;
    let lastIdleSyncAt = 0;
    const IDLE_WAKE_COOLDOWN_MS = 60_000;
    let readingLedger = false;
    let pushQueued = false;
    const readLedger = async (force: boolean) => {
      if (cancelled || startingRef.current) return;
      // A latched (signed-out) context has nothing to ring for: halt the ledger poll entirely
      // instead of short-circuiting individual fetches every few seconds forever.
      if (isAuthLatched()) return;
      if (
        typeof window !== "undefined" &&
        appLockBlocksLiveReads() &&
        !isExactAppLockExemptPath(window.location.pathname)
      ) {
        return;
      }
      if (!force && !callRef.current && Date.now() - lastIdleSyncAt < IDLE_WAKE_COOLDOWN_MS) {
        return;
      }
      lastIdleSyncAt = Date.now();
      const requestedFor = callRef.current?.id;
      const res = await extensionFetch("/api/chat/calls/active", {
        cache: "no-store", signal: AbortSignal.timeout(6_000),
      }).catch(() => null);
      if (!res?.ok || cancelled || startingRef.current) {
        if (!cancelled && !startingRef.current && (!res || res.status === 429 || res.status >= 500 || res.status === 0)) {
          consecutivePollFailures += 1;
          nextPollAllowedAt = Date.now() + computeCallPollBackoffMs(consecutivePollFailures);
        }
        return;
      }
      consecutivePollFailures = 0;
      nextPollAllowedAt = 0;
      const json = (await res.json()) as { call: LiveCall | null; peer: ActiveCallPeer | null };
      const current = callRef.current;
      if (cancelled || requestedFor !== current?.id) return;

      if (current) {
        if (!json.call || json.call.id !== current.id) {
          if (peerRef.current) {
            const status: CallOutcome["status"] = current.status === "accepted" ? "ended" : "missed";
            recordOutcome({
              status,
              detail: null,
              durationSec: null,
              peerName: peerRef.current.name,
              isOutgoing: current.callerId === currentUserId,
              canCallAgain: status === "missed",
              conversationId: current.conversationId,
            });
          }
          teardown();
          return;
        }
        if (json.peer && (!peerRef.current?.publicKeys || json.peer.name !== peerRef.current.name ||
            json.peer.handle !== peerRef.current.handle || json.peer.avatar !== peerRef.current.avatar)) {
          peerRef.current = json.peer;
          setPeer(json.peer);
        }
        const incomingPhase = json.call.status === "accepted" ? "connecting" : "incoming";
        if (
          json.call.status === "ringing" &&
          (acceptInFlightRef.current === current.id || !isMonotonicCallTransition(phaseRef.current, incomingPhase, true))
        ) {
          return;
        }
        if (json.call.status === "accepted" && (current.status === "ringing" || phaseRef.current === "incoming" ||
            (phaseRef.current === "connecting" && json.call.connectedAt && (extensionOwnedCallId() === current.id || isWalletPanel())))) {
          callRef.current = json.call;
          setCall(json.call);
          stopTone();
          dismissCallOsNotification(current.id);
          if (isWalletPanel() && !engineRef.current && json.call.connectedAt && Number.isFinite(Date.parse(json.call.connectedAt))) {
            setConnectedAtMs(Date.parse(json.call.connectedAt));
            setPhase("active");
          } else if (json.call.callerId === currentUserId) {
            engineRef.current?.markAnswered();
            requestSignals();
          } else if (phaseRef.current === "incoming" || phaseRef.current === "connecting") {
            const at = Date.parse(json.call.connectedAt ?? "");
            if ((extensionOwnedCallId() === current.id || (isWalletPanel() && !engineRef.current)) && Number.isFinite(at)) {
              setConnectedAtMs(at);
              setPhase("active");
            } else {
              setPhase("connecting");
            }
          }
        }
        return;
      }

      if (!json.call || !json.peer) {
        // The server ledger is authoritative after reload. If neither sessionStorage nor the
        // ledger has a live call, clear any stale persisted orb snapshot left by a crashed tab.
        if (!json.call) {
          // Post-sync null reconciliation: once the FIRST authoritative sync confirms no live
          // call exists (never on mount, before it), and again whenever a leftover snapshot
          // reappears, wipe the persisted reload snapshot plus its extension mirror. A genuinely
          // ringing call can never hit this: it is always present in the same /active ledger,
          // and a locally tracked call takes the early branch above instead.
          const leftover = hasStoredRehydrationSnapshot();
          if (!postSyncReconciledRef.current || leftover) {
            postSyncReconciledRef.current = true;
            clearCallRehydrationSnapshot();
            publishCallRehydration(null);
          }
        }
        publishExtensionCallState(null);
        return;
      }
      if (json.call.status === "ringing" && json.call.calleeId === currentUserId) {
        if (isMonotonicCallTransition(phaseRef.current, "incoming", false)) {
          showIncoming(json.call, json.peer);
        }
        return;
      }
      if (json.call.status === "accepted") {
        callRef.current = json.call;
        peerRef.current = json.peer;
        setCall(json.call);
        setPeer(json.peer);
        if (isWalletPanel()) {
          const at = Date.parse(json.call.connectedAt ?? "");
          if (Number.isFinite(at)) setConnectedAtMs(at);
          setPhase(Number.isFinite(at) ? "active" : "connecting");
        } else if (json.call.callerId === currentUserId) {
          setPhase("outgoing");
        } else {
          const owned = extensionOwnedCallId() === json.call.id;
          const at = Date.parse(json.call.connectedAt ?? "");
          if (!owned) pendingAutoAcceptCallIdRef.current = json.call.id;
          if (owned && Number.isFinite(at)) setConnectedAtMs(at);
          setPhase(owned && Number.isFinite(at) ? "active" : "connecting");
        }
      }
    };

    const syncActiveCall = async (force = false) => {
      if (cancelled) return;
      if (readingLedger) {
        if (force) pushQueued = true;
        return;
      }
      if (!force && Date.now() - lastIdleSyncAt < 1_000) return;
      readingLedger = true;
      try {
        await readLedger(force);
      } finally {
        readingLedger = false;
        if (pushQueued && !cancelled) {
          pushQueued = false;
          void syncActiveCall(true);
        }
      }
    };
    void syncActiveCall();
    const timer = setInterval(() => {
      if (shouldPollActiveCallLedger(phaseRef.current)) {
        if (document.visibilityState === "visible" && Date.now() >= nextPollAllowedAt) {
          void syncActiveCall();
        }
      }
    }, RING_LEDGER_FALLBACK_MS);
    const onWake = () => {
      // Hidden tabs never idle-wake: a backgrounded focus event must not fan out reads.
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      consecutivePollFailures = 0;
      nextPollAllowedAt = 0;
      void syncActiveCall();
    };
    const onPushWake = () => {
      consecutivePollFailures = 0;
      nextPollAllowedAt = 0;
      void syncActiveCall(true);
    };
    const onVisibilityChange = () => {
      consecutivePollFailures = 0;
      nextPollAllowedAt = 0;
      if (document.visibilityState === "visible") void syncActiveCall();
    };
    const unsubscribeCallSync = subscribeCallSyncEvent((event) => {
      const current = callRef.current;
      if (!current || current.id !== event.callId) return;
      if (event.phase === "ended") {
        stopTone();
        teardown();
        return;
      }
      if ((event.phase === "connecting" || event.phase === "active") && phaseRef.current === "incoming") {
        // Another tab accepted this incoming call: stop ringing here immediately to eliminate ghost rings.
        stopTone();
        dismissCallOsNotification(current.id);
        setPhase("connecting");
      }
    });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onWake);
    // Use individual SSE rows before unread-count coalescing. A payment must
    // neither wake the call ledger nor overwrite a simultaneous ring.
    const unsubscribeCallNotifications = subscribeToNotificationEvents((event) => {
      if (event.category === "call" || (event.notificationId && event.notificationId === callRef.current?.id)) {
        onPushWake();
      }
    });
    window.addEventListener("fazer:call-push", onPushWake);
    return () => {
      cancelled = true;
      clearInterval(timer);
      unsubscribeCallSync();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onWake);
      unsubscribeCallNotifications();
      window.removeEventListener("fazer:call-push", onPushWake);
    };
  }, [callsAllowed, currentUserId, recordOutcome, requestSignals, showIncoming, stopTone, teardown]);

  // Instant OS push sync: ringing keeps the notification up, and every transition past it
  // (connecting, active, declined, ended, missed) closes it the moment the user acts anywhere.
  useEffect(() => {
    if (call?.id) lastCallIdRef.current = call.id;
    if (phase === "incoming") return;
    const callId = call?.id ?? lastCallIdRef.current;
    if (!callId) return;
    dismissCallOsNotification(callId);
  }, [phase, call]);

  // A push notification Accept or Decline routes here through sw.js even if the call is already ringing.
  // sw.js also posts SYNC the moment a call push lands: the push reaches the browser while this tab is
  // backgrounded (timers throttled) or its chat stream dropped, so bridge it to the same wake path the
  // visibility and notification listeners use and the ring is detected right away instead of up to a
  // minute late.
  useEffect(() => {
    if (!currentUserId || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; action?: string; callId?: string; status?: string } | undefined;
      if (data?.type !== "CALL_ACTION" || !data.callId) return;
      if (data.action === "SYNC") {
        window.dispatchEvent(new CustomEvent("fazer:call-push", { detail: { callId: data.callId } }));
        return;
      }
      if (data.action === "ACCEPT") {
        void answerIncomingCallById(data.callId);
        return;
      }
      if (data.action === "DECLINE" && callRef.current?.id === data.callId) {
        void declineCall();
        return;
      }
      if (data.action === "ENDED") {
        noteEndedCallId(data.callId);
        dismissCallOsNotification(data.callId);
        publishExtensionCallState(null);
        const live = callRef.current;
        if (live?.id === data.callId) {
          if (peerRef.current) {
            const rawStatus = data.status;
            const status: CallOutcome["status"] =
              rawStatus === "missed" ||
              rawStatus === "cancelled" ||
              rawStatus === "declined" ||
              rawStatus === "ended" ||
              rawStatus === "failed"
                ? rawStatus
                : live.status === "accepted"
                  ? "ended"
                  : "missed";
            recordOutcome({
              status,
              detail: null,
              durationSec: null,
              peerName: peerRef.current.name,
              isOutgoing: live.callerId === currentUserId,
              canCallAgain: status === "missed" || status === "cancelled" || status === "declined",
              conversationId: live.conversationId,
            });
          }
          teardown();
        }
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [answerIncomingCallById, currentUserId, declineCall, recordOutcome, teardown]);

  // Mirror the live call onto the extension's morphed orb call pill on other sites
  // (fazer-sync.js relays this window event to the background worker). A null snapshot
  // clears the call pill everywhere; unmounting on reload intentionally leaves the last
  // live snapshot in the background worker so the orb can resume without flicker.
  const publishCurrentExtensionCallState = useCallback(() => {
    if (call) hadLiveCallRef.current = true;
    // Initial reload mounts start idle before sessionStorage hydration runs. Publishing that
    // transient null would erase the worker's persisted orb pill even though the call is live.
    if (!call && !hadLiveCallRef.current) return;
    // The offscreen document is the canonical publisher for calls it owns. A Fazer tab may
    // mirror that call locally, but publishing its stale local muted/timer fields here would
    // immediately reintroduce split-brain state over the offscreen owner's snapshots.
    if (call && extensionOwnedCallId() === call.id) return;
    // A mirrored accepted/connecting call is display-only in non-owner tabs. Only the tab that
    // owns the callee lease (or already constructed the caller/callee engine) may publish those
    // media-bearing phases, otherwise a passive mirror can seize worker ownership and mute routing.
    if (
      call &&
      (call.status === "accepted" || phase === "connecting" || phase === "active") &&
      !engineRef.current &&
      acceptInFlightRef.current !== call.id &&
      !isThisTabWebCallOwner(call.id)
    ) {
      return;
    }
    if (call && (phase === "connecting" || phase === "active")) {
      postCallSyncEvent({ callId: call.id, phase, updatedAt: Date.now() });
    }
    publishExtensionCallState(
      callIslandSnapshot({
        phase,
        call,
        peer,
        connectedAtMs,
        muted,
        reconnecting,
        micNeeded: micAccessNeeded,
        errorLabel: extensionCallErrorRef.current ?? undefined,
        stage: phase === "connecting" && !dtlsConnected ? "key_exchange" : undefined,
      }),
    );
  }, [phase, call, peer, connectedAtMs, muted, reconnecting, micAccessNeeded, dtlsConnected]);

  useEffect(() => {
    publishCurrentExtensionCallState();
  }, [publishCurrentExtensionCallState]);

  // Authoritative offscreen call owner relay inside the Side Panel iframe.
  useEffect(() => {
    if (typeof window === "undefined" || window.parent === window) return;
    const ancestor = window.location.ancestorOrigins?.[0];
    if (!isPinnedExtensionOrigin(ancestor)) return;
    let retriesLeft = MAX_OWNER_REQUERIES;
    let activeGeneration = 0;
    const onTimeout = () => {
      if (retriesLeft <= 0) return;
      retriesLeft -= 1;
      const nextReqId = bridgeOwnerController.requery(activeGeneration, onTimeout);
      if (nextReqId !== null) {
        window.parent.postMessage({ type: "fazer/call-owner/get", reqId: nextReqId }, ancestor);
      }
    };
    const { generation, reqId } = bridgeOwnerController.beginQuery(onTimeout);
    activeGeneration = generation;
    const onOwnerMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== ancestor) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const msg = data as Record<string, unknown>;
      if (msg.type !== "fazer/call-owner/state") return;
      bridgeOwnerController.applyMessage(
        { status: msg.status, callId: msg.callId, seq: msg.seq, reqId: msg.reqId },
        generation,
      );
    };
    window.addEventListener("message", onOwnerMessage);
    window.parent.postMessage({ type: "fazer/call-owner/get", reqId }, ancestor);
    return () => {
      window.removeEventListener("message", onOwnerMessage);
      bridgeOwnerController.reset({ status: "absent" });
    };
  }, [currentUserId]);

  // fazer-sync raises this on visibility restoration and App Lock unlock after rebuilding its
  // extension-side sync keys, so an unchanged live call is republished instead of waiting for a
  // phase transition that may never arrive before the ring expires.
  useEffect(() => {
    const onResync = () => publishCurrentExtensionCallState();
    window.addEventListener("fazer:call-state-resync", onResync);
    return () => window.removeEventListener("fazer:call-state-resync", onResync);
  }, [publishCurrentExtensionCallState]);

  // Tab switches do not unmount this provider, but they can delay React/effect timing. Flush the
  // canonical live snapshot as the page hides so the extension poller never has to infer it late.
  useEffect(() => {
    const onVisibilityFlush = () => {
      if (document.visibilityState === "hidden") publishCurrentExtensionCallState();
    };
    document.addEventListener("visibilitychange", onVisibilityFlush);
    return () => document.removeEventListener("visibilitychange", onVisibilityFlush);
  }, [publishCurrentExtensionCallState]);

  // Mirror real remote speech energy to orb tabs while connected. The orb cannot touch the
  // owner's WebRTC stream directly, so the owner samples inbound-rtp audioLevel and publishes
  // the tiny scalar alongside the same canonical call snapshot.
  useEffect(() => {
    if (phase !== "active" || !call || connectedAtMs === null) return;
    if (extensionOwnedCallId() === call.id) return;
    if (!engineRef.current && !isThisTabWebCallOwner(call.id)) return;
    let alive = true;
    let lastPublished = -1;
    const publishLevel = async () => {
      const level = await readAudioLevel().catch(() => null);
      if (!alive || typeof level !== "number" || !Number.isFinite(level)) return;
      if (Math.abs(level - lastPublished) < 0.015) return;
      lastPublished = level;
      publishExtensionCallState(
        callIslandSnapshot({ phase, call, peer, connectedAtMs, muted, reconnecting, audioLevel: level, micNeeded: micAccessNeeded }),
      );
    };
    void publishLevel();
    const timer = setInterval(() => void publishLevel(), 500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [phase, call, peer, connectedAtMs, muted, reconnecting, micAccessNeeded, readAudioLevel]);

  // Call controls pressed on the extension's island (or its silent Accept relay) arrive
  // on this window event via fazer-sync.js - same actions as sw.js's CALL_ACTION, plus
  // Mute and End, with zero tab switching on the user's current page.
  useEffect(() => {
    if (!currentUserId) return;
    const onAction = (event: Event) => {
      const parsed = asExtensionCallAction((event as CustomEvent<unknown>).detail);
      if (!parsed) return;
      if (parsed.action === "ACCEPT") {
        if (parsed.callId) void answerIncomingCallById(parsed.callId);
        return;
      }
      const live = callRef.current;
      if (!live || (parsed.callId && live.id !== parsed.callId)) return;
      // Offscreen-owned media is controlled through the offscreen document. Fazer tabs may
      // mirror the call visually, but they own no sender track or peer connection to mutate.
      if (extensionOwnedCallId() === live.id) return;
      if (parsed.action === "DECLINE") {
        void declineCall();
      } else if (parsed.action === "TOGGLE_MUTE") {
        if (engineRef.current) toggleMute();
      } else if (parsed.action === "END") {
        void endCall("hangup");
      }
    };
    window.addEventListener("fazer:call-action", onAction);
    return () => window.removeEventListener("fazer:call-action", onAction);
  }, [answerIncomingCallById, currentUserId, declineCall, endCall, toggleMute]);

  // Once chat unlocks the wizard hides itself (e2eeUnlockMode is masked to null while
  // e2eeStatus is "ready" in the context value below); pending accepts resume on their own effect.
  // sw.js or the orb click opens /chat?callId=...&callAction=accept (or ?answerCall=<id>); answer immediately.
  useEffect(() => {
    if (!currentUserId) return;
    const params = new URLSearchParams(window.location.search);
    const callAction = params.get("callAction");
    const callId = params.get("answerCall") ?? (callAction === "accept" ? params.get("callId") : null);
    if (!callId) return;
    params.delete("answerCall");
    params.delete("callId");
    params.delete("callAction");
    const qs = params.toString();
    const cleanUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", cleanUrl);
    void answerIncomingCallById(callId);
  }, [answerIncomingCallById, currentUserId]);

  // Realtime call events ride the chat stream.
  useEffect(() => {
    if (!currentUserId) return;
    return subscribeChatEvents((payload) => {
      const callId = (payload.data as { callId?: string; call?: { id: string } } | undefined)?.callId
        ?? (payload.data as { call?: { id: string } } | undefined)?.call?.id;
      if (payload.type === "call:signal" && callRef.current?.id === callId) {
        markSignalProgressRef.current();
        requestSignals();
        return;
      }
      if (payload.type === "call:accepted" && callRef.current?.id === callId) {
        const current = callRef.current;
        if (!current) return;
        const shouldRenegotiate = Boolean((payload.data as { renegotiate?: boolean } | undefined)?.renegotiate);
        const updatedCall: LiveCall = { ...current, status: "accepted" };
        pendingAutoAcceptCallIdRef.current = null;
        setE2eeUnlockMode(null);
        callRef.current = updatedCall;
        setCall(updatedCall);
        engineRef.current?.markAnswered();
        stopTone();
        dismissCallOsNotification(current.id);
        if (phaseRef.current === "incoming") setPhase("connecting");
        if (shouldRenegotiate && updatedCall.callerId === currentUserId && engineRef.current) {
          void engineRef.current.makeOffer("renegotiate").catch(() => undefined);
        }
        requestSignals();
        return;
      }
      if (payload.type === "call:connected" && callRef.current?.id === callId) {
        // Backup path when our own /connected POST didn't land: trust the event's stamp.
        const at = (payload.data as { connectedAt?: string } | undefined)?.connectedAt;
        if (at) {
          const eventTs = (payload as { ts?: string }).ts;
          if (eventTs) clockOffsetRef.current = clockOffsetMs(eventTs, Date.now());
          setConnectedAtMs(Date.parse(at));
          if (extensionOwnedCallId() === callId || (isWalletPanel() && !engineRef.current)) setPhase("active");
        }
        return;
      }
      if (payload.type === "call:delivered" && callRef.current?.id === callId) {
        setRingAcked(true);
        return;
      }
      if (
        payload.type === "call:ended" &&
        (callRef.current?.id === callId || (!callRef.current && hadLiveCallRef.current))
      ) {
        const info = (payload.data as { call?: { status?: string; endReason?: string | null; durationSec?: number | null } } | undefined)?.call;
        const live = callRef.current;
        // The server's terminal event is authoritative even when this tab already dropped its
        // local state (reload, race, or an end acted on another device): ledger the id so neither
        // this tab nor the extension orb can ever resurrect the dead call from a stale snapshot.
        if (typeof callId === "string") noteEndedCallId(callId);
        // If local React state was already cleared by a reload/race, the state effect will not
        // run again. Publish the terminal null explicitly so worker storage and every orb tab clear.
        publishExtensionCallState(null);
        if (typeof callId === "string") dismissCallOsNotification(callId);
        if (!live) return;
        const isOutgoing = live.callerId === currentUserId;
        const rawStatus = info?.status ?? "ended";
        const status = (rawStatus === "ringing" || rawStatus === "accepted" ? "ended" : rawStatus) as CallOutcome["status"];
        recordOutcome({
          status,
          detail: info?.endReason ?? null,
          durationSec: info?.durationSec ?? null,
          peerName: peerRef.current?.name ?? "Fazer user",
          isOutgoing,
          canCallAgain: isOutgoing && (status === "missed" || status === "declined" || status === "cancelled"),
          conversationId: live.conversationId,
        });
        teardown();
        return;
      }
      if (payload.type === "call:ringing" && !callRef.current) {
        const info = (payload.data as { call?: { calleeId?: string } } | undefined)?.call;
        if (info?.calleeId && info.calleeId !== currentUserId) return;
        // Fast path: the event carries the call DTO and the conversation cache holds the
        // peer's keys, ring immediately, no /active round trip.
        const local = incomingCallFromEvent({
          data: payload.data,
          currentUserId,
          conversations: conversationsRef.current,
        });
        if (local) {
          showIncoming(local.call, local.peer);
          return;
        }
        // Fallback: hydrate call + peer from the ledger, then ring.
        void (async () => {
          const res = await extensionFetch("/api/chat/calls/active", { cache: "no-store" }).catch(() => null);
          if (!res?.ok || callRef.current) return;
          const json = (await res.json()) as { call: LiveCall | null; peer: ActiveCallPeer | null };
          if (!json.call || !json.peer) return;
          showIncoming(json.call, json.peer);
        })();
      }
    });
  }, [currentUserId, recordOutcome, requestSignals, showIncoming, stopTone, subscribeChatEvents, teardown]);

  // Resume an accepted call after a reload or E2EE unlock (or finish a queued Accept click once unlocked).
  useEffect(() => {
    if (!currentUserId || e2eeStatus !== "ready" || !call) return;
    if (extensionOwnedCallId() === call.id) return;
    if (engineRef.current || acceptInFlightRef.current) return;
    if (isWalletPanel() && call.status === "accepted") return;
    const isCaller = call.callerId === currentUserId;
    const wantsCalleeResume = !isCaller && (call.status === "accepted" || pendingAutoAcceptCallIdRef.current === call.id);
    const wantsCallerResume = isCaller && call.status === "accepted";
    if (!wantsCalleeResume && !wantsCallerResume) return;

    if (!isCaller) {
      const explicitUnlockResume = pendingAutoAcceptCallIdRef.current === call.id;
      if (!explicitUnlockResume && autoResumeAttemptedCallIdRef.current === call.id) return;
      autoResumeAttemptedCallIdRef.current = call.id;
      pendingAutoAcceptCallIdRef.current = null;
      void acceptCall();
      return;
    }

    if (autoResumeAttemptedCallIdRef.current === call.id) return;
    const currentPeer = peerRef.current;
    if (!currentPeer) return;
    // Reloaded snapshots deliberately omit public keys; wait for /active to hydrate them
    // instead of consuming the one automatic resume attempt with a guaranteed key miss.
    if (!currentPeer.publicKeys?.[call.calleeKeyVersion]) return;
    autoResumeAttemptedCallIdRef.current = call.id;
    let cancelled = false;
    void (async () => {
      const key = await deriveSignalKey(
        call.conversationId,
        currentPeer.id,
        currentPeer.publicKeys,
        call.callerKeyVersion,
        call.calleeKeyVersion,
      );
      if (!key || cancelled || callRef.current?.id !== call.id || engineRef.current) return;
      signalKeyRef.current = key;
      setPhase("outgoing");
      try {
        const [mic, ice] = await Promise.all([acquireMicrophone(), getIceServers()]);
        if (cancelled || callRef.current?.id !== call.id) {
          mic.getTracks().forEach((track) => track.stop());
          return;
        }
        const engine = await bootEngine("caller", mic, ice);
        setMediaNotice((current) => (current === "Please turn on mic access" ? null : current));
        setMicAccessNeeded(false);
        setMicAcceptPending(false);
        engine.markAnswered();
        flushPendingSignals();
        await engine.makeOffer("renegotiate");
        await pollSignals();
      } catch (error) {
        console.warn("call resume failed", error instanceof Error ? `${error.name}: ${error.message}` : error);
        if (callFailureDetail(error) === "mic") {
          // Chrome often reloads the page right after the user flips microphone access in site
          // settings. A media failure during that resume must never hang up the remote side;
          // leave the accepted call live and let the permission watcher retry the reconnect.
          const notice = callMediaNotice(error);
          setMediaNotice(notice);
          setMicAccessNeeded(isMicPermissionError(error));
          setMicAcceptPending(true);
          autoResumeAttemptedCallIdRef.current = null;
          return;
        }
        await endRemote("failed", callFailureDetail(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [acceptCall, bootEngine, call, currentUserId, deriveSignalKey, e2eeStatus, endRemote, flushPendingSignals, micPermissionState, peer, pollSignals]);

  // A reload must not trap auto-resume behind this page instance's owner record for 45s.
  // pagehide fires before the next document boots; crash orphans still expire by timestamp.
  useEffect(() => {
    const releaseOwnerOnUnload = () => {
      const liveId = callRef.current?.id;
      if (liveId) releaseWebCallOwner(liveId);
    };
    window.addEventListener("pagehide", releaseOwnerOnUnload);
    return () => window.removeEventListener("pagehide", releaseOwnerOnUnload);
  }, []);

  // Clean up local tracks, PeerConnection, ownership, and ringtone on provider unmount.
  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      const liveId = callRef.current?.id;
      stopWebOwnerHeartbeat();
      if (liveId) releaseWebCallOwner(liveId);
      toneRef.current?.stop();
      toneRef.current = null;
      void engineRef.current?.dispose();
      engineRef.current = null;
      if (audio) {
        audio.srcObject = null;
      }
    };
  }, [stopWebOwnerHeartbeat]);

  const callStage = resolveCallStage({
    phase,
    callCreated: call !== null,
    callAccepted: call?.status === "accepted",
    ringAcked,
    dtlsConnected,
    timerSynced: connectedAtMs !== null,
  });

  return (
    <CallContext.Provider
      value={{
        phase,
        call,
        peer,
        remoteStream,
        muted,
        speakerOn,
        speakerSupported,
        quality,
        reconnecting,
        expanded,
        setExpanded,
        ringAcked,
        callStage,
        startedAtSec,
        outcome,
        mediaNotice,
        e2eeUnlockMode: e2eeStatus === "ready" ? null : e2eeUnlockMode,
        dismissE2eeUnlock,
        readAudioLevel,
        dismissOutcome,
        callAgain,
        startCall,
        acceptCall,
        declineCall,
        endCall,
        toggleMute,
        toggleSpeaker,
      }}
    >
      {children}
      {/* Remote audio lives on this hidden element; speaker toggle retargets its sink. */}
      <audio ref={audioRef} autoPlay playsInline className="hidden" />
    </CallContext.Provider>
  );
}

export function useCall() {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCall must be used within a CallProvider");
  return ctx;
}
