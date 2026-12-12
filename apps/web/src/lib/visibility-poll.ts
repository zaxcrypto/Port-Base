"use client";

/**
 * Visibility-gated interval polling for active flows (bridge transfers, gateway indexing,
 * claim settlement, call signaling). A hidden tab keeps its timer but skips every tick, so
 * background tabs stop hammering the API, and the first `visibilitychange` back to visible
 * fires one immediate refresh so the user never stares at stale state.
 */

export function isPageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/**
 * `setInterval` replacement: runs `tick` every `intervalMs` only while the tab is visible,
 * plus once immediately when the tab returns to visible. Returns the cleanup function.
 */
export function startVisibilityGatedInterval(tick: () => void, intervalMs: number): () => void {
  const id = setInterval(() => {
    if (!isPageVisible()) return;
    tick();
  }, intervalMs);
  if (typeof document === "undefined") {
    return () => clearInterval(id);
  }
  const onVisible = () => {
    if (document.visibilityState === "visible") tick();
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    clearInterval(id);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
