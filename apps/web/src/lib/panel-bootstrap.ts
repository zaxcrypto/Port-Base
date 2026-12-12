import type { Session } from "./session-state";

export type PanelBootState =
  | "bootstrapping"
  | "needs_storage_unlock"
  | "signed_out"
  | "locked"
  | "setup_required"
  | "ready";

export interface PanelBootInput {
  hydrated: boolean;
  onAnotherSite: boolean;
  storageChecking: boolean;
  storageBlocked: boolean | null;
  postUnlockRefreshing: boolean;
  sessionStatus: Session["status"];
  needsPassword: boolean;
  /**
   * True when this browser holds a verified session summary from a previous boot. While the
   * revalidating `/api/me` is still in flight the panel renders its ready shell (skeletons and
   * cached snapshots carry the loading states) instead of a second boot screen - the cache only
   * ever exists for a browser that completed sign-in and setup here, and a signed-out answer
   * wipes it and drops to signed_out at once.
   */
  optimisticSignedIn?: boolean;
  /**
   * Hard fail-open ceiling: once the boot deadline passes, the in-flight gates below stop
   * holding the panel on the splash - a hung session fetch, storage-access probe, or hydration
   * stall must never leave the user staring at the logo forever. Whatever is genuinely known
   * (mfa, signed-in) still wins; only real unknowns fall through to an actionable sign-in
   * surface, and every gate is reactive, so a late answer still transitions forward.
   */
  bootDeadlinePassed?: boolean;
}

/**
 * Deterministic /panel bootstrap state machine.
 * Strict invariant: never resolves to needs_storage_unlock or signed_out while
 * hydration, storage-access probing, silent auto-unlock, or session fetch is in flight.
 */
export function resolvePanelBootState(input: PanelBootInput): PanelBootState {
  const gatesHold = !input.bootDeadlinePassed;
  if (!input.hydrated && gatesHold) return "bootstrapping";
  if (input.sessionStatus === "loading") {
    // The cached-user fast path never yields to a post-unlock revalidation: the cache only exists
    // in a browser whose storage (and therefore cookies) already reach the frame, so the refresh
    // is confirmatory background work - regressing ready back to the boot screen mid-paint is the
    // close-and-reopen stall users actually see.
    if (input.optimisticSignedIn) return "ready";
    if (gatesHold) return "bootstrapping";
    return input.onAnotherSite && input.storageBlocked === true ? "needs_storage_unlock" : "signed_out";
  }
  if (input.onAnotherSite && input.storageChecking && gatesHold) return "bootstrapping";
  // Positive session answers are proof cookies reach the frame, so they outrank the post-unlock
  // revalidation gate: a confirmed signed-in (or mfa) panel must never be yanked back onto the
  // boot screen while the confirmatory refetch is still in flight.
  if (input.sessionStatus === "mfa-required" || input.sessionStatus === "2sv-required") return "locked";
  if (input.sessionStatus === "signed-in") {
    return input.needsPassword ? "setup_required" : "ready";
  }
  // The gate still holds for negative or unknown answers: a cookieless signed-out is exactly what
  // the post-grant refetch is about to correct, so the panel waits rather than flashing sign-in.
  if (input.postUnlockRefreshing && gatesHold) return "bootstrapping";
  if (input.onAnotherSite && input.storageBlocked === true) return "needs_storage_unlock";
  return "signed_out";
}
