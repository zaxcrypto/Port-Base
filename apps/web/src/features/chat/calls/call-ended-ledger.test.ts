import { describe, expect, it } from "vitest";
import {
  asEndedCallIds,
  ENDED_CALL_IDS_STORAGE_KEY,
  isEndedCallId,
  MAX_ENDED_CALL_IDS,
  mergeEndedCallIds,
  noteEndedCallId,
  readEndedCallIds,
} from "./call-ended-ledger";

function memoryStorage() {
  const rows = new Map<string, string>();
  return {
    getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => void rows.set(key, value),
    removeItem: (key: string) => void rows.delete(key),
    rows,
  };
}

describe("ended call id blocklist", () => {
  it("shares the exact key string and cap with the extension ledger", () => {
    // apps/extension/src/call-sync.ts uses the same key and cap - change both together.
    expect(ENDED_CALL_IDS_STORAGE_KEY).toBe("fazer.call.endedIds.v1");
    expect(MAX_ENDED_CALL_IDS).toBe(200);
  });

  it("validates stored rows fail-closed", () => {
    expect(asEndedCallIds(null)).toEqual([]);
    expect(asEndedCallIds("call-1")).toEqual([]);
    expect(asEndedCallIds(["call-1", "", 42, "call-2", "call-1"])).toEqual(["call-1", "call-2"]);
  });

  it("merges deduped with newest last and caps at the bound", () => {
    expect(mergeEndedCallIds(["a", "b"], ["c"])).toEqual(["a", "b", "c"]);
    expect(mergeEndedCallIds(["a", "b"], ["a"])).toEqual(["b", "a"]);
    const many = Array.from({ length: 250 }, (_, i) => `call-${i}`);
    const merged = mergeEndedCallIds([], many);
    expect(merged).toHaveLength(200);
    expect(merged[0]).toBe("call-50");
    expect(merged[199]).toBe("call-249");
  });

  it("persists marks into both localStorage and sessionStorage shaped stores", () => {
    const local = memoryStorage();
    const session = memoryStorage();
    noteEndedCallId("call-terminal", [local, session]);
    expect(isEndedCallId("call-terminal", [local])).toBe(true);
    expect(isEndedCallId("call-terminal", [session])).toBe(true);
    expect(isEndedCallId("call-other", [local, session])).toBe(false);
    // The union read merges ids written into either storage.
    noteEndedCallId("call-only-local", [local]);
    expect(readEndedCallIds([local, session])).toContain("call-only-local");
  });

  it("repeated marks never duplicate the id", () => {
    const local = memoryStorage();
    noteEndedCallId("call-1", [local]);
    noteEndedCallId("call-2", [local]);
    noteEndedCallId("call-1", [local]);
    expect(readEndedCallIds([local])).toEqual(["call-2", "call-1"]);
  });
});
