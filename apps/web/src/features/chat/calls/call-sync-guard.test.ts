import { describe, expect, it } from "vitest";
import {
  computeCallPollBackoffMs,
  isMonotonicCallTransition,
  parseCallSyncEvent,
} from "./call-sync-guard";

describe("call-sync-guard", () => {
  it("enforces monotonic forward call phase transitions for the same call", () => {
    expect(isMonotonicCallTransition("idle", "incoming", true)).toBe(true);
    expect(isMonotonicCallTransition("incoming", "connecting", true)).toBe(true);
    expect(isMonotonicCallTransition("connecting", "active", true)).toBe(true);
    expect(isMonotonicCallTransition("active", "ended", true)).toBe(true);

    // Regressions and resurrections are strictly rejected.
    expect(isMonotonicCallTransition("connecting", "incoming", true)).toBe(false);
    expect(isMonotonicCallTransition("active", "incoming", true)).toBe(false);
    expect(isMonotonicCallTransition("active", "connecting", true)).toBe(false);
    expect(isMonotonicCallTransition("ended", "incoming", true)).toBe(false);
    expect(isMonotonicCallTransition("ended", "active", true)).toBe(false);
    expect(isMonotonicCallTransition("ended", "ended", true)).toBe(true);
  });

  it("allows a new call only from idle or ended", () => {
    expect(isMonotonicCallTransition("idle", "incoming", false)).toBe(true);
    expect(isMonotonicCallTransition("ended", "incoming", false)).toBe(true);
    expect(isMonotonicCallTransition("active", "incoming", false)).toBe(false);
    expect(isMonotonicCallTransition("active", "ended", false)).toBe(true);
  });

  it("computes bounded exponential backoff with jitter", () => {
    expect(computeCallPollBackoffMs(0)).toBe(0);
    expect(computeCallPollBackoffMs(1, () => 0.5)).toBe(3_000);
    expect(computeCallPollBackoffMs(2, () => 0.5)).toBe(6_000);
    expect(computeCallPollBackoffMs(3, () => 0.5)).toBe(12_000);
    expect(computeCallPollBackoffMs(4, () => 0.5)).toBe(24_000);
    expect(computeCallPollBackoffMs(10, () => 1)).toBe(24_000);
    expect(computeCallPollBackoffMs(1, () => 0)).toBe(2_400);
  });

  it("parses valid call sync envelopes and rejects malformed input", () => {
    const valid = parseCallSyncEvent(
      JSON.stringify({
        type: "call-transition",
        callId: "call-123",
        phase: "ended",
        updatedAt: 1700000000000,
        ownerTabId: "tab-a",
      }),
    );
    expect(valid).toEqual({
      type: "call-transition",
      callId: "call-123",
      phase: "ended",
      updatedAt: 1700000000000,
      ownerTabId: "tab-a",
    });
    expect(parseCallSyncEvent("not-json")).toBeNull();
    expect(parseCallSyncEvent({ type: "call-transition", callId: "", phase: "ended", updatedAt: 1 })).toBeNull();
    expect(parseCallSyncEvent({ type: "call-transition", callId: "c1", phase: "bogus", updatedAt: 1 })).toBeNull();
  });
});
