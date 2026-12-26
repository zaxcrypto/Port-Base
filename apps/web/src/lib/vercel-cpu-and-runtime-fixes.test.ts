import { afterEach, describe, expect, it } from "vitest";
import {
  getCallsEnabled,
  onCallsEnabledChange,
  resetActiveUserGuardForTest,
  setActiveUserIdInternal,
  setCallsEnabledInternal,
} from "@/lib/active-user";
import { getLogsChunked } from "@/lib/rpc";

describe("Vercel CPU and runtime error fixes", () => {
  afterEach(() => {
    resetActiveUserGuardForTest();
  });

  it("tracks callsEnabled per active user and resets to false on sign-out", () => {
    const events: boolean[] = [];
    const unsub = onCallsEnabledChange((v) => events.push(v));
    try {
      expect(getCallsEnabled()).toBe(false);
      setActiveUserIdInternal("user-1");
      setCallsEnabledInternal(true);
      expect(getCallsEnabled()).toBe(true);
      setActiveUserIdInternal(null);
      expect(getCallsEnabled()).toBe(false);
      expect(events).toEqual([true, false]);
    } finally {
      unsub();
    }
  });

  it("halves eth_getLogs ranges sequentially with max concurrency 1 to prevent 429 bursts", async () => {
    let active = 0;
    let peakConcurrency = 0;
    const ranges: Array<[bigint, bigint]> = [];

    const logs = await getLogsChunked(
      async (from, to) => {
        active += 1;
        peakConcurrency = Math.max(peakConcurrency, active);
        try {
          await new Promise((resolve) => setTimeout(resolve, 2));
          if (to - from + 1n > 10n) {
            throw new Error("eth_getLogs range limit exceeded");
          }
          ranges.push([from, to]);
          return [`${from}-${to}`];
        } finally {
          active -= 1;
        }
      },
      1n,
      32n,
    );

    expect(peakConcurrency).toBe(1);
    expect(logs).toEqual(["1-8", "9-16", "17-24", "25-32"]);
    expect(ranges).toEqual([
      [1n, 8n],
      [9n, 16n],
      [17n, 24n],
      [25n, 32n],
    ]);
  });
});
