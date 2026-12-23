import { afterEach, describe, expect, it, vi } from "vitest";
import { coalesceRequests } from "./call-engine";
import {
  HANDSHAKE_SIGNAL_FALLBACK_MS,
  RECONNECT_SIGNAL_FALLBACK_MS,
  RING_LEDGER_FALLBACK_MS,
  shouldPollActiveCallLedger,
} from "./call-rehydration";

describe("#108 call signaling fallback cadence and coalescing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cuts fallback HTTP ticks sharply during ringing, handshake, and reconnect without polling idle or active calls", () => {
    vi.useFakeTimers();

    // Idle and healthy active phases perform zero periodic ledger polls.
    expect(shouldPollActiveCallLedger("idle")).toBe(false);
    expect(shouldPollActiveCallLedger("active")).toBe(false);
    expect(shouldPollActiveCallLedger("incoming")).toBe(true);
    expect(shouldPollActiveCallLedger("outgoing")).toBe(true);
    expect(shouldPollActiveCallLedger("connecting")).toBe(true);

    // 30s ringing: 10 ticks at 3000ms -> 5 ticks at 6000ms.
    let ringCalls = 0;
    const ringTimer = setInterval(() => { ringCalls += 1; }, RING_LEDGER_FALLBACK_MS);
    vi.advanceTimersByTime(30_000);
    clearInterval(ringTimer);
    expect(ringCalls).toBe(5);
    expect(HANDSHAKE_SIGNAL_FALLBACK_MS).toBeGreaterThanOrEqual(1_500);
    expect(RECONNECT_SIGNAL_FALLBACK_MS).toBeGreaterThanOrEqual(3_000);

    // 10s handshake: 28 ticks at 350ms -> 6 ticks at 1500ms.
    let handshakeCalls = 0;
    const hsTimer = setInterval(() => { handshakeCalls += 1; }, HANDSHAKE_SIGNAL_FALLBACK_MS);
    vi.advanceTimersByTime(10_000);
    clearInterval(hsTimer);
    expect(handshakeCalls).toBe(6);

    // 12s reconnect: 10 ticks at 1200ms -> 4 ticks at 3000ms.
    let reconnectCalls = 0;
    const rcTimer = setInterval(() => { reconnectCalls += 1; }, RECONNECT_SIGNAL_FALLBACK_MS);
    vi.advanceTimersByTime(12_000);
    clearInterval(rcTimer);
    expect(reconnectCalls).toBe(4);
  });

  it("coalesces simultaneous focus, push, and SSE signal wakes into one in-flight call plus one trailing wake", async () => {
    let calls = 0;
    let releaseFirst!: () => void;
    const poll = coalesceRequests(async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
    });

    // Simultaneous focus + push + SSE triggers.
    poll();
    poll();
    poll();
    await Promise.resolve();
    expect(calls).toBe(1);

    releaseFirst();
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toBe(2);
  });
});
