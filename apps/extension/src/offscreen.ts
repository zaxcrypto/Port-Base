import {
  asExtensionCallKeyRecord,
  buildKeyPairTag,
  callSignalAad,
  decryptCallSignal,
  deriveConversationKey,
  encryptCallSignal,
  keyMatchesCalleeCall,
  type CallSignalPayload,
  type ExtensionCallKeyRecord,
} from "./offscreen-call-crypto.ts";
import {
  CallEngine,
  callFailureDetail,
  executeCalleeAccept,
  getIceServers,
  MAX_CALL_DURATION_MS,
  type CallFailureDetail,
} from "./offscreen-call-engine.ts";
import {
  OFFSCREEN_CLOSE_MESSAGE,
  OFFSCREEN_CALL_STATE_MESSAGE,
  OFFSCREEN_CONTROL_CALL_MESSAGE,
  OFFSCREEN_DEBUG_MESSAGE,
  OFFSCREEN_GET_KEY_MESSAGE,
  OFFSCREEN_START_CALL_MESSAGE,
  OFFSCREEN_WIPE_KEYS_MESSAGE,
} from "./offscreen-messages.ts";
import type { CallIslandState } from "./orb-notifications.ts";

declare const WEB_ORIGIN: string;

interface LiveCallDto {
  id: string;
  status: "ringing" | "accepted" | string;
  callerId: string;
  calleeId: string;
  createdAt: string;
  conversationId: string;
  callerKeyVersion: number;
  calleeKeyVersion: number;
  connectedAt: string | null;
}

interface ActiveCallPeer {
  id: string;
  name: string;
  handle: string;
  avatar: string;
  publicKeys?: Record<number, JsonWebKey> | Record<string, JsonWebKey>;
}

interface SignalRow {
  id: number;
  callId: string;
  fromUserId: string;
  kind: CallSignalPayload["type"];
  ciphertext: string;
  iv: string;
}

interface OffscreenSession {
  callId: string;
  call: LiveCallDto | null;
  peer: ActiveCallPeer | null;
  optimistic: { handle?: string | null; avatar?: string | null };
  keyRecord: ExtensionCallKeyRecord | null;
  signalKey: CryptoKey | null;
  engine: CallEngine | null;
  lastSignalId: number;
  muted: boolean;
  reconnecting: boolean;
  phase: "encrypting" | "connecting" | "active";
  connectedAtMs: number | null;
  connectedPosted: boolean;
  connectedAttempts: number;
  connectedRetryTimer: ReturnType<typeof setTimeout> | null;
  maxDurationTimer: ReturnType<typeof setTimeout> | null;
  ending: boolean;
  audioLevel: number | null;
  audioTimer: ReturnType<typeof setInterval> | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  signalRetryTimer: ReturnType<typeof setTimeout> | null;
  steps: string[];
}

let session: OffscreenSession | null = null;
let acceptInFlight: { callId: string; promise: Promise<{ ok: boolean; reason?: string }> } | null = null;

function apiUrl(path: string): string {
  return `${WEB_ORIGIN}${path}`;
}

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(apiUrl(path), { credentials: "include", cache: "no-store", ...init, redirect: "error" });
}

function peerDisplay(current: OffscreenSession): { name: string; handle: string; avatar: string | null } {
  const handle = current.peer?.handle || current.optimistic.handle || "";
  const name = current.peer?.name || handle;
  return { name, handle, avatar: current.peer?.avatar || current.optimistic.avatar || null };
}

function islandState(current: OffscreenSession): CallIslandState {
  const peer = peerDisplay(current);
  return {
    callId: current.callId,
    phase: current.phase,
    peerName: peer.name,
    peerHandle: peer.handle,
    peerAvatar: peer.avatar,
    startedAtMs: current.connectedAtMs,
    ...(current.call?.createdAt ? { ringStartedAtMs: Date.parse(current.call.createdAt) } : {}),
    muted: current.muted,
    ...(current.reconnecting ? { reconnecting: true as const } : {}),
    ...(typeof current.audioLevel === "number" ? { audioLevel: current.audioLevel } : {}),
  };
}

function publishState(state: CallIslandState | null, terminal = false, reason?: string): void {
  const callId = session?.callId ?? state?.callId ?? "";
  if (!callId) return;
  void chrome.runtime
    .sendMessage({ type: OFFSCREEN_CALL_STATE_MESSAGE, callId, state, terminal, reason })
    .catch(() => {});
}

function publishCurrent(): void {
  if (session) publishState(islandState(session));
}

function markStep(step: string): void {
  if (!session) return;
  session.steps.push(step);
  if (session.steps.length > 24) session.steps.splice(0, session.steps.length - 24);
}

function attachRemoteStream(stream: MediaStream): void {
  const audio = document.getElementById("remote-audio") as HTMLAudioElement | null;
  if (!audio) return;
  audio.srcObject = stream;
  audio.autoplay = true;
  void audio.play().catch(() => {});
}

function detachRemoteStream(): void {
  const audio = document.getElementById("remote-audio") as HTMLAudioElement | null;
  if (audio) audio.srcObject = null;
}

async function readMirroredKey(): Promise<ExtensionCallKeyRecord | null> {
  // Offscreen documents intentionally expose only chrome.runtime, not chrome.storage. The worker
  // keeps custody of the mirrored key and returns it only to this exact bundled document.
  const response = (await chrome.runtime
    .sendMessage({ type: OFFSCREEN_GET_KEY_MESSAGE })
    .catch(() => null)) as { ok?: boolean; keyRecord?: unknown } | null;
  return asExtensionCallKeyRecord(response?.keyRecord);
}

async function postJson(path: string, body?: Record<string, unknown>): Promise<Response> {
  return apiFetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function endSession(
  reason?: "timeout" | "hangup" | "failed",
  detail?: CallFailureDetail,
  opts?: { notifyServer?: boolean; terminalReason?: string; serverTerminal?: boolean },
): Promise<void> {
  const current = session;
  if (!current || current.ending) return;
  current.ending = true;
  if (current.pollTimer) clearInterval(current.pollTimer);
  current.pollTimer = null;
  if (current.audioTimer) clearInterval(current.audioTimer);
  current.audioTimer = null;
  if (current.signalRetryTimer) clearTimeout(current.signalRetryTimer);
  current.signalRetryTimer = null;
  if (current.connectedRetryTimer) clearTimeout(current.connectedRetryTimer);
  current.connectedRetryTimer = null;
  if (current.maxDurationTimer) clearTimeout(current.maxDurationTimer);
  current.maxDurationTimer = null;
  current.engine?.sendBye();
  const engine = current.engine;
  current.engine = null;
  detachRemoteStream();
  if (engine) await engine.dispose().catch(() => {});
  if (opts?.notifyServer !== false) {
    // Give the authenticated end request a short chance to leave this document before the worker
    // closes the offscreen page. The server row is the remote caller's reliable terminal fallback.
    const endRequest = postJson(`/api/chat/calls/${current.callId}/end`, { reason, detail }).catch(() => null);
    await Promise.race([
      endRequest,
      new Promise((resolve) => setTimeout(resolve, 1_200)),
    ]);
  }
  publishState(null, opts?.serverTerminal ?? opts?.notifyServer !== false, opts?.terminalReason ?? reason ?? "ended");
  session = null;
}

async function sendSignal(payload: CallSignalPayload): Promise<void> {
  const current = session;
  if (!current?.call || !current.signalKey) return;
  const { ciphertext, iv } = await encryptCallSignal(
    current.signalKey,
    payload,
    callSignalAad(current.call.id, payload.type, current.call.calleeId),
  );
  await apiFetch(`/api/chat/calls/${current.call.id}/signal`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: payload.type, ciphertext, iv }),
  }).catch(() => {});
}

function queueSignal(payload: CallSignalPayload): void {
  void sendSignal(payload).catch(() => {});
}

function scheduleSignalReads(current: OffscreenSession): void {
  if (current.pollTimer) clearInterval(current.pollTimer);
  if (session !== current || current.ending) return;
  // Offscreen has no chat SSE. Keep a slow safety read for remote renegotiation.
  const delay = current.phase === "active" && !current.reconnecting ? 5_000 : 350;
  current.pollTimer = setInterval(() => void pollSignals(), delay);
}

const readingSignals = new WeakSet<OffscreenSession>();
async function pollSignals(): Promise<void> {
  const current = session;
  if (!current || readingSignals.has(current)) return;
  readingSignals.add(current);
  try {
    await readSignals();
  } finally {
    readingSignals.delete(current);
  }
}

async function readSignals(): Promise<void> {
  const current = session;
  if (!current?.call || !current.signalKey || !current.engine || current.ending) return;
  const res = await apiFetch(`/api/chat/calls/${current.call.id}/signals?after=${current.lastSignalId}`, {
    signal: AbortSignal.timeout(4_000),
  }).catch(() => null);
  if (!res?.ok || session !== current) return;
  const body = (await res.json().catch(() => null)) as { signals?: SignalRow[] } | null;
  const decoded: Array<{ kind: SignalRow["kind"]; payload: CallSignalPayload }> = [];
  for (const signal of body?.signals ?? []) {
    current.lastSignalId = Math.max(current.lastSignalId, signal.id);
    if (signal.fromUserId === current.call?.calleeId) continue;
    try {
      const payload = await decryptCallSignal(
        current.signalKey,
        signal.ciphertext,
        signal.iv,
        callSignalAad(signal.callId, signal.kind, signal.fromUserId),
      );
      decoded.push({ kind: signal.kind, payload });
    } catch {
      if (signal.kind === "offer" || signal.kind === "renegotiate") {
        await endSession("failed", "signal", { terminalReason: "signal" });
        return;
      }
    }
  }
  // Mirror the web provider exactly: when several offers arrive in one poll, only the newest SDP
  // is applied; ICE in the same batch still applies to that newest negotiation.
  let latestOfferIndex = -1;
  for (let i = 0; i < decoded.length; i += 1) {
    const payload = decoded[i]!.payload;
    if ((payload.type === "offer" || payload.type === "renegotiate") && payload.sdp) latestOfferIndex = i;
  }
  for (let i = 0; i < decoded.length; i += 1) {
    const payload = decoded[i]!.payload;
    if ((payload.type === "offer" || payload.type === "renegotiate") && payload.sdp && i < latestOfferIndex) continue;
    if (session !== current || current.ending) return;
    await current.engine.applyRemote(payload).catch(() => {});
  }
}

async function markConnected(current: OffscreenSession): Promise<void> {
  if (session !== current || current.ending) return;
  if (current.signalRetryTimer) clearTimeout(current.signalRetryTimer);
  current.signalRetryTimer = null;
  // WebRTC connectivity is authoritative for the island phase. The server timestamp only feeds
  // the shared timer, so a slow or failed /connected write must never strand a live call in
  // "connecting" after media is already flowing.
  if (current.phase !== "active") {
    current.phase = "active";
    scheduleSignalReads(current);
    publishCurrent();
  }
  if (current.maxDurationTimer && current.connectedAtMs !== null) {
    clearTimeout(current.maxDurationTimer);
    current.maxDurationTimer = null;
  }
  if (!current.maxDurationTimer) {
    const elapsedMs = current.connectedAtMs === null ? 0 : Math.max(0, Date.now() - current.connectedAtMs);
    current.maxDurationTimer = setTimeout(() => {
      current.maxDurationTimer = null;
      if (session === current && !current.ending) void endSession("timeout");
    }, Math.max(0, MAX_CALL_DURATION_MS - elapsedMs));
  }
  if (!current.audioTimer) {
    current.audioTimer = setInterval(() => {
      if (session !== current || current.ending) return;
      void current.engine?.getRemoteAudioLevel().then((level) => {
        if (session !== current || typeof level !== "number") return;
        if (current.audioLevel !== null && Math.abs(current.audioLevel - level) < 0.015) return;
        current.audioLevel = level;
        publishCurrent();
      }).catch(() => {});
    }, 500);
  }
  if (current.connectedAtMs !== null || current.connectedPosted) return;
  current.connectedPosted = true;
  current.connectedAttempts += 1;
  const res = await postJson(`/api/chat/calls/${current.callId}/connected`).catch(() => null);
  const data = res?.ok ? ((await res.json().catch(() => null)) as { connectedAt?: string | null } | null) : null;
  if (session !== current) return;
  const serverStamp = data?.connectedAt ? Date.parse(data.connectedAt) : Number.NaN;
  if (Number.isFinite(serverStamp)) {
    current.connectedAtMs = serverStamp;
    publishCurrent();
    return;
  }
  // Do not invent a local timer stamp. /connected is idempotent and returns the first writer's
  // server time, so retry briefly; until then the orb honestly keeps showing Connecting.
  current.connectedPosted = false;
  if (!current.ending && current.connectedAtMs === null && current.connectedAttempts < 8 && !current.connectedRetryTimer) {
    current.connectedRetryTimer = setTimeout(() => {
      current.connectedRetryTimer = null;
      if (session === current && !current.ending) void markConnected(current);
    }, 750);
  }
}

async function bootEngine(current: OffscreenSession, mic: MediaStream): Promise<CallEngine> {
  const ice = await getIceServers();
  const engine = new CallEngine("callee", ice, {
    sendSignal: queueSignal,
    onRemoteStream: attachRemoteStream,
    onConnected: () => void markConnected(current),
    onEnded: (reason, detail) => void endSession(reason, detail),
    onQuality: () => {},
    onReconnecting: (reconnecting) => {
      if (session !== current || current.reconnecting === reconnecting) return;
      current.reconnecting = reconnecting;
      scheduleSignalReads(current);
      if (reconnecting) void pollSignals();
      publishCurrent();
    },
  });
  current.engine = engine;
  await engine.connect(mic);
  return engine;
}

async function acceptCall(callId: string, optimistic: { handle?: string | null; avatar?: string | null }): Promise<{ ok: boolean; reason?: string }> {
  if (session?.callId === callId) return { ok: true };
  if (session) await endSession("hangup", undefined, { notifyServer: false, terminalReason: "replaced" });

  session = {
    callId,
    call: null,
    peer: null,
    optimistic,
    keyRecord: null,
    signalKey: null,
    engine: null,
    lastSignalId: 0,
    muted: false,
    reconnecting: false,
    phase: "encrypting",
    connectedAtMs: null,
    connectedPosted: false,
    connectedAttempts: 0,
    connectedRetryTimer: null,
    maxDurationTimer: null,
    ending: false,
    audioLevel: null,
    audioTimer: null,
    pollTimer: null,
    signalRetryTimer: null,
    steps: ["session"],
  };
  publishCurrent();

  const activeRes = await apiFetch("/api/chat/calls/active").catch(() => null);
  if (!activeRes?.ok) {
    await endSession(undefined, undefined, { notifyServer: false, terminalReason: "active_unavailable" });
    return { ok: false, reason: "active_unavailable" };
  }
  const active = (await activeRes.json().catch(() => null)) as { call?: LiveCallDto | null; peer?: ActiveCallPeer | null } | null;
  if (!active?.call || active.call.id !== callId || !active.peer) {
    await endSession(undefined, undefined, { notifyServer: false, terminalReason: "stale" });
    return { ok: false, reason: "stale" };
  }
  const liveCall = active.call;
  const livePeer = active.peer;
  session.call = liveCall;
  session.peer = livePeer;
  markStep("active");
  publishCurrent();

  const keyRecord = await readMirroredKey();
  if (!keyRecord || !keyMatchesCalleeCall(keyRecord, liveCall)) {
    markStep("key_missing");
    await endSession(undefined, undefined, { notifyServer: false, terminalReason: "key_missing" });
    return { ok: false, reason: "key_missing" };
  }
  session.keyRecord = keyRecord;
  markStep("key_record");

  let acceptResult: Awaited<ReturnType<typeof executeCalleeAccept<LiveCallDto>>>;
  try {
    acceptResult = await executeCalleeAccept<LiveCallDto>({
      acquireMic: async () => {
        markStep("mic_start");
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
          video: false,
        });
        markStep("mic_granted");
        return stream;
      },
      isStillLive: () => session?.callId === callId && session.ending !== true,
      deriveKey: async () => {
        markStep("derive_start");
        const peerKeys = livePeer.publicKeys as Record<number, JsonWebKey> | undefined;
        const peerPublic = peerKeys?.[liveCall.callerKeyVersion];
        if (!peerPublic) return null;
        const key = await deriveConversationKey(
          keyRecord.privateKeyJwk,
          peerPublic,
          liveCall.conversationId,
          buildKeyPairTag(liveCall.callerId, liveCall.callerKeyVersion, liveCall.calleeId, liveCall.calleeKeyVersion),
        );
        markStep("derive_done");
        return key;
      },
      postAccept: async () => {
        markStep("accept_post_start");
        const res = await postJson(`/api/chat/calls/${callId}/accept`).catch(() => null);
        if (!res?.ok) return { ok: false };
        const data = (await res.json().catch(() => null)) as { call?: LiveCallDto } | null;
        markStep("accept_post_done");
        return data?.call ? { ok: true, call: data.call } : { ok: false };
      },
    });
  } catch {
    markStep("accept_error");
    await endSession(undefined, undefined, { notifyServer: false, terminalReason: "accept_failed" });
    return { ok: false, reason: "accept_failed" };
  }
  markStep(`accept_${acceptResult.status}`);

  if (session?.callId !== callId) return { ok: false, reason: "stale" };
  if (acceptResult.status !== "accepted" || !acceptResult.call || !acceptResult.key || !acceptResult.mic) {
    const reason = acceptResult.status === "mic_error" ? "mic" : acceptResult.status === "key_missing" ? "key_missing" : "accept_failed";
    if (acceptResult.status !== "stale") {
      await endSession(undefined, undefined, { notifyServer: false, terminalReason: reason });
    }
    return { ok: false, reason };
  }

  session.call = acceptResult.call;
  session.signalKey = acceptResult.key;
  try {
    const engine = await bootEngine(session, acceptResult.mic);
    if (session?.callId === callId && !session.ending && session.phase === "encrypting") {
      session.phase = "connecting";
      publishCurrent();
    }
    if (!session || session.callId !== callId || session.ending) return { ok: false, reason: "stale" };
    scheduleSignalReads(session);
    await pollSignals();
    if (session?.callId === callId && !engine.hasRemoteDescription()) {
      await sendSignal({ type: "renegotiate" }).catch(() => {});
      session.signalRetryTimer = setTimeout(() => {
        const current = session;
        if (current) current.signalRetryTimer = null;
        if (!current || current.callId !== callId || current.ending || current.engine !== engine) return;
        if ((current.phase === "connecting" || current.phase === "encrypting") && !engine.hasRemoteDescription()) {
          queueSignal({ type: "renegotiate" });
          void pollSignals();
        }
      }, 3_500);
    }
    publishCurrent();
    return { ok: true };
  } catch (error) {
    acceptResult.mic.getTracks().forEach((track) => track.stop());
    await endSession("failed", callFailureDetail(error), { terminalReason: "boot_failed" });
    return { ok: false, reason: "boot_failed" };
  }
}

/* Chromium does not expose reliable microphone permission state to offscreen documents. Visible
extension pages own permission acquisition; this document only attempts getUserMedia after that
visible grant or after a durable grant hint already exists. */

function offscreenDebugSnapshot(): Record<string, unknown> {
  return {
    active: session !== null,
    callId: session?.callId ?? null,
    phase: session?.phase ?? null,
    muted: session?.muted ?? false,
    hasPeerConnection: session?.engine !== null,
    lastSignalId: session?.lastSignalId ?? 0,
    steps: session?.steps ?? [],
    media: session?.engine?.mediaSnapshot() ?? null,
    remoteAudio: (() => {
      const audio = document.getElementById("remote-audio") as HTMLAudioElement | null;
      return audio
        ? { attached: audio.srcObject !== null, paused: audio.paused, readyState: audio.readyState }
        : null;
    })(),
  };
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (typeof message !== "object" || message === null) return;
  const type = (message as { type?: unknown }).type;
  if (type === OFFSCREEN_DEBUG_MESSAGE) {
    sendResponse?.({ ok: true, debug: offscreenDebugSnapshot() });
    return true;
  }
  if (type === OFFSCREEN_START_CALL_MESSAGE) {
    const callId = (message as { callId?: unknown }).callId;
    const optimistic = (message as { optimistic?: unknown }).optimistic;
    if (typeof callId !== "string" || !/^[0-9a-f-]{36}$/i.test(callId)) {
      sendResponse?.({ ok: false, reason: "invalid_call" });
      return true;
    }
    if (!acceptInFlight) {
      const promise = acceptCall(
        callId,
        typeof optimistic === "object" && optimistic !== null
          ? (optimistic as { handle?: string | null; avatar?: string | null })
          : {},
      ).finally(() => {
        acceptInFlight = null;
      });
      acceptInFlight = { callId, promise };
    }
    if (acceptInFlight.callId !== callId) {
      sendResponse?.({ ok: false, reason: "busy" });
      return true;
    }
    void acceptInFlight.promise.then((result) => sendResponse?.(result));
    return true;
  }
  if (type === OFFSCREEN_CONTROL_CALL_MESSAGE) {
    const action = (message as { action?: unknown }).action;
    const callId = (message as { callId?: unknown }).callId;
    if (session && callId === session.callId) {
      if (action === "TOGGLE_MUTE") {
        session.muted = !session.muted;
        session.engine?.setMuted(session.muted);
        publishCurrent();
      }
      if (action === "END") {
        void endSession("hangup", undefined, { terminalReason: "hangup" });
      }
    }
    sendResponse?.({ ok: true });
    return true;
  }
  if (type === OFFSCREEN_WIPE_KEYS_MESSAGE) {
    if (session) {
      session.keyRecord = null;
      session.signalKey = null;
    }
    sendResponse?.({ ok: true });
    return true;
  }
  if (type === OFFSCREEN_CLOSE_MESSAGE) {
    void endSession(undefined, undefined, { notifyServer: false, terminalReason: "closed" }).then(() => {
      sendResponse?.({ ok: true });
    });
    return true;
  }
});

// Harness-only inspection; no media, SDP, ciphertext, or key material is exposed.
(globalThis as Record<string, unknown>).__fazerOffscreenCallDebug = offscreenDebugSnapshot;
