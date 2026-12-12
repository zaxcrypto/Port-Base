import { describe, expect, it } from "vitest";
import type { CallOutcome } from "./call-context";
import {
  asExtensionCallAction,
  CALL_MAX_DURATION_SEC,
  CALL_RING_TIMEOUT_MS,
  CALL_WARNING_REMAINING_SEC,
  callElapsedSec,
  callRemainingSec,
  callIslandSnapshot,
  callStage,
  clockOffsetMs,
  formatCallDuration,
  incomingCallFromEvent,
  isCallDurationExceeded,
  isCallEndingSoon,
  islandMode,
  ringTimeoutRemainingMs,
  islandStatusText,
  outcomeText,
  waveformBarLevel,
} from "./call-log";

const outcome = (o: Partial<CallOutcome>): CallOutcome => ({
  status: "ended",
  detail: null,
  durationSec: null,
  peerName: "Ada",
  isOutgoing: true,
  canCallAgain: false,
  ...o,
});

describe("islandMode", () => {
  it("maps call phase and outcome to a single island mode", () => {
    expect(islandMode("idle", null)).toBe("hidden");
    expect(islandMode("incoming", null)).toBe("incoming");
    expect(islandMode("outgoing", null)).toBe("outgoing");
    expect(islandMode("connecting", null)).toBe("connecting");
    expect(islandMode("active", null)).toBe("active");
    expect(islandMode("active", outcome({}))).toBe("ended");
    expect(islandMode("idle", outcome({}))).toBe("ended");
  });
});

describe("callStage", () => {
  const base = {
    phase: "outgoing" as const,
    callCreated: false,
    callAccepted: false,
    ringAcked: false,
    dtlsConnected: false,
    timerSynced: false,
  };

  it("walks the caller ladder only on real events", () => {
    // POST in flight, no call row yet → Requesting.
    expect(callStage(base)).toBe("requesting");
    // Call row exists but the callee's device hasn't acked → Waiting.
    expect(callStage({ ...base, callCreated: true })).toBe("waiting");
    // Online-presence hints alone must NOT flip to Ringing.
    expect(callStage({ ...base, callCreated: true, ringAcked: false })).toBe("waiting");
    // call:delivered (device ack) → Ringing.
    expect(callStage({ ...base, callCreated: true, ringAcked: true })).toBe("ringing");
    // call:accepted → key exchange, not the timer.
    expect(callStage({ ...base, callCreated: true, callAccepted: true })).toBe("key_exchange");
    // DTLS transport up → Connecting while ICE finishes.
    expect(callStage({ ...base, callCreated: true, callAccepted: true, dtlsConnected: true })).toBe("connecting");
    // Server-stamped connectedAt arrived → live timer.
    expect(callStage({ ...base, callCreated: true, callAccepted: true, dtlsConnected: true, timerSynced: true })).toBe("live");
  });

  it("maps the callee's path", () => {
    expect(callStage({ ...base, phase: "incoming" })).toBe("incoming");
    // After accept, media setup shows the exchange ladder.
    expect(callStage({ ...base, phase: "connecting" })).toBe("key_exchange");
    expect(callStage({ ...base, phase: "connecting", dtlsConnected: true })).toBe("connecting");
    expect(callStage({ ...base, phase: "connecting", timerSynced: true })).toBe("live");
    // A locally-connected pc without the server stamp still says Connecting.
    expect(callStage({ ...base, phase: "active", dtlsConnected: true })).toBe("connecting");
    expect(callStage({ ...base, phase: "active", timerSynced: true })).toBe("live");
    expect(callStage({ ...base, phase: "idle" })).toBeNull();
  });
});

describe("islandStatusText", () => {
  it("labels every verified stage", () => {
    expect(islandStatusText({ stage: "incoming", reconnecting: false, durationSec: 0 })).toBe("Incoming call");
    expect(islandStatusText({ stage: "requesting", reconnecting: false, durationSec: 0 })).toBe("Requesting…");
    expect(islandStatusText({ stage: "waiting", reconnecting: false, durationSec: 0 })).toBe("Waiting…");
    expect(islandStatusText({ stage: "ringing", reconnecting: false, durationSec: 0 })).toBe("Ringing…");
    expect(islandStatusText({ stage: "key_exchange", reconnecting: false, durationSec: 0 })).toBe("Encrypting...");
    expect(islandStatusText({ stage: "connecting", reconnecting: false, durationSec: 0 })).toBe("Connecting…");
    expect(islandStatusText({ stage: "live", reconnecting: true, durationSec: 42 })).toBe("Reconnecting…");
    expect(islandStatusText({ stage: "live", reconnecting: false, durationSec: 192 })).toBe("3:12");
  });
});

describe("synced call timer", () => {
  it("computes elapsed seconds off the server stamp with clock correction", () => {
    const connectedAt = 1_000_000;
    expect(callElapsedSec(connectedAt, connectedAt + 12_345, 0)).toBe(12);
    // Local clock 2 s ahead of the server: offset pulls the reading back.
    expect(callElapsedSec(connectedAt, connectedAt + 12_345, -2_000)).toBe(10);
    // Never negative while the stamp is still in the "future".
    expect(callElapsedSec(connectedAt, connectedAt - 500, 0)).toBe(0);
  });

  it("derives the local→server offset from a serverNow stamp", () => {
    const now = Date.now();
    expect(clockOffsetMs(new Date(now - 2_000).toISOString(), now)).toBe(-2_000);
    expect(clockOffsetMs(new Date(now + 500).toISOString(), now)).toBe(500);
  });
});

describe("outcomeText", () => {
  it("renders terminal states the way a phone would", () => {
    expect(outcomeText(outcome({ status: "ended", durationSec: 192 }))).toBe("Call ended · 3:12");
    expect(outcomeText(outcome({ status: "ended" }))).toBe("Call ended");
    expect(outcomeText(outcome({ status: "declined" }))).toBe("Call declined");
    expect(outcomeText(outcome({ status: "missed", isOutgoing: true }))).toBe("No answer");
    expect(outcomeText(outcome({ status: "missed", isOutgoing: false }))).toBe("Missed call");
    expect(outcomeText(outcome({ status: "cancelled" }))).toBe("Call cancelled");
    expect(outcomeText(outcome({ status: "busy" }))).toBe("On another call");
    expect(outcomeText(outcome({ status: "failed", detail: "ice_servers" }))).toBe("Call setup failed");
    expect(outcomeText(outcome({ status: "failed", detail: "failed:mic" }))).toBe("Please turn on mic access");
    expect(outcomeText(outcome({ status: "failed" }))).toBe("Call failed");
  });
});

describe("formatCallDuration", () => {
  it("formats mm:ss and h:mm:ss", () => {
    expect(formatCallDuration(null)).toBeNull();
    expect(formatCallDuration(5)).toBe("0:05");
    expect(formatCallDuration(65)).toBe("1:05");
    expect(formatCallDuration(3723)).toBe("1:02:03");
  });
});

describe("waveformBarLevel", () => {
  it("flattens silence and scales speech symmetrically", () => {
    expect(waveformBarLevel(0, 0)).toBe(0.12);
    expect(waveformBarLevel(0.001, 2)).toBe(0.12);
    const center = waveformBarLevel(0.2, 2);
    const edge = waveformBarLevel(0.2, 0);
    expect(center).toBeGreaterThan(edge);
    expect(center).toBeLessThanOrEqual(1);
    expect(edge).toBeGreaterThanOrEqual(0.12);
    expect(waveformBarLevel(10, 2)).toBeLessThanOrEqual(1);
  });
});

describe("incomingCallFromEvent", () => {
  const jwk = { kty: "EC", x: "a", y: "b", crv: "P-256" } as JsonWebKey;
  const conv = {
    id: "conv-1",
    friend: {
      id: "peer-1",
      userId: "peer-1",
      name: "Ada",
      handle: "@ada",
      avatar: "https://example.invalid/a.png",
      publicKeys: { 2: jwk },
      activeKeyVersion: 2,
    },
  };
  const data = {
    call: {
      id: "call-1",
      status: "ringing",
      callerId: "peer-1",
      calleeId: "me",
      conversationId: "conv-1",
      callerKeyVersion: 2,
      calleeKeyVersion: 3,
      createdAt: "2026-11-29T12:00:00.000Z",
    },
  };

  it("builds the call + peer locally when every needed field is present", () => {
    const local = incomingCallFromEvent({ data, currentUserId: "me", conversations: [conv] });
    expect(local).not.toBeNull();
    expect(local?.call).toMatchObject({
      id: "call-1",
      conversationId: "conv-1",
      status: "ringing",
      callerId: "peer-1",
      calleeId: "me",
      callerKeyVersion: 2,
      calleeKeyVersion: 3,
      createdAt: "2026-11-29T12:00:00.000Z",
    });
    expect(local?.peer).toMatchObject({ id: "peer-1", name: "Ada", handle: "@ada", activeKeyVersion: 2 });
  });

  it("returns null for events aimed at someone else", () => {
    expect(incomingCallFromEvent({ data, currentUserId: "not-me", conversations: [conv] })).toBeNull();
  });

  it("returns null when the caller's key version is missing from the local cache", () => {
    const missing = { ...data, call: { ...data.call, callerKeyVersion: 9 } };
    expect(incomingCallFromEvent({ data: missing, currentUserId: "me", conversations: [conv] })).toBeNull();
  });

  it("returns null for unknown conversations, missing versions and non-ringing calls", () => {
    expect(incomingCallFromEvent({ data, currentUserId: "me", conversations: [] })).toBeNull();
    const noVer = { call: { ...data.call, callerKeyVersion: undefined } };
    expect(incomingCallFromEvent({ data: noVer, currentUserId: "me", conversations: [conv] })).toBeNull();
    const ended = { call: { ...data.call, status: "ended" } };
    expect(incomingCallFromEvent({ data: ended, currentUserId: "me", conversations: [conv] })).toBeNull();
    expect(incomingCallFromEvent({ data: {}, currentUserId: "me", conversations: [conv] })).toBeNull();
    expect(incomingCallFromEvent({ data: undefined, currentUserId: "me", conversations: [conv] })).toBeNull();
  });
});

describe("callIslandSnapshot", () => {
  const call = { id: "call-1" };
  const peer = { name: "Dev", handle: "@dev", avatar: "astro-bot" };

  it("hides the extension island only for idle and call-less phases", () => {
    expect(callIslandSnapshot({ phase: "idle", call, peer, connectedAtMs: null, muted: false })).toBeNull();
    expect(callIslandSnapshot({ phase: "active", call: null, peer, connectedAtMs: 5_000, muted: false })).toBeNull();
  });

  it("keeps incoming rings on the orb so they survive reload", () => {
    expect(callIslandSnapshot({ phase: "incoming", call, peer, connectedAtMs: null, muted: false })).toEqual({
      callId: "call-1",
      phase: "incoming",
      peerName: "Dev",
      peerHandle: "@dev",
      peerAvatar: "astro-bot",
      startedAtMs: null,
      muted: false,
    });
  });

  it("never broadcasts an incoming ring without a real peer identity to the orb", () => {
    // The exact ghost shape: no handle and either no name or the server's "Fazer user" fallback.
    expect(
      callIslandSnapshot({ phase: "incoming", call, peer: { name: "", handle: "", avatar: "" }, connectedAtMs: null, muted: false }),
    ).toBeNull();
    expect(
      callIslandSnapshot({ phase: "incoming", call, peer: { name: "Fazer user", handle: "", avatar: "" }, connectedAtMs: null, muted: false }),
    ).toBeNull();
    expect(
      callIslandSnapshot({ phase: "incoming", call, peer: { name: "Fazer user", handle: "Fazer user", avatar: "" }, connectedAtMs: null, muted: false }),
    ).toBeNull();
    expect(callIslandSnapshot({ phase: "incoming", call, peer: null, connectedAtMs: null, muted: false })).toBeNull();
    // A real display name alone is enough identity, and any real handle upgrades the same call.
    expect(
      callIslandSnapshot({ phase: "incoming", call, peer: { name: "Dev", handle: "", avatar: "" }, connectedAtMs: null, muted: false }),
    ).not.toBeNull();
    expect(
      callIslandSnapshot({ phase: "incoming", call, peer: { name: "Fazer user", handle: "@dev", avatar: "" }, connectedAtMs: null, muted: false }),
    ).not.toBeNull();
    // Post-accept phases are exempt: the user explicitly engaged with those calls.
    expect(
      callIslandSnapshot({ phase: "connecting", call, peer: { name: "", handle: "", avatar: "" }, connectedAtMs: null, muted: false }),
    ).not.toBeNull();
  });

  it("carries the server ring timestamp so reloads cannot restart the 45s orb TTL", () => {
    const createdAt = new Date(1_000_000).toISOString();
    expect(
      callIslandSnapshot({ phase: "incoming", call: { id: "call-1", createdAt }, peer, connectedAtMs: null, muted: false }),
    ).toMatchObject({ ringStartedAtMs: 1_000_000, peerHandle: "@dev" });
    expect(
      callIslandSnapshot({ phase: "connecting", call: { id: "call-1", createdAt }, peer, connectedAtMs: null, muted: false }),
    ).toMatchObject({ ringStartedAtMs: 1_000_000 });
  });

  it("publishes connecting/outgoing without a timer stamp", () => {
    expect(
      callIslandSnapshot({ phase: "connecting", call, peer, connectedAtMs: 5_000, muted: false }),
    ).toEqual({
      callId: "call-1",
      phase: "connecting",
      peerName: "Dev",
      peerHandle: "@dev",
      peerAvatar: "astro-bot",
      startedAtMs: null,
      muted: false,
    });
    expect(
      callIslandSnapshot({ phase: "connecting", call, peer, connectedAtMs: 5_000, muted: false, stage: "key_exchange" }),
    ).toMatchObject({ phase: "encrypting", startedAtMs: null });
    expect(
      callIslandSnapshot({ phase: "outgoing", call, peer: null, connectedAtMs: null, muted: false }),
    ).toMatchObject({ phase: "outgoing", peerName: "", startedAtMs: null });
  });

  it("publishes the server-stamped connect time and mute for active calls", () => {
    expect(
      callIslandSnapshot({ phase: "active", call, peer, connectedAtMs: 42_000, muted: true }),
    ).toMatchObject({ phase: "active", startedAtMs: 42_000, muted: true });
  });

  it("carries actionable accept failure labels for the extension pill", () => {
    expect(
      callIslandSnapshot({
        phase: "incoming",
        call,
        peer,
        connectedAtMs: null,
        muted: false,
        errorLabel: "Microphone permission required",
      }),
    ).toMatchObject({ phase: "incoming", errorLabel: "Microphone permission required" });
  });
});

describe("asExtensionCallAction", () => {
  it("accepts only the four island actions with a proper callId", () => {
    expect(asExtensionCallAction(null)).toBeNull();
    expect(asExtensionCallAction({ action: "PAUSE" })).toBeNull();
    expect(asExtensionCallAction({ action: "ACCEPT" })).toEqual({ action: "ACCEPT", callId: null });
    expect(asExtensionCallAction({ action: "END", callId: "call-9" })).toEqual({ action: "END", callId: "call-9" });
    expect(asExtensionCallAction({ action: "TOGGLE_MUTE", callId: 5 })).toEqual({ action: "TOGGLE_MUTE", callId: null });
    expect(asExtensionCallAction({ action: "DECLINE", callId: "call-3" })).toEqual({ action: "DECLINE", callId: "call-3" });
  });
});

describe("bounded call lifetimes", () => {
  it("uses a 45 second ring timeout", () => {
    expect(CALL_RING_TIMEOUT_MS).toBe(45_000);
  });

  it("computes remaining ring time from the server creation stamp with a local fallback", () => {
    const createdAt = new Date(100_000).toISOString();
    expect(ringTimeoutRemainingMs(createdAt, 110_000, 200_000)).toBe(35_000);
    expect(ringTimeoutRemainingMs(createdAt, 145_000, 200_000)).toBe(0);
    expect(ringTimeoutRemainingMs(undefined, 110_000, 100_000)).toBe(35_000);
    expect(ringTimeoutRemainingMs("not-a-date", 110_000, 100_000)).toBe(35_000);
  });

  it("uses a five minute active-call maximum", () => {
    expect(CALL_MAX_DURATION_SEC).toBe(300);
    expect(CALL_WARNING_REMAINING_SEC).toBe(30);
  });

  it("marks only the final 30 seconds as ending soon", () => {
    expect(isCallEndingSoon(269)).toBe(false);
    expect(isCallEndingSoon(270)).toBe(true);
    expect(isCallEndingSoon(299)).toBe(true);
    expect(isCallEndingSoon(300)).toBe(false);
  });

  it("detects the hard cutoff and computes remaining seconds", () => {
    expect(isCallDurationExceeded(299.9)).toBe(false);
    expect(isCallDurationExceeded(300)).toBe(true);
    expect(callRemainingSec(0)).toBe(300);
    expect(callRemainingSec(270)).toBe(30);
    expect(callRemainingSec(299.9)).toBe(1);
    expect(callRemainingSec(300)).toBe(0);
  });
});
