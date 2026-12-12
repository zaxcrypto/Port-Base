import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeToastTickerTiming,
  TOAST_TICKER_CYCLES,
  TOAST_TICKER_GAP_PX,
  TOAST_TICKER_MAX_DISMISS_MS,
  TOAST_TICKER_POST_CYCLE_HOLD_MS,
  TOAST_TICKER_START_PAUSE_MS,
} from "@/lib/toast-ticker";

describe("Dynamic Island toast living-text ticker marquee", () => {
  it("does not scroll when text fits inside the pill viewport", () => {
    const res = computeToastTickerTiming({
      scrollWidth: 180,
      clientWidth: 240,
      baseDurationMs: 3400,
      reducedMotion: false,
    });
    expect(res).toEqual({
      overflows: false,
      shouldAnimate: false,
      travelPx: 0,
      cycleDurationMs: 0,
      totalAutoDismissMs: 3400,
    });
  });

  it("computes 2 slow linear cycles and extends auto-dismiss cleanly when text overflows", () => {
    const res = computeToastTickerTiming({
      scrollWidth: 310,
      clientWidth: 210,
      baseDurationMs: 3400,
      reducedMotion: false,
    });
    expect(res.overflows).toBe(true);
    expect(res.shouldAnimate).toBe(true);
    expect(res.travelPx).toBe(310 + TOAST_TICKER_GAP_PX);
    expect(res.cycleDurationMs).toBeGreaterThanOrEqual(3200);
    expect(res.totalAutoDismissMs).toBe(
      TOAST_TICKER_START_PAUSE_MS + res.cycleDurationMs * TOAST_TICKER_CYCLES + TOAST_TICKER_POST_CYCLE_HOLD_MS,
    );
    expect(res.totalAutoDismissMs).toBeLessThanOrEqual(TOAST_TICKER_MAX_DISMISS_MS);
  });

  it("caps auto-dismiss even for very long messages", () => {
    const res = computeToastTickerTiming({
      scrollWidth: 2000,
      clientWidth: 220,
      baseDurationMs: 3400,
      reducedMotion: false,
    });
    expect(res.shouldAnimate).toBe(true);
    expect(res.totalAutoDismissMs).toBe(TOAST_TICKER_MAX_DISMISS_MS);
  });

  it("respects prefers-reduced-motion without breaking dismissal", () => {
    const res = computeToastTickerTiming({
      scrollWidth: 340,
      clientWidth: 200,
      baseDurationMs: 3400,
      reducedMotion: true,
    });
    expect(res.overflows).toBe(true);
    expect(res.shouldAnimate).toBe(false);
    expect(res.travelPx).toBe(0);
    expect(res.totalAutoDismissMs).toBe(5500);
  });

  it("preserves exact pill dimensions, 2-cycle linear motion, and manual X dismiss in DynamicIslandToast", () => {
    const src = readFileSync(resolve(__dirname, "..", "components", "dynamic-island-toast.tsx"), "utf8");
    // Unchanged pill dimensions & typography
    expect(src).toContain("pl-3 pr-4 py-2.5 rounded-full select-none cursor-default max-w-[92vw] sm:max-w-[460px]");
    expect(src).toContain("text-[13.5px] font-semibold text-neutral-900 dark:text-white tracking-[-0.015em] leading-snug");
    // Conditional 2-cycle linear marquee + ResizeObserver + accessible full text
    expect(src).toContain("computeToastTickerTiming(");
    expect(src).toContain('ease: "linear"');
    expect(src).toContain("repeat: TOAST_TICKER_CYCLES - 1");
    expect(src).toContain("title={text}");
    expect(src).toContain("aria-label={text}");
    // Manual X dismiss button intact
    expect(src).toContain('aria-label="Dismiss notification"');
    expect(src).toContain("onClick={() => onDismiss(active.id)}");
    // Crisp flat status badges: zero neon/halo box-shadow glow on success/error/info/warning icons
    expect(src).not.toContain("shadow-[0_2px_8px_rgba(16,185,129");
    expect(src).not.toContain("shadow-[0_2px_8px_rgba(200,16,46");
    expect(src).not.toContain("shadow-[0_2px_8px_rgba(14,165,233");
    expect(src).not.toContain("shadow-[0_2px_8px_rgba(15,23,42");
  });
});
