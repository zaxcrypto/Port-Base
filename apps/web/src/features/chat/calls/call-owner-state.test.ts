import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BridgeOwnerController,
  canAttemptCalleeAccept,
  canEnforceAutomaticEnd,
  OWNER_QUERY_TIMEOUT_MS,
} from "./call-owner-state";

const CALL_A = "11111111-1111-4111-8111-111111111111";
const CALL_B = "22222222-2222-4222-8222-222222222222";

describe("#105 BridgeOwnerController race protection", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores delayed initial call A or null replies after a newer call B event arrives", () => {
    const ctrl = new BridgeOwnerController();
    const { generation, reqId } = ctrl.beginQuery();
    expect(ctrl.isPending()).toBe(true);
    expect(
      canAttemptCalleeAccept({
        callId: CALL_B,
        extensionOwnedId: ctrl.ownedCallId(),
        bridgePending: ctrl.isPending(),
        isPanel: true,
      }),
    ).toBe(false);

    // Newer push event for call B arrives first with seq 2.
    expect(ctrl.applyMessage({ callId: CALL_B, seq: 2 }, generation)).toBe(true);
    expect(ctrl.getState()).toEqual({ status: "owned", callId: CALL_B });

    // Delayed initial lookup reply for call A (seq 1) must be ignored.
    expect(ctrl.applyMessage({ callId: CALL_A, seq: 1, reqId }, generation)).toBe(false);
    expect(ctrl.ownedCallId()).toBe(CALL_B);

    // Delayed null reply (seq 1) must NOT clear call B.
    expect(ctrl.applyMessage({ callId: null, seq: 1, reqId }, generation)).toBe(false);
    expect(ctrl.ownedCallId()).toBe(CALL_B);

    // Newer explicit release (seq 3) clears cleanly to confirmed absent.
    expect(ctrl.applyMessage({ callId: null, seq: 3 }, generation)).toBe(true);
    expect(ctrl.isConfirmedAbsent()).toBe(true);
  });

  it("ignores obsolete completions after account switch / navigation reset", () => {
    const ctrl = new BridgeOwnerController();
    const oldSession = ctrl.beginQuery();
    ctrl.reset({ status: "absent" });
    expect(ctrl.applyMessage({ callId: CALL_A, seq: 5, reqId: oldSession.reqId }, oldSession.generation)).toBe(false);
    expect(ctrl.ownedCallId()).toBeNull();
  });

  it("recovers from a missing owner response after OWNER_QUERY_TIMEOUT_MS", () => {
    const ctrl = new BridgeOwnerController();
    ctrl.beginQuery();
    expect(ctrl.isPending()).toBe(true);
    vi.advanceTimersByTime(OWNER_QUERY_TIMEOUT_MS - 1);
    expect(ctrl.isPending()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(ctrl.isConfirmedAbsent()).toBe(true);
  });

  it("gates automatic end strictly on local engine ownership and never fires from a mirror", () => {
    // Mirror with no engine -> never auto-ends.
    expect(
      canEnforceAutomaticEnd({
        callId: CALL_B,
        hasLocalEngine: false,
        extensionOwnedId: CALL_B,
        bridgePending: false,
        isPanel: true,
      }),
    ).toBe(false);

    // Panel awaiting owner lookup -> never auto-ends.
    expect(
      canEnforceAutomaticEnd({
        callId: CALL_B,
        hasLocalEngine: true,
        extensionOwnedId: null,
        bridgePending: true,
        isPanel: true,
      }),
    ).toBe(false);

    // Panel where owner is confirmed absent and local engine owns the call -> MAY auto-end.
    expect(
      canEnforceAutomaticEnd({
        callId: CALL_B,
        hasLocalEngine: true,
        extensionOwnedId: null,
        bridgePending: false,
        isPanel: true,
      }),
    ).toBe(true);

    // Top-level tab owning the call -> MAY auto-end.
    expect(
      canEnforceAutomaticEnd({
        callId: CALL_B,
        hasLocalEngine: true,
        extensionOwnedId: null,
        bridgePending: false,
        isPanel: false,
      }),
    ).toBe(true);
  });
});
