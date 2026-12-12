/**
 * Pure timing and overflow calculations for the Dynamic Island notification pill's
 * conditional "living text" trading-ticker marquee.
 *
 * Rules:
 * - Only activates when text genuinely overflows its available viewport (`scrollWidth > clientWidth + 1`).
 * - Scrolls slowly and steadily (`42 px/s`) for exactly 2 complete seamless cycles, then allows
 *   normal auto-dismiss to close the pill cleanly (while manual `X` works at any instant).
 * - Respects `prefers-reduced-motion` by disabling horizontal translation while keeping a
 *   comfortable reading window and accessible full-text labels.
 */

export const TOAST_TICKER_CYCLES = 2;
export const TOAST_TICKER_SPEED_PX_PER_SEC = 42;
export const TOAST_TICKER_START_PAUSE_MS = 650;
export const TOAST_TICKER_GAP_PX = 40;
export const TOAST_TICKER_POST_CYCLE_HOLD_MS = 900;
export const TOAST_TICKER_MIN_CYCLE_MS = 3_200;
export const TOAST_TICKER_MAX_DISMISS_MS = 22_000;

export interface ToastTickerTiming {
  overflows: boolean;
  shouldAnimate: boolean;
  travelPx: number;
  cycleDurationMs: number;
  totalAutoDismissMs: number;
}

export function computeToastTickerTiming(args: {
  scrollWidth: number;
  clientWidth: number;
  baseDurationMs: number;
  reducedMotion: boolean;
}): ToastTickerTiming {
  const { scrollWidth, clientWidth, baseDurationMs, reducedMotion } = args;
  const overflows =
    Number.isFinite(scrollWidth) &&
    Number.isFinite(clientWidth) &&
    clientWidth > 0 &&
    scrollWidth > clientWidth + 1;

  if (!overflows) {
    return {
      overflows: false,
      shouldAnimate: false,
      travelPx: 0,
      cycleDurationMs: 0,
      totalAutoDismissMs: baseDurationMs,
    };
  }

  if (reducedMotion) {
    return {
      overflows: true,
      shouldAnimate: false,
      travelPx: 0,
      cycleDurationMs: 0,
      totalAutoDismissMs: Math.min(TOAST_TICKER_MAX_DISMISS_MS, Math.max(baseDurationMs, 5_500)),
    };
  }

  const travelPx = Math.ceil(scrollWidth) + TOAST_TICKER_GAP_PX;
  const cycleDurationMs = Math.max(
    TOAST_TICKER_MIN_CYCLE_MS,
    Math.round((travelPx / TOAST_TICKER_SPEED_PX_PER_SEC) * 1000),
  );
  const rawTotal =
    TOAST_TICKER_START_PAUSE_MS +
    cycleDurationMs * TOAST_TICKER_CYCLES +
    TOAST_TICKER_POST_CYCLE_HOLD_MS;

  return {
    overflows: true,
    shouldAnimate: true,
    travelPx,
    cycleDurationMs,
    totalAutoDismissMs: Math.min(TOAST_TICKER_MAX_DISMISS_MS, Math.max(baseDurationMs, rawTotal)),
  };
}
