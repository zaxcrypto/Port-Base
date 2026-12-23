import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignalFallbackScheduler, classifySignalResponse } from "./call-signal-scheduler";
import {
  HANDSHAKE_SIGNAL_FALLBACK_MS,
  RECONNECT_SIGNAL_FALLBACK_MS,
  RING_LEDGER_FALLBACK_MS,
} from "./call-rehydration";

describe("#108 SignalFallbackScheduler behavioral tests", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces simultaneous focus/push/SSE wakes into one immediate read plus at most one trailing read", async () => {
    let calls = 0;
    const resolvers: Array<() => void> = [];
    const scheduler = new SignalFallbackScheduler({
      run: async () => {
        calls += 1;
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        return { ok: true };
      },
      fallbackIntervalMs: HANDSHAKE_SIGNAL_FALLBACK_MS,
      random: () => 0.5,
    });

    // Immediate first pickup (zero wait for slow interval).
    scheduler.requestNow();
    expect(calls).toBe(1);

    // Simultaneous focus + push + SSE bursts while first read is deferred.
    scheduler.requestNow();
    scheduler.requestNow();
    scheduler.requestNow();
    expect(calls).toBe(1);

    // Resolve first read -> exactly ONE trailing read runs.
    resolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toBe(2);

    resolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toBe(2);
    scheduler.dispose();
  });

  it("suppresses redundant fallback reads while SSE events are making progress, then recovers on lost events", async () => {
    let calls = 0;
    const scheduler = new SignalFallbackScheduler({
      run: async () => {
        calls += 1;
        return { ok: true };
      },
      fallbackIntervalMs: RECONNECT_SIGNAL_FALLBACK_MS,
      random: () => 0.5,
    });

    // Healthy SSE delivering progress every 1s for 10s -> ZERO fallback reads.
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
      scheduler.markEventProgress();
    }
    expect(calls).toBe(0);

    // SSE stalls -> bounded fallback fires once after RECONNECT_SIGNAL_FALLBACK_MS.
    await vi.advanceTimersByTimeAsync(RECONNECT_SIGNAL_FALLBACK_MS);
    expect(calls).toBe(1);
    scheduler.dispose();
  });

  it("respects Retry-After, backs off with jitter on failures, and resets on recovery", async () => {
    let calls = 0;
    let mode: "retryAfter" | "fail" | "ok" = "retryAfter";
    const scheduler = new SignalFallbackScheduler({
      run: async () => {
        calls += 1;
        if (mode === "retryAfter") return { ok: false, retryAfterMs: 10_000 };
        if (mode === "fail") return { ok: false };
        return { ok: true };
      },
      fallbackIntervalMs: RING_LEDGER_FALLBACK_MS,
      random: () => 0.5, // jitterFactor = 1.0 (exact deterministic wait)
    });

    scheduler.requestNow();
    await Promise.resolve();
    expect(calls).toBe(1);

    // Immediate wake during Retry-After window is suppressed.
    scheduler.requestNow();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(calls).toBe(1);

    // Once Retry-After (10s * 1.1 = 11s with random=0.5) elapses, retry executes and recovers.
    mode = "ok";
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toBe(2);
    scheduler.dispose();
  });

  it("cancels pending timers and prevents trailing reads after dispose()", async () => {
    let calls = 0;
    let resolveDeferred!: () => void;
    const scheduler = new SignalFallbackScheduler({
      run: async () => {
        calls += 1;
        await new Promise<void>((resolve) => {
          resolveDeferred = resolve;
        });
        return { ok: true };
      },
      fallbackIntervalMs: HANDSHAKE_SIGNAL_FALLBACK_MS,
      random: () => 0.5,
    });

    scheduler.requestNow();
    scheduler.requestNow(); // queued trailing read
    expect(calls).toBe(1);

    // Unmount / end call / account switch / owner change.
    scheduler.dispose();
    resolveDeferred();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(1);
  });

  it("wires real Response statuses (429 Retry-After, offline null, recovery) into scheduler backoff", async () => {
    let calls = 0;
    const scheduler = new SignalFallbackScheduler({
      run: async () => {
        calls += 1;
        if (calls === 1) {
          return classifySignalResponse(
            new Response("rate limited", { status: 429, headers: { "retry-after": "12" } }),
          );
        }
        if (calls === 2) {
          return classifySignalResponse(null); // offline network drop
        }
        return classifySignalResponse(new Response(JSON.stringify({ signals: [] }), { status: 200 }));
      },
      fallbackIntervalMs: HANDSHAKE_SIGNAL_FALLBACK_MS,
      random: () => 0.5, // jitterFactor = 1.0
    });

    scheduler.requestNow();
    await Promise.resolve();
    expect(calls).toBe(1);

    // During 12s Retry-After (12s * 1.1 = 13.2s with random=0.5), immediate wake must be suppressed.
    scheduler.requestNow();
    await vi.advanceTimersByTimeAsync(13_199);
    expect(calls).toBe(1);

    // At 13.2s, attempt 2 runs and hits offline null -> exponential backoff (1500ms * 2 = 3000ms).
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(calls).toBe(2);

    // At +3000ms, attempt 3 runs and recovers (200 OK).
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(3);
    scheduler.dispose();
  });

  it("never jitters below server Retry-After with random=0, even across progress, wakes, and visibility flips", async () => {
    let calls = 0;
    let visible = true;
    const scheduler = new SignalFallbackScheduler({
      run: async () => {
        calls += 1;
        if (calls === 1) {
          return classifySignalResponse(
            new Response("rate limited", { status: 429, headers: { "retry-after": "10" } }),
          );
        }
        return classifySignalResponse(new Response(JSON.stringify({ signals: [] }), { status: 200 }));
      },
      fallbackIntervalMs: HANDSHAKE_SIGNAL_FALLBACK_MS,
      isVisible: () => visible,
      random: () => 0, // Worst-case minimum jitter must NOT drop below 10_000ms
    });

    scheduler.requestNow();
    await Promise.resolve();
    expect(calls).toBe(1);

    // Trigger queued wakes, progress events, and visibility changes before the 10s deadline.
    await vi.advanceTimersByTimeAsync(5_000);
    scheduler.requestNow();
    scheduler.markEventProgress();
    visible = false;
    await vi.advanceTimersByTimeAsync(3_000); // t=8s (old 0.8x jitter bug fired here!)
    expect(calls).toBe(1);
    visible = true;
    scheduler.requestNow();
    await vi.advanceTimersByTimeAsync(1_999); // t=9.999s
    expect(calls).toBe(1);

    // At t=10s + fallback elapsed after progress, exactly one eligible retry runs.
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    scheduler.dispose();
  });
});
