import { afterEach, describe, expect, it, vi } from "vitest";
import { chatCallEndRequest } from "@/lib/api/contract";
import {
  CallEngine,
  HANDSHAKE_TIMEOUT_MS,
  IceCandidateBatcher,
  callErrorMessage,
  callFailureDetail,
  callMediaInstructions,
  callMediaNotice,
  classifyCallQuality,
  coalesceRequests,
  controlMessageKind,
  executeCalleeAccept,
  getIceServers,
  iceCandidatesFromPayload,
  resetIceServersCacheForTest,
  tuneOpusSdp,
} from "./call-engine";
import type { CallSignalPayload } from "@/lib/chat-crypto";

describe("tuneOpusSdp", () => {
  const baseSdp = [
    "v=0",
    "o=- 1 2 IN IP4 127.0.0.1",
    "s=-",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111 63",
    "a=rtpmap:111 opus/48000/2",
    "a=rtpmap:63 red/48000/2",
    "",
  ].join("\r\n");

  it("adds an opus fmtp line with inband FEC, DTX, bitrate cap and mono", () => {
    const tuned = tuneOpusSdp(baseSdp);
    expect(tuned).toContain("a=fmtp:111 useinbandfec=1;usedtx=1;maxaveragebitrate=32000;stereo=0");
    expect(tuned).not.toContain("a=fmtp:63");
  });

  it("merges into an existing opus fmtp line without dropping browser params", () => {
    const sdp = [
      "v=0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "a=rtpmap:111 opus/48000/2",
      "a=fmtp:111 minptime=10;useinbandfec=0",
      "",
    ].join("\r\n");
    const tuned = tuneOpusSdp(sdp);
    expect(tuned).toContain("minptime=10");
    // Existing useinbandfec=0 is kept (first occurrence wins in the SDP contract).
    expect(tuned).toMatch(/a=fmtp:111 minptime=10;useinbandfec=0;usedtx=1;maxaveragebitrate=32000;stereo=0/);
    expect(tuned.match(/a=fmtp:111/g)).toHaveLength(1);
  });

  it("leaves SDP without opus untouched", () => {
    const sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\na=rtpmap:0 PCMU/8000\r\n";
    expect(tuneOpusSdp(sdp)).toBe(sdp);
  });
});

describe("classifyCallQuality", () => {
  it("maps rtt/loss thresholds to good, fair and poor", () => {
    expect(classifyCallQuality({ rttMs: 80, packetLossPct: 0.5 })).toBe("good");
    expect(classifyCallQuality({ rttMs: 150, packetLossPct: 2 })).toBe("good");
    expect(classifyCallQuality({ rttMs: 200, packetLossPct: 3 })).toBe("fair");
    expect(classifyCallQuality({ rttMs: 300, packetLossPct: 5 })).toBe("fair");
    expect(classifyCallQuality({ rttMs: 450, packetLossPct: 1 })).toBe("poor");
    expect(classifyCallQuality({ rttMs: 80, packetLossPct: 12 })).toBe("poor");
  });
});

describe("callErrorMessage", () => {
  const named = (name: string) => {
    const err = new Error("boom");
    err.name = name;
    return err;
  };

  it("maps getUserMedia errors to specific 2-4 word labels", () => {
    expect(callErrorMessage(named("NotAllowedError"))).toBe("Allow microphone access");
    expect(callErrorMessage(named("SecurityError"))).toBe("Allow microphone access");
    expect(callErrorMessage(named("NotFoundError"))).toBe("No microphone found");
    expect(callErrorMessage(named("OverconstrainedError"))).toBe("No microphone found");
    expect(callErrorMessage(named("NotReadableError"))).toBe("Microphone is busy");
    expect(callErrorMessage(named("AbortError"))).toBe("Microphone is busy");
    expect(callErrorMessage(new Error("ICE_UNAVAILABLE"))).toBe("Call setup failed");
    expect(callErrorMessage(new Error("whatever"))).toBe("Call failed");
    expect(callErrorMessage("nope")).toBe("Call failed");
  });

  it("turns mic preflight failures into actionable retry guidance", () => {
    expect(callMediaNotice(named("NotAllowedError"))).toBe("Please turn on mic access");
    expect(callMediaNotice(named("SecurityError"))).toBe("Please turn on mic access");
    expect(callMediaNotice(named("NotFoundError"))).toBe("Connect a microphone, then retry");
    expect(callMediaNotice(named("NotReadableError"))).toBe("Close apps using the mic, then retry");
    expect(callMediaNotice(new Error("ICE_UNAVAILABLE"))).toBe("Call setup failed");
    expect(callMediaInstructions(named("NotAllowedError"))).toBe("Tap the settings or mic icon next to the website link at the top, switch Microphone ON and reload the page");
  });

  it("maps failures to server-side end_reason details", () => {
    expect(callFailureDetail(named("NotAllowedError"))).toBe("mic");
    expect(callFailureDetail(named("NotReadableError"))).toBe("mic");
    expect(callFailureDetail(new Error("ICE_UNAVAILABLE"))).toBe("ice_servers");
    expect(callFailureDetail(new Error("other"))).toBe("unknown");
  });
});

describe("getIceServers cache", () => {
  afterEach(() => {
    resetIceServersCacheForTest();
    vi.unstubAllGlobals();
  });

  const stubFetch = () => {
    const spy = vi.fn(async () =>
      new Response(JSON.stringify({ iceServers: [{ urls: "turn:example" }] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", spy);
    return spy;
  };

  it("reuses cached credentials within the TTL window", async () => {
    const spy = stubFetch();
    const first = await getIceServers();
    const second = await getIceServers();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it("dedupes concurrent fetches into one request", async () => {
    const spy = stubFetch();
    const [a, b] = await Promise.all([getIceServers(), getIceServers()]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it("refetches after the reuse window expires", async () => {
    const spy = stubFetch();
    const t0 = Date.now();
    await getIceServers(t0);
    // Inside the window (TTL 3600 s minus the 10 min safety margin): still cached.
    await getIceServers(t0 + 3_000_000 - 1_000);
    expect(spy).toHaveBeenCalledTimes(1);
    // Past the window: refetch.
    await getIceServers(t0 + 3_000_000 + 1_000);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe("IceCandidateBatcher", () => {
  it("flushes buffered candidates once after 60 ms", async () => {
    vi.useFakeTimers();
    try {
      const batches: RTCIceCandidateInit[][] = [];
      const batcher = new IceCandidateBatcher((c) => batches.push(c));
      batcher.push({ candidate: "a" });
      batcher.push({ candidate: "b" });
      batcher.push({ candidate: "c" });
      await vi.advanceTimersByTimeAsync(61);
      expect(batches).toEqual([[{ candidate: "a" }, { candidate: "b" }, { candidate: "c" }]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes immediately on end-of-candidates", () => {
    const batches: RTCIceCandidateInit[][] = [];
    const batcher = new IceCandidateBatcher((c) => batches.push(c));
    batcher.push({ candidate: "a" });
    batcher.push(null);
    expect(batches).toEqual([[{ candidate: "a" }]]);
  });
});

describe("iceCandidatesFromPayload", () => {
  it("reads the new batched payload", () => {
    const candidates = [{ candidate: "a" }, { candidate: "b" }];
    expect(iceCandidatesFromPayload({ type: "ice", candidates })).toEqual(candidates);
  });

  it("still reads the legacy single-candidate payload", () => {
    expect(iceCandidatesFromPayload({ type: "ice", candidate: { candidate: "a" } })).toEqual([{ candidate: "a" }]);
    expect(iceCandidatesFromPayload({ type: "ice", candidate: null })).toEqual([]);
  });
});

describe("coalesceRequests", () => {
  it("collapses bursts into one in-flight run plus one queued run", async () => {
    let running = 0;
    let runs = 0;
    const gate: { release?: () => void } = {};
    const trigger = coalesceRequests(
      () =>
        new Promise<void>((resolve) => {
          running++;
          runs++;
          gate.release = () => {
            running--;
            resolve();
          };
        }),
    );

    const flush = () => Promise.resolve().then(() => Promise.resolve());

    trigger();
    await flush();
    trigger();
    trigger();
    await flush();
    expect(running).toBe(1); // one in flight, the rest queued
    gate.release?.();
    await flush();
    expect(running).toBe(1); // exactly one queued re-run
    gate.release?.();
    await flush();
    expect(runs).toBe(2); // never more than in-flight + one queued
    trigger();
    await flush();
    expect(running).toBe(1);
  });
});

describe("chatCallEndRequest", () => {
  it("accepts reason alone and reason with a known failure detail", () => {
    expect(chatCallEndRequest.safeParse({}).success).toBe(true);
    expect(chatCallEndRequest.safeParse({ reason: "hangup" }).success).toBe(true);
    for (const detail of ["mic", "ice_servers", "ice", "signal", "unknown"]) {
      const parsed = chatCallEndRequest.safeParse({ reason: "failed", detail });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.detail).toBe(detail);
    }
  });

  it("rejects unknown detail and reason values", () => {
    expect(chatCallEndRequest.safeParse({ reason: "failed", detail: "explosion" }).success).toBe(false);
    expect(chatCallEndRequest.safeParse({ reason: "ragequit" }).success).toBe(false);
    expect(chatCallEndRequest.safeParse({ detail: "mic" }).success).toBe(true);
  });
});

describe("controlMessageKind", () => {
  it("recognizes a peer bye and ignores anything else", () => {
    expect(controlMessageKind(JSON.stringify({ t: "bye" }))).toBe("bye");
    expect(controlMessageKind(JSON.stringify({ t: "hello" }))).toBeNull();
    expect(controlMessageKind("bye")).toBeNull();
    expect(controlMessageKind("not json")).toBeNull();
    expect(controlMessageKind(undefined)).toBeNull();
    expect(controlMessageKind(new ArrayBuffer(4))).toBeNull();
  });
});

describe("executeCalleeAccept strict ordering", () => {
  const fakeStream = () => {
    const stop = vi.fn();
    return {
      stream: {
        getTracks: () => [{ stop }],
        getAudioTracks: () => [{ stop, enabled: true }],
      } as unknown as MediaStream,
      stop,
    };
  };

  it("starts key derivation while the mic prompt is open but never server-accepts after mic denial", async () => {
    const micErr = new Error("Permission denied");
    micErr.name = "NotAllowedError";
    const micControl: { reject?: (error: Error) => void } = {};
    let micStarted = false;
    const deriveKey = vi.fn(async () => ({} as CryptoKey));
    const postAccept = vi.fn(async () => ({ ok: true, call: { id: "call-1", status: "accepted" } }));

    const firstPromise = executeCalleeAccept({
      acquireMic: () => {
        micStarted = true;
        return new Promise<MediaStream>((_resolve, reject) => {
          micControl.reject = reject;
        });
      },
      isStillLive: () => true,
      deriveKey,
      postAccept,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(micStarted).toBe(true);
    expect(deriveKey).toHaveBeenCalledTimes(1);
    micControl.reject?.(micErr);
    const first = await firstPromise;
    expect(first.status).toBe("mic_error");
    expect(postAccept).not.toHaveBeenCalled();

    const { stream } = fakeStream();
    const retry = await executeCalleeAccept({
      acquireMic: async () => stream,
      isStillLive: () => true,
      deriveKey,
      postAccept,
    });
    expect(retry.status).toBe("accepted");
    expect(retry.call).toEqual({ id: "call-1", status: "accepted" });
    expect(postAccept).toHaveBeenCalledTimes(1);
  });

  it("stops mic tracks and aborts before server accept when E2EE key is locked/unavailable", async () => {
    const { stream, stop } = fakeStream();
    const postAccept = vi.fn(async () => ({ ok: true, call: { id: "call-1" } }));

    const result = await executeCalleeAccept({
      acquireMic: async () => stream,
      isStillLive: () => true,
      deriveKey: async () => null,
      postAccept,
    });

    expect(result.status).toBe("key_missing");
    expect(stop).toHaveBeenCalledTimes(1);
    expect(postAccept).not.toHaveBeenCalled();
  });

  it("aborts and releases mic if caller ends call while permission prompt is open", async () => {
    const { stream, stop } = fakeStream();
    let live = true;
    const postAccept = vi.fn(async () => ({ ok: true, call: { id: "call-1" } }));

    const result = await executeCalleeAccept({
      acquireMic: async () => {
        live = false;
        return stream;
      },
      isStillLive: () => live,
      deriveKey: async () => ({} as CryptoKey),
      postAccept,
    });

    expect(result.status).toBe("stale");
    expect(stop).toHaveBeenCalledTimes(1);
    expect(postAccept).not.toHaveBeenCalled();
  });
});

describe("CallEngine handshake watchdog & renegotiation", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function installFakeRtc() {
    class FakeRTCPeerConnection {
      signalingState: RTCSignalingState = "stable";
      connectionState: RTCPeerConnectionState = "new";
      iceConnectionState: RTCIceConnectionState = "new";
      localDescription: RTCSessionDescription | null = null;
      remoteDescription: RTCSessionDescription | null = null;
      sctp: { transport: { state: string; onstatechange: (() => void) | null } } | null = null;
      onicecandidate: ((e: RTCPeerConnectionIceEvent) => void) | null = null;
      ontrack: ((e: RTCTrackEvent) => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      private senders: { track: { stop: () => void } }[] = [];

      addTrack(track: { stop: () => void }) {
        this.senders.push({ track });
      }
      getSenders() {
        return this.senders;
      }
      createDataChannel() {
        return { readyState: "open", send: vi.fn(), close: vi.fn(), onmessage: null };
      }
      async createOffer() {
        return { type: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n" };
      }
      async createAnswer() {
        return { type: "answer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n" };
      }
      async setLocalDescription(desc: RTCSessionDescriptionInit) {
        if (desc.type === "rollback") {
          this.signalingState = "stable";
          this.localDescription = null;
          return;
        }
        this.localDescription = desc as RTCSessionDescription;
        this.signalingState = desc.type === "offer" ? "have-local-offer" : "stable";
      }
      async setRemoteDescription(desc: RTCSessionDescriptionInit) {
        this.remoteDescription = desc as RTCSessionDescription;
        this.signalingState = desc.type === "offer" ? "have-remote-offer" : "stable";
      }
      async addIceCandidate() {}
      async getStats() {
        return new Map();
      }
      close() {
        this.connectionState = "closed";
      }
    }
    vi.stubGlobal("RTCPeerConnection", FakeRTCPeerConnection);
    return FakeRTCPeerConnection;
  }

  const fakeMic = () =>
    ({
      getTracks: () => [{ stop: vi.fn() }],
      getAudioTracks: () => [{ stop: vi.fn(), enabled: true }],
    }) as unknown as MediaStream;

  it("times out stalled Exchanging encryption keys handshake instead of hanging forever", async () => {
    vi.useFakeTimers();
    installFakeRtc();
    const sent: CallSignalPayload[] = [];
    const onEnded = vi.fn();

    const engine = new CallEngine("caller", [{ urls: "stun:stun.example" }], {
      sendSignal: (p) => sent.push(p),
      onRemoteStream: vi.fn(),
      onConnected: vi.fn(),
      onEnded,
      onQuality: vi.fn(),
      onReconnecting: vi.fn(),
    });

    await engine.connect(fakeMic());
    await engine.makeOffer("offer");
    engine.markAnswered();

    await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS - 100);
    expect(onEnded).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(150);
    expect(onEnded).toHaveBeenCalledWith("failed", "ice");
    await engine.dispose();
  });

  it("emits fresh renegotiate offer on caller request and ignores duplicate answers in stable state", async () => {
    installFakeRtc();
    const sent: CallSignalPayload[] = [];
    const caller = new CallEngine("caller", [{ urls: "stun:stun.example" }], {
      sendSignal: (p) => sent.push(p),
      onRemoteStream: vi.fn(),
      onConnected: vi.fn(),
      onEnded: vi.fn(),
      onQuality: vi.fn(),
      onReconnecting: vi.fn(),
    });

    await caller.connect(fakeMic());
    await caller.makeOffer("offer");
    await caller.applyRemote({ type: "answer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" });
    // Duplicate answer while signalingState is already "stable" is safely ignored.
    await expect(
      caller.applyRemote({ type: "answer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }),
    ).resolves.toBeUndefined();

    // Refreshed callee sends bare { type: "renegotiate" } request -> caller sends fresh offer.
    await caller.applyRemote({ type: "renegotiate" });
    expect(sent.some((s) => s.type === "renegotiate" && Boolean(s.sdp))).toBe(true);
    await caller.dispose();
  });

  it("clears callee handshake watchdog once connected", async () => {
    vi.useFakeTimers();
    installFakeRtc();
    const onEnded = vi.fn();
    const onConnected = vi.fn();
    const callee = new CallEngine("callee", [{ urls: "stun:stun.example" }], {
      sendSignal: vi.fn(),
      onRemoteStream: vi.fn(),
      onConnected,
      onEnded,
      onQuality: vi.fn(),
      onReconnecting: vi.fn(),
    });

    await callee.connect(fakeMic());
    expect(callee.hasRemoteDescription()).toBe(false);
    await callee.applyRemote({ type: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" });
    expect(callee.hasRemoteDescription()).toBe(true);

    const pc = (callee as unknown as { pc: { connectionState: string; onconnectionstatechange?: () => void } }).pc;
    pc.connectionState = "connected";
    pc.onconnectionstatechange?.();
    expect(onConnected).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS + 1_000);
    expect(onEnded).not.toHaveBeenCalled();
    await callee.dispose();
  });
});
