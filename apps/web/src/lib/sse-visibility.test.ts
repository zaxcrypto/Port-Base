import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVisibilitySseController, SSE_HIDDEN_CLOSE_DELAY_MS } from "./sse-visibility";

describe("visibility-aware SSE controller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function harness(delayMs = SSE_HIDDEN_CLOSE_DELAY_MS) {
    const onPause = vi.fn();
    const onResume = vi.fn();
    let state: DocumentVisibilityState = "visible";
    const controller = createVisibilitySseController({
      delayMs,
      onPause,
      onResume,
      getVisibilityState: () => state,
    });
    return {
      controller,
      onPause,
      onResume,
      hidden() {
        state = "hidden";
        controller.handleVisibilityChange();
      },
      visible() {
        state = "visible";
        controller.handleVisibilityChange();
      },
    };
  }

  it("does not pause before 60 seconds hidden and a quick return cancels the timer", () => {
    const h = harness();
    h.hidden();
    vi.advanceTimersByTime(SSE_HIDDEN_CLOSE_DELAY_MS - 1);
    expect(h.onPause).not.toHaveBeenCalled();
    h.visible();
    expect(h.onResume).toHaveBeenCalledTimes(1);
    expect(h.onResume).toHaveBeenCalledWith(false);
    vi.advanceTimersByTime(2_000);
    expect(h.onPause).not.toHaveBeenCalled();
    expect(h.controller.isPaused()).toBe(false);
  });

  it("pauses exactly once after 60 seconds hidden", () => {
    const h = harness();
    h.hidden();
    vi.advanceTimersByTime(SSE_HIDDEN_CLOSE_DELAY_MS);
    expect(h.onPause).toHaveBeenCalledTimes(1);
    expect(h.controller.isPaused()).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(h.onPause).toHaveBeenCalledTimes(1);
  });

  it("resumes immediately after a long hidden pause", () => {
    const h = harness();
    h.hidden();
    vi.advanceTimersByTime(SSE_HIDDEN_CLOSE_DELAY_MS + 1);
    expect(h.onPause).toHaveBeenCalledTimes(1);
    h.visible();
    expect(h.onResume).toHaveBeenCalledTimes(1);
    expect(h.onResume).toHaveBeenCalledWith(true);
    expect(h.controller.isPaused()).toBe(false);
  });

  it("dispose cancels a pending hidden-timer", () => {
    const h = harness();
    h.hidden();
    vi.advanceTimersByTime(1_000);
    h.controller.dispose();
    vi.advanceTimersByTime(SSE_HIDDEN_CLOSE_DELAY_MS);
    expect(h.onPause).not.toHaveBeenCalled();
    expect(h.controller.isPaused()).toBe(false);
  });
});
