"use client";


/** The plaintext signal envelope shared with apps/web/src/lib/chat-crypto.ts. */
export interface CallSignalPayload {
  type: "offer" | "answer" | "ice" | "renegotiate";
  sdp?: string;
  candidate?: RTCIceCandidateInit | null;
  candidates?: RTCIceCandidateInit[];
}

/** Website origin, injected at build time. */
declare const WEB_ORIGIN: string;

/**
 * The browser half of a Fazer voice call: getUserMedia audio, a max-bundle RTCPeerConnection,
 * trickle ICE over the encrypted signal route, Opus tuned for speech, and an ICE-restart path
 * for dead connections. Everything WebRTC lives here so the provider stays declarative.
 */

export type CallRole = "caller" | "callee";
export type CallQuality = "good" | "fair" | "poor";

export interface EngineCallbacks {
  /** Encrypted-and-send one signalling payload; the provider owns encryption + transport. */
  sendSignal: (payload: CallSignalPayload) => void;
  onRemoteStream: (stream: MediaStream) => void;
  onConnected: () => void;
  /** "hangup" for a local end, "timeout" when ringing outlived the ring window, "failed" when ICE gave up. */
  onEnded: (reason: "hangup" | "timeout" | "failed", detail?: CallFailureDetail) => void;
  onQuality: (quality: CallQuality) => void;
  onReconnecting: (reconnecting: boolean) => void;
  /** DTLS transport reached "connected", keys exchanged, ICE still finishing. */
  onSetupStage?: (stage: "ice") => void;
}

/** Parses the tiny control channel protocol; only {"t":"bye"} is meaningful today. */
export function controlMessageKind(data: unknown): "bye" | null {
  try {
    const parsed = JSON.parse(typeof data === "string" ? data : "") as { t?: string };
    return parsed.t === "bye" ? "bye" : null;
  } catch {
    return null;
  }
}

export const RING_TIMEOUT_MS = 45_000;
export const MAX_CALL_DURATION_MS = 5 * 60 * 1000;
export const HANDSHAKE_TIMEOUT_MS = 10_000;
const DISCONNECT_GRACE_MS = 3_000;
/** A disconnected transport gets one bounded recovery window, then the call is terminal. */
const DISCONNECT_FAILURE_MS = 10_000;

/**
 * Rewrites an SDP so the Opus codec carries in-band FEC, DTX, a 32kbps cap and mono output,
 * the standard recipe for voice. Non-Opus payloads and non-audio sections pass through untouched.
 */
export function tuneOpusSdp(sdp: string): string {
  const lines = sdp.split("\r\n");
  const opusPts = new Set<string>();
  for (const line of lines) {
    const match = /^a=rtpmap:(\d+) opus\/48000/i.exec(line.trim());
    if (match) opusPts.add(match[1]);
  }
  if (opusPts.size === 0) return sdp;

  const fmtp = "useinbandfec=1;usedtx=1;maxaveragebitrate=32000;stereo=0";
  const out: string[] = [];
  for (const line of lines) {
    const existing = /^a=fmtp:(\d+) (.*)$/.exec(line.trim());
    if (existing && opusPts.has(existing[1])) {
      // Keep any parameters the browser already chose, then ensure ours are present.
      const params = existing[2]
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean);
      const wanted = ["useinbandfec=1", "usedtx=1", "maxaveragebitrate=32000", "stereo=0"].filter(
        (w) => !params.some((p) => p.startsWith(w.split("=")[0])),
      );
      out.push(`a=fmtp:${existing[1]} ${[...params, ...wanted].join(";")}`);
      continue;
    }
    out.push(line);
    const rtpmap = /^a=rtpmap:(\d+) opus\/48000/i.exec(line.trim());
    if (rtpmap && !lines.some((l) => l.trim().startsWith(`a=fmtp:${rtpmap[1]} `))) {
      out.push(`a=fmtp:${rtpmap[1]} ${fmtp}`);
    }
  }
  return out.join("\r\n");
}

/** Maps RTT + packet loss to a 3-dot quality for the call screen. */
export function classifyCallQuality({ rttMs, packetLossPct }: { rttMs: number; packetLossPct: number }): CallQuality {
  if (rttMs <= 150 && packetLossPct <= 2) return "good";
  if (rttMs <= 300 && packetLossPct <= 5) return "fair";
  return "poor";
}

/** The voice track constraints both parties use. */
const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  video: false,
};

/** Acquires the microphone up front so callers/callees only hit the API once audio works. */
export async function acquireMicrophone(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
}

/**
 * A 2-4-word, user-facing reason for a failed call. Pure: takes whatever the
 * getUserMedia/fetch/WebRTC layer threw and returns a design-system label.
 */
export function callErrorMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : String(err);
  if (name === "NotAllowedError" || name === "SecurityError") return "Allow microphone access";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone found";
  if (name === "NotReadableError" || name === "AbortError") return "Microphone is busy";
  if (message === "ICE_UNAVAILABLE") return "Call setup failed";
  return "Call failed";
}

/** Actionable microphone guidance shown while the user can fix the problem and retry. */
export function callMediaNotice(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Please turn on mic access";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "Connect a microphone, then retry";
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return "Close apps using the mic, then retry";
  }
  return callErrorMessage(err);
}

/** Longer step-by-step recovery copy for the follow-up toast. */
export function callMediaInstructions(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Tap the settings or mic icon next to the website link at the top, switch Microphone ON and reload the page";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "Connect a microphone to this device, then reload the page";
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return "Close any other app using the microphone, then try again";
  }
  return callErrorMessage(err);
}

/** Server-side end_reason detail for a failed call (endCall stores it as `failed:<detail>`). */
export type CallFailureDetail = "mic" | "ice_servers" | "ice" | "signal" | "unknown";

/** Maps a thrown error to the failure detail reported on `endCall`. */
export function callFailureDetail(err: unknown): CallFailureDetail {
  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : String(err);
  if (message === "ICE_UNAVAILABLE") return "ice_servers";
  if (["NotAllowedError", "SecurityError", "NotFoundError", "OverconstrainedError", "NotReadableError", "AbortError"].includes(name)) {
    return "mic";
  }
  return "unknown";
}

export class CallEngine {
  private pc: RTCPeerConnection | null = null;
  private ctlChannel: RTCDataChannel | null = null;
  private localStream: MediaStream | null = null;
  private pendingRemoteIce: RTCIceCandidateInit[] = [];
  private remoteIceEnded = false;
  private batcher: IceCandidateBatcher | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private ringTimer: ReturnType<typeof setTimeout> | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectFailureTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeLock: { release: () => Promise<void> } | null = null;
  private lastBytesReceived = 0;
  private lastPacketsLost = 0;
  private lastPacketsReceived = 0;
  private hasRemoteOffer = false;
  private connected = false;
  private ended = false;

  constructor(
    private readonly role: CallRole,
    private readonly iceServers: RTCIceServer[],
    private readonly cb: EngineCallbacks,
  ) {}

  hasRemoteDescription(): boolean {
    return this.hasRemoteOffer || Boolean(this.pc?.remoteDescription);
  }

  /** Non-secret media/transport snapshot used by extension verification; no SDP or key material. */
  mediaSnapshot(): {
    localAudioTracks: Array<{ readyState: string; enabled: boolean; muted: boolean }>;
    connectionState: string | null;
    iceConnectionState: string | null;
    signalingState: string | null;
  } {
    return {
      localAudioTracks: (this.localStream?.getAudioTracks() ?? []).map((track) => ({
        readyState: track.readyState,
        enabled: track.enabled,
        muted: track.muted,
      })),
      connectionState: this.pc?.connectionState ?? null,
      iceConnectionState: this.pc?.iceConnectionState ?? null,
      signalingState: this.pc?.signalingState ?? null,
    };
  }

  /** Microphone up (or reuse a pre-acquired stream), PeerConnection up, local tracks in. */
  async connect(existingStream?: MediaStream): Promise<void> {
    this.localStream = existingStream ?? (await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS));
    const pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: "max-bundle" });
    this.pc = pc;
    for (const track of this.localStream.getAudioTracks()) pc.addTrack(track, this.localStream);

    this.batcher = new IceCandidateBatcher((candidates) => {
      this.cb.sendSignal({ type: "ice", candidates });
    });
    pc.onicecandidate = (event) => {
      this.batcher?.push(event.candidate ? event.candidate.toJSON() : null);
    };
    pc.ontrack = (event) => {
      const [stream] = event.streams;
      if (stream) this.cb.onRemoteStream(stream);
    };
    pc.oniceconnectionstatechange = () => this.handleIceState();
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        this.markConnectedState();
      }
      if (pc.connectionState === "failed") this.cb.onEnded("failed", "ice");
      if (pc.connectionState === "closed" && !this.ended) {
        // A closed transport is terminal, end now instead of waiting for a timeout.
        this.cb.onEnded("hangup");
      }
    };

    // "ctl": a negotiated data channel for instant peer-to-peer control messages
    // (a {"t":"bye"} reaches the other side in one RTT, far ahead of the SSE backup).
    const ctl = pc.createDataChannel("ctl", { negotiated: true, id: 0 });
    ctl.onmessage = (event) => {
      if (controlMessageKind(event.data) === "bye") this.cb.onEnded("hangup");
    };
    this.ctlChannel = ctl;

    // Watch the DTLS transport: "connected" means the key exchange finished while
    // ICE may still be settling, the UI flips "Exchanging keys…" → "Connecting…".
    const transport = pc.sctp?.transport ?? pc.getSenders()[0]?.transport ?? null;
    if (transport) {
      transport.onstatechange = () => {
        if (transport.state === "connected") this.cb.onSetupStage?.("ice");
      };
      if (transport.state === "connected") this.cb.onSetupStage?.("ice");
    }

    if (this.role === "callee") {
      this.startHandshakeWatchdog();
    }

    this.statsTimer = setInterval(() => void this.pollStats(), 2_000);
    void this.acquireWakeLock();
  }

  /** Tell the peer we're hanging up over the fast path, one datagram, no server. */
  sendBye(): void {
    try {
      if (this.ctlChannel?.readyState === "open") {
        this.ctlChannel.send(JSON.stringify({ t: "bye" }));
      }
    } catch {
      /* best effort */
    }
  }

  /** Caller path: tuned offer → encrypted signal. */
  async makeOffer(kind: "offer" | "renegotiate" = "offer"): Promise<void> {
    const pc = this.requirePc();
    const offer = await pc.createOffer({ iceRestart: kind === "renegotiate" });
    offer.sdp = tuneOpusSdp(offer.sdp ?? "");
    await pc.setLocalDescription(offer);
    this.cb.sendSignal({ type: kind, sdp: pc.localDescription?.sdp ?? offer.sdp });
    if (kind === "offer") {
      this.ringTimer = setTimeout(() => this.cb.onEnded("timeout"), RING_TIMEOUT_MS);
    }
  }

  /** Callee path: wait for the offer signal, then answer. */
  async applyRemote(payload: CallSignalPayload): Promise<void> {
    const pc = this.requirePc();
    if (payload.type === "ice") {
      const candidates = iceCandidatesFromPayload(payload);
      const ended = payload.candidate === null; // legacy end-of-candidates marker
      if (pc.remoteDescription) {
        for (const candidate of candidates) {
          await pc.addIceCandidate(candidate).catch(() => {});
        }
        if (ended) await pc.addIceCandidate(null).catch(() => {});
      } else {
        this.pendingRemoteIce.push(...candidates);
        this.remoteIceEnded ||= ended;
      }
      return;
    }
    if (payload.type === "renegotiate" && !payload.sdp) {
      if (this.role === "caller") {
        await this.makeOffer("renegotiate");
      }
      return;
    }
    if (!payload.sdp) return;
    if (payload.type === "offer" || payload.type === "renegotiate") {
      if (pc.signalingState !== "stable") {
        await pc.setLocalDescription({ type: "rollback" }).catch(() => undefined);
      }
      await pc.setRemoteDescription({ type: "offer", sdp: payload.sdp });
      this.hasRemoteOffer = true;
      await this.flushPendingIce();
      if (this.role === "callee") {
        const answer = await pc.createAnswer();
        answer.sdp = tuneOpusSdp(answer.sdp ?? "");
        await pc.setLocalDescription(answer);
        this.cb.sendSignal({ type: "answer", sdp: pc.localDescription?.sdp ?? answer.sdp });
      }
      return;
    }
    if (payload.type === "answer" && this.role === "caller") {
      if (pc.signalingState !== "have-local-offer") return;
      await pc.setRemoteDescription({ type: "answer", sdp: payload.sdp });
      this.hasRemoteOffer = true;
      await this.flushPendingIce();
      if (this.ringTimer) {
        clearTimeout(this.ringTimer);
        this.ringTimer = null;
      }
    }
  }

  markAnswered(handshakeTimeoutMs = HANDSHAKE_TIMEOUT_MS): void {
    if (this.ringTimer) {
      clearTimeout(this.ringTimer);
      this.ringTimer = null;
    }
    if (!this.connected && !this.ended) {
      this.startHandshakeWatchdog(handshakeTimeoutMs);
    }
  }

  setMuted(muted: boolean): void {
    this.localStream?.getAudioTracks().forEach((track) => {
      track.enabled = !muted;
    });
  }

  /** One of our hangups or any failure path: stop tracks, close the pc, release the wake lock. */
  async dispose(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.clearReconnectWatch();
    this.clearHandshakeWatchdog();
    if (this.ringTimer) clearTimeout(this.ringTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.batcher?.flushNow();
    this.batcher = null;
    this.ctlChannel?.close();
    this.ctlChannel = null;
    this.localStream?.getTracks().forEach((track) => track.stop());
    this.pc?.getSenders().forEach((sender) => sender.track?.stop());
    this.pc?.close();
    this.pc = null;
    this.localStream = null;
    await this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
  }

  private markConnectedState(): void {
    this.connected = true;
    this.clearReconnectWatch();
    this.clearHandshakeWatchdog();
    this.cb.onConnected();
  }

  private startHandshakeWatchdog(timeoutMs = HANDSHAKE_TIMEOUT_MS): void {
    this.clearHandshakeWatchdog();
    if (this.connected || this.ended) return;
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (!this.connected && !this.ended) {
        this.cb.onEnded("failed", "ice");
      }
    }, timeoutMs);
  }

  private clearHandshakeWatchdog(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private handleIceState(): void {
    const pc = this.pc;
    if (!pc) return;
    if (pc.iceConnectionState === "failed") {
      // A failed check never recovers on its own; caller restarts ICE and renegotiates.
      if (this.role === "caller") void this.makeOffer("renegotiate").catch(() => this.cb.onEnded("failed", "ice"));
      else this.cb.onEnded("failed", "ice");
      return;
    }
    if (pc.iceConnectionState === "disconnected") {
      this.cb.onReconnecting(true);
      if (!this.disconnectTimer) {
        this.disconnectTimer = setTimeout(() => {
          if (this.role === "caller") {
            void this.makeOffer("renegotiate").catch(() => this.cb.onEnded("failed", "ice"));
          }
        }, DISCONNECT_GRACE_MS);
      }
      if (!this.disconnectFailureTimer) {
        this.disconnectFailureTimer = setTimeout(() => {
          this.disconnectFailureTimer = null;
          if (!this.ended) this.cb.onEnded("failed", "ice");
        }, DISCONNECT_FAILURE_MS);
      }
      return;
    }
    if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
      this.cb.onReconnecting(false);
      this.markConnectedState();
    }
  }

  private clearReconnectWatch(): void {
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (this.disconnectFailureTimer) {
      clearTimeout(this.disconnectFailureTimer);
      this.disconnectFailureTimer = null;
    }
  }

  private async flushPendingIce(): Promise<void> {
    const pc = this.requirePc();
    const queued = this.pendingRemoteIce.splice(0);
    for (const candidate of queued) {
      await pc.addIceCandidate(candidate).catch(() => {});
    }
    if (this.remoteIceEnded) {
      this.remoteIceEnded = false;
      await pc.addIceCandidate(null).catch(() => {});
    }
  }

  /**
   * Remote speech energy (0..1) from inbound-rtp stats, the waveform meter's honest
   * data source, so no AudioContext analyser has to sit on the call stream.
   */
  async getRemoteAudioLevel(): Promise<number | null> {
    const pc = this.pc;
    if (!pc) return null;
    try {
      const stats = await pc.getStats();
      let level: number | null = null;
      stats.forEach((report) => {
        const inbound = report as { type?: string; kind?: string; audioLevel?: number };
        if (inbound.type === "inbound-rtp" && inbound.kind === "audio" && typeof inbound.audioLevel === "number") {
          level = Math.max(level ?? 0, inbound.audioLevel);
        }
      });
      return level;
    } catch {
      return null;
    }
  }

  private async pollStats(): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    try {
      const stats = await pc.getStats();
      let rttMs = 0;
      let packetsLost = 0;
      let packetsReceived = 0;
      stats.forEach((report) => {
        if (report.type === "candidate-pair" && report.state === "succeeded" && report.nominated) {
          rttMs = Math.max(rttMs, (report.currentRoundTripTime ?? 0) * 1000);
        }
        if (report.type === "inbound-rtp" && report.kind === "audio") {
          packetsLost = report.packetsLost ?? 0;
          packetsReceived = report.packetsReceived ?? 0;
        }
      });
      const lossDelta = packetsLost - this.lastPacketsLost;
      const recvDelta = packetsReceived - this.lastPacketsReceived;
      this.lastPacketsLost = packetsLost;
      this.lastPacketsReceived = packetsReceived;
      const total = lossDelta + recvDelta;
      const packetLossPct = total > 0 ? (lossDelta / total) * 100 : 0;
      if (packetsReceived !== this.lastBytesReceived || rttMs > 0) {
        this.cb.onQuality(classifyCallQuality({ rttMs, packetLossPct }));
      }
    } catch {
      /* stats are best-effort */
    }
  }

  private async acquireWakeLock(): Promise<void> {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
      };
      this.wakeLock = (await nav.wakeLock?.request("screen")) ?? null;
    } catch {
      this.wakeLock = null;
    }
  }

  private requirePc(): RTCPeerConnection {
    if (!this.pc) throw new Error("Call engine not connected");
    return this.pc;
  }
}

/** Fetches fresh TURN/STUN servers; throws when the ICE route refused. */
export async function fetchIceServers(): Promise<RTCIceServer[]> {
  const res = await fetch(`${WEB_ORIGIN}/api/chat/calls/ice`, {
    cache: "no-store",
    credentials: "include",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error("ICE_UNAVAILABLE");
  const data = (await res.json()) as { iceServers: RTCIceServer[] };
  return data.iceServers;
}

const ICE_TTL_MS = 3_600_000;
/** Reuse credentials until 10 min before their 1 h TTL, so a call never starts on stale TURN auth. */
const ICE_REUSE_MS = ICE_TTL_MS - 600_000;
let iceCache: { servers: RTCIceServer[]; expiresAt: number } | null = null;
let iceInflight: Promise<RTCIceServer[]> | null = null;

/** Cached ICE servers: one fetch per TTL window, deduped while a fetch is in flight. */
export function getIceServers(now = Date.now()): Promise<RTCIceServer[]> {
  if (iceCache && iceCache.expiresAt > now) return Promise.resolve(iceCache.servers);
  if (!iceInflight) {
    iceInflight = fetchIceServers()
      .then((servers) => {
        iceCache = { servers, expiresAt: Date.now() + ICE_REUSE_MS };
        return servers;
      })
      .finally(() => {
        iceInflight = null;
      });
  }
  return iceInflight;
}

/** Warms the ICE cache ahead of a call so connect() never waits on the credentials route. */
export function prewarmIceServers(): void {
  void getIceServers().catch(() => undefined);
}

/** Test hook: clears the module-level ICE cache. */
export function resetIceServersCacheForTest(): void {
  iceCache = null;
  iceInflight = null;
}

/**
 * Buffers trickle-ICE candidates and emits them as one batch: either 60 ms after the
 * first candidate or immediately on end-of-candidates (`push(null)`).
 */
export class IceCandidateBatcher {
  private queue: RTCIceCandidateInit[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly flush: (candidates: RTCIceCandidateInit[]) => void) {}

  push(candidate: RTCIceCandidateInit | null): void {
    if (candidate === null) {
      // End-of-candidates: nothing left to wait for, flush what we have.
      this.flushNow();
      return;
    }
    this.queue.push(candidate);
    if (!this.timer) {
      this.timer = setTimeout(() => this.flushNow(), 60);
    }
  }

  flushNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const batch = this.queue.splice(0);
    if (batch.length) this.flush(batch);
  }
}

/** Normalizes an incoming ice payload: new `candidates[]` batch or legacy single `candidate`. */
export function iceCandidatesFromPayload(payload: CallSignalPayload): RTCIceCandidateInit[] {
  if (payload.candidates) return payload.candidates;
  if (payload.candidate) return [payload.candidate];
  return [];
}

/**
 * Coalesces repeat requests into one in-flight run plus at most one queued run,
 * SSE hints can arrive faster than a fetch resolves.
 */
export function coalesceRequests(run: () => Promise<unknown>): () => void {
  let inFlight = false;
  let queued = false;
  const fire = () => {
    inFlight = true;
    queued = false;
    void Promise.resolve()
      .then(run)
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (queued) fire();
      });
  };
  return () => {
    if (inFlight) {
      queued = true;
      return;
    }
    fire();
  };
}

export interface CalleeAcceptStepResult<TCall> {
  status: "accepted" | "mic_error" | "key_missing" | "stale" | "accept_failed";
  call?: TCall;
  key?: CryptoKey;
  mic?: MediaStream;
  error?: unknown;
}

/**
 * Enforces strict callee accept ordering so the server call row is NEVER flipped
 * to `accepted` before both local microphone audio AND the E2EE signal key exist.
 */
export async function executeCalleeAccept<TCall>(opts: {
  acquireMic: () => Promise<MediaStream>;
  isStillLive: () => boolean;
  deriveKey: () => Promise<CryptoKey | null>;
  postAccept: () => Promise<{ ok: boolean; call?: TCall }>;
}): Promise<CalleeAcceptStepResult<TCall>> {
  // Start the two independent slow paths together. A permission prompt can take seconds and
  // ECDH/HKDF can take hundreds of milliseconds; serializing them was pure connect latency.
  // The server accept below still waits for both successful results and a live call row.
  const micPromise = Promise.resolve().then(() => opts.acquireMic());
  const keyPromise = Promise.resolve().then(() => opts.deriveKey()).catch(() => null);

  let mic: MediaStream;
  try {
    mic = await micPromise;
  } catch (error) {
    return { status: "mic_error", error };
  }
  const stopMic = () => mic.getTracks().forEach((track) => track.stop());

  if (!opts.isStillLive()) {
    stopMic();
    return { status: "stale" };
  }

  const key = await keyPromise;
  if (!key) {
    stopMic();
    return { status: "key_missing" };
  }

  if (!opts.isStillLive()) {
    stopMic();
    return { status: "stale" };
  }

  const res = await opts.postAccept();
  if (!res.ok || !res.call) {
    stopMic();
    return { status: "accept_failed" };
  }

  if (!opts.isStillLive()) {
    stopMic();
    return { status: "stale" };
  }

  return { status: "accepted", call: res.call, key, mic };
}
