import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  asCallRehydrationSnapshot,
  CALL_REHYDRATION_RING_LIMIT_MS,
  CALL_REHYDRATION_STORAGE_KEY,
  clearCallRehydrationSnapshot,
  freshCallRehydrationSnapshot,
  hasStoredRehydrationSnapshot,
  readCallRehydrationSnapshot,
  shouldPollActiveCallLedger,
  writeCallRehydrationSnapshot,
  type CallRehydrationSnapshot,
} from "./call-rehydration";
import { ENDED_CALL_IDS_STORAGE_KEY, noteEndedCallId } from "./call-ended-ledger";

function snapshot(overrides: Partial<CallRehydrationSnapshot> = {}): CallRehydrationSnapshot {
  return {
    version: 1,
    callId: "call-1",
    peerHandle: "dev",
    direction: "incoming",
    phase: "connecting",
    startedAt: null,
    updatedAt: 1_000_000,
    acceptWanted: true,
    micAccessNeeded: true,
    call: {
      id: "call-1",
      conversationId: "conv-1",
      status: "ringing",
      callerId: "caller",
      calleeId: "callee",
      callerKeyVersion: 1,
      calleeKeyVersion: 2,
    },
    peer: {
      id: "caller",
      name: "Dev",
      handle: "dev",
      avatar: "",
      activeKeyVersion: 1,
    },
    ...overrides,
  };
}

function memoryStorage() {
  const rows = new Map<string, string>();
  return {
    getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => void rows.set(key, value),
    removeItem: (key: string) => void rows.delete(key),
    rows,
  };
}

describe("call rehydration snapshots", () => {
  it("polls the active-call ledger only while a call can still transition", () => {
    expect(shouldPollActiveCallLedger("idle")).toBe(false);
    expect(shouldPollActiveCallLedger("active")).toBe(false);
    expect(shouldPollActiveCallLedger("incoming")).toBe(true);
    expect(shouldPollActiveCallLedger("outgoing")).toBe(true);
    expect(shouldPollActiveCallLedger("connecting")).toBe(true);
  });

  it("round-trips the exact fields needed to restore a call after Chrome's mic reload", () => {
    const store = memoryStorage();
    const value = snapshot();
    writeCallRehydrationSnapshot(value, store);
    expect(store.rows.has(CALL_REHYDRATION_STORAGE_KEY)).toBe(true);
    expect(readCallRehydrationSnapshot(store, value.updatedAt + 1_000)).toEqual(value);
  });

  it("rejects malformed, mismatched, and stale ringing snapshots fail-closed", () => {
    expect(asCallRehydrationSnapshot(null)).toBeNull();
    expect(asCallRehydrationSnapshot({ ...snapshot(), callId: "other" })).toBeNull();
    expect(freshCallRehydrationSnapshot(snapshot({ phase: "incoming" }), 1_000_000 + 45_001)).toBeNull();
    expect(freshCallRehydrationSnapshot(snapshot({ phase: "active" }), 1_000_000 + 60_000)).not.toBeNull();
  });

  it("never restores a ringing snapshot older than exactly 30 seconds", () => {
    expect(CALL_REHYDRATION_RING_LIMIT_MS).toBe(30_000);
    const ringing = snapshot({ phase: "incoming", updatedAt: 1_000_000 });
    expect(freshCallRehydrationSnapshot(ringing, 1_000_000 + 30_000)).not.toBeNull();
    expect(freshCallRehydrationSnapshot(ringing, 1_000_000 + 30_001)).toBeNull();
    expect(freshCallRehydrationSnapshot(snapshot({ phase: "outgoing", updatedAt: 1_000_000 }), 1_000_000 + 30_001)).toBeNull();
    // Accepted/active rows keep the wider crash-recovery window.
    expect(freshCallRehydrationSnapshot(snapshot({ phase: "active", updatedAt: 1_000_000 }), 1_000_000 + 30_001)).not.toBeNull();
  });

  it("measures ring staleness from server createdAt instead of restarting the 30s window on reload", () => {
    const createdAt = new Date(1_000_000 - 29_000).toISOString();
    const value = snapshot({ phase: "incoming", updatedAt: 1_000_000 });
    value.call.createdAt = createdAt;
    // Only 1s of ring budget remains at read time even though updatedAt is fresh:
    // the server stamp, not the reload moment, owns the window.
    expect(freshCallRehydrationSnapshot(value, 1_000_000 + 999)).not.toBeNull();
    expect(freshCallRehydrationSnapshot(value, 1_000_000 + 1_001)).toBeNull();
    expect(asCallRehydrationSnapshot(value)?.call.createdAt).toBe(createdAt);
  });

  it("deletes expired snapshots on sight instead of leaving them for fallback paths", () => {
    const store = memoryStorage();
    writeCallRehydrationSnapshot(snapshot({ phase: "incoming", updatedAt: 1_000_000 }), store);
    expect(hasStoredRehydrationSnapshot(store)).toBe(true);
    expect(readCallRehydrationSnapshot(store, 1_000_000 + 30_001, [])).toBeNull();
    expect(hasStoredRehydrationSnapshot(store)).toBe(false);
    expect(store.rows.has(CALL_REHYDRATION_STORAGE_KEY)).toBe(false);
  });

  it("never rehydrates a callId present in the ended-call blocklist and deletes its snapshot", () => {
    const store = memoryStorage();
    const ledgerStore = memoryStorage();
    const value = snapshot({ phase: "incoming", updatedAt: 1_000_000 });
    writeCallRehydrationSnapshot(value, store);
    // A live id still rehydrates inside the 30s window.
    expect(readCallRehydrationSnapshot(store, 1_000_000 + 5_000, [ledgerStore])).toEqual(value);
    // Once the same id is terminal, even a fresh snapshot is dead on arrival.
    writeCallRehydrationSnapshot(value, store);
    noteEndedCallId(value.callId, [ledgerStore]);
    expect(readCallRehydrationSnapshot(store, 1_000_000 + 6_000, [ledgerStore])).toBeNull();
    expect(store.rows.has(CALL_REHYDRATION_STORAGE_KEY)).toBe(false);
  });

  it("reads the ended-call blocklist from the same shared key the extension enforces", () => {
    const store = memoryStorage();
    const ledgerStore = memoryStorage();
    ledgerStore.setItem(ENDED_CALL_IDS_STORAGE_KEY, JSON.stringify(["call-1"]));
    writeCallRehydrationSnapshot(snapshot({ phase: "incoming", updatedAt: 1_000_000 }), store);
    expect(readCallRehydrationSnapshot(store, 1_000_000 + 1_000, [ledgerStore])).toBeNull();
  });

  it("keeps /api/chat/calls/active inside the same live windows instead of resurrecting unswept rows", () => {
    const callsSource = readFileSync(new URL("../../../lib/chat-calls.ts", import.meta.url), "utf8");
    expect(callsSource).toContain("now.getTime() - call.createdAt.getTime() > RING_TIMEOUT_MS");
    expect(callsSource).toContain('await transitionToTerminal(db, call, "missed", { endReason: "timeout", now });');
    expect(callsSource).toContain("now.getTime() - (call.answeredAt ?? call.createdAt).getTime() > MAX_CALL_DURATION_MS");
    expect(callsSource).toContain('await transitionToTerminal(db, call, "ended", { endReason: "timeout", now });');
  });

  it("clears the persisted snapshot on terminal call paths", () => {
    const store = memoryStorage();
    writeCallRehydrationSnapshot(snapshot(), store);
    clearCallRehydrationSnapshot(store);
    expect(readCallRehydrationSnapshot(store, 1_001_000)).toBeNull();
  });
});
