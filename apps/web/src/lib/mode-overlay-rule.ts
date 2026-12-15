/** Shortest time the splash stays up, so a cached flip-back never strobes the brand. */
export const MODE_OVERLAY_MIN_VISIBLE_MS = 650;
/** Hard cap: a dead read must never hold the splash hostage; error surfaces take over. */
export const MODE_OVERLAY_MAX_VISIBLE_MS = 8_000;

export type NetworkModeOverlayPhase = "closed" | "open" | "closing";

/**
 * Only the fully-open splash may swallow pointer events. The instant dismissal begins the splash
 * must stop intercepting - even mid-fade - and a closed splash renders nothing at all, so no
 * invisible layer can ever freeze the surface underneath (the post-switch click freeze).
 */
export function overlayAllowsPointerEvents(phase: NetworkModeOverlayPhase): boolean {
  return phase === "open";
}

/**
 * Dismissal rule for the mode-switch splash: never before the minimum frame (anti-strobe), always
 * at the hard cap (a dead read must not hold it hostage), otherwise the instant the target mode's
 * wallet read settles at or after the moment the flip was observed. Kept pure and dependency-free
 * so the rule is testable without the browser-bound wallet module tree.
 */
export function shouldDismissModeOverlay(args: {
  openAt: number;
  now: number;
  targetMode: string;
  resolution: { mode: string; at: number } | null;
  minVisibleMs?: number;
  maxVisibleMs?: number;
}): boolean {
  const elapsed = args.now - args.openAt;
  if (elapsed >= (args.maxVisibleMs ?? MODE_OVERLAY_MAX_VISIBLE_MS)) return true;
  if (elapsed < (args.minVisibleMs ?? MODE_OVERLAY_MIN_VISIBLE_MS)) return false;
  const resolution = args.resolution;
  return Boolean(
    resolution && resolution.mode === args.targetMode && resolution.at >= args.openAt,
  );
}
