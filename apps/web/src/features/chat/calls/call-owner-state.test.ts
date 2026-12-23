import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BridgeOwnerController,
  OWNER_QUERY_TIMEOUT_MS,
  canAttemptCalleeAccept,
  canEnforceAutomaticEnd,
  claimAndRecheckWebLease,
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
        bridgeUnconfirmed: ctrl.isUnconfirmed(),
        isPanel: true,
      }),
    ).toBe(false);

    expect(ctrl.applyMessage({ callId: CALL_B, seq: 2 }, generation)).toBe(true);
    expect(ctrl.getState()).toEqual({ status: "owned", callId: CALL_B });

    expect(ctrl.applyMessage({ callId: CALL_A, seq: 1, reqId }, generation)).toBe(false);
    expect(ctrl.ownedCallId()).toBe(CALL_B);

    expect(ctrl.applyMessage({ callId: null, seq: 1, reqId }, generation)).toBe(false);
    expect(ctrl.ownedCallId()).toBe(CALL_B);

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

  it("transitions pending -> unknown (never absent) on timeout and accepts delayed owner reply afterward", () => {
    let timedOut = 0;
    const ctrl = new BridgeOwnerController();
    const { generation, reqId } = ctrl.beginQuery(() => {
      timedOut += 1;
    });
    expect(ctrl.isPending()).toBe(true);
    vi.advanceTimersByTime(OWNER_QUERY_TIMEOUT_MS);
    expect(timedOut).toBe(1);
    expect(ctrl.isUnknown()).toBe(true);
    expect(ctrl.isConfirmedAbsent()).toBe(false);
    expect(ctrl.isUnconfirmed()).toBe(true);
    expect(
      canAttemptCalleeAccept({
        callId: CALL_B,
        extensionOwnedId: ctrl.ownedCallId(),
        bridgeUnconfirmed: ctrl.isUnconfirmed(),
        isPanel: true,
      }),
    ).toBe(false);

    // Delayed owner reply arriving AFTER timeout cleanly moves unknown -> owned.
    expect(ctrl.applyMessage({ callId: CALL_B, seq: 1, reqId }, generation)).toBe(true);
    expect(ctrl.ownedCallId()).toBe(CALL_B);
    expect(ctrl.isUnconfirmed()).toBe(false);
  });

  it("treats explicit status: unknown as unconfirmed and never confirmed absent", () => {
    const ctrl = new BridgeOwnerController();
    const { generation, reqId } = ctrl.beginQuery();
    expect(ctrl.applyMessage({ status: "unknown", callId: null, seq: 1, reqId }, generation)).toBe(true);
    expect(ctrl.isUnknown()).toBe(true);
    expect(ctrl.isConfirmedAbsent()).toBe(false);
    expect(ctrl.isUnconfirmed()).toBe(true);
    expect(
      canAttemptCalleeAccept({
        callId: CALL_A,
        extensionOwnedId: ctrl.ownedCallId(),
        bridgeUnconfirmed: ctrl.isUnconfirmed(),
        isPanel: true,
      }),
    ).toBe(false);
    // Reject mismatched status + callId payloads.
    expect(ctrl.applyMessage({ status: "absent", callId: CALL_A, seq: 2, reqId }, generation)).toBe(false);
    expect(ctrl.applyMessage({ status: "owned", callId: null, seq: 2, reqId }, generation)).toBe(false);
    expect(ctrl.isUnknown()).toBe(true);
    // Authoritative absent clears cleanly.
    expect(ctrl.applyMessage({ status: "absent", callId: null, seq: 3, reqId }, generation)).toBe(true);
    expect(ctrl.isConfirmedAbsent()).toBe(true);
  });

  it("releases a newly acquired web lease when ownership changes while awaiting claim", async () => {
    const ctrl = new BridgeOwnerController();
    const { generation } = ctrl.beginQuery();
    ctrl.applyMessage({ callId: null, seq: 1 }, generation);
    expect(ctrl.isConfirmedAbsent()).toBe(true);

    const released: string[] = [];
    const leased = await claimAndRecheckWebLease({
      callId: CALL_B,
      claim: async () => {
        // Simulate offscreen extension taking ownership while claimWebCallOwner is awaited.
        ctrl.applyMessage({ callId: CALL_B, seq: 2 }, generation);
        return true;
      },
      release: (id) => released.push(id),
      canAccept: () =>
        canAttemptCalleeAccept({
          callId: CALL_B,
          extensionOwnedId: ctrl.ownedCallId(),
          bridgeUnconfirmed: ctrl.isUnconfirmed(),
          isPanel: true,
        }),
    });

    expect(leased).toBe(false);
    expect(released).toEqual([CALL_B]);
  });

  it("gates automatic end strictly on confirmed local engine ownership and never fires from a mirror or unknown state", () => {
    expect(
      canEnforceAutomaticEnd({
        callId: CALL_B,
        hasLocalEngine: false,
        extensionOwnedId: CALL_B,
        bridgeUnconfirmed: false,
        isPanel: true,
      }),
    ).toBe(false);

    expect(
      canEnforceAutomaticEnd({
        callId: CALL_B,
        hasLocalEngine: true,
        extensionOwnedId: null,
        bridgeUnconfirmed: true,
        isPanel: true,
      }),
    ).toBe(false);

    expect(
      canEnforceAutomaticEnd({
        callId: CALL_B,
        hasLocalEngine: true,
        extensionOwnedId: null,
        bridgeUnconfirmed: false,
        isPanel: true,
      }),
    ).toBe(true);

    expect(
      canEnforceAutomaticEnd({
        callId: CALL_B,
        hasLocalEngine: true,
        extensionOwnedId: null,
        bridgeUnconfirmed: false,
        isPanel: false,
      }),
    ).toBe(true);
  });
});
