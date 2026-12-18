/** Delay before a hidden tab relinquishes its SSE slot. Short tab switches never disconnect. */
export const SSE_HIDDEN_CLOSE_DELAY_MS = 30_000;

/**
 * Shared visibility-state machine for client SSE consumers: hidden starts one bounded timer,
 * visible before the deadline cancels it, and visible after the deadline resumes exactly once.
 */
export function createVisibilitySseController(opts: {
  delayMs?: number;
  onPause: () => void;
  onResume: (wasPaused: boolean) => void;
  getVisibilityState?: () => DocumentVisibilityState;
}) {
  const delayMs = opts.delayMs ?? SSE_HIDDEN_CLOSE_DELAY_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let paused = false;

  return {
    handleVisibilityChange(): void {
      const state = opts.getVisibilityState?.() ?? (typeof document === "undefined" ? "visible" : document.visibilityState);
      if (state === "hidden") {
        if (paused || timer !== null) return;
        timer = setTimeout(() => {
          timer = null;
          paused = true;
          opts.onPause();
        }, delayMs);
        return;
      }
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      const wasPaused = paused;
      paused = false;
      opts.onResume(wasPaused);
    },
    isPaused(): boolean {
      return paused;
    },
    dispose(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      paused = false;
    },
  };
}
