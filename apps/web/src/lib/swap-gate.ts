/**
 * Pure decision logic for the swap execution idempotency gate and the error-path cleanup,
 * extracted from `app/api/swap/execute/route.ts` so the exploit scenarios are unit-testable
 * without a database. The route owns the SQL; these functions own the outcomes.
 */

export interface SwapGateExistingRow {
  status: string;
  txHash: string | null;
  requestFingerprint: string;
  buyAmount?: string | null;
}

export type SwapGateDecision =
  | { kind: "idempotent_success"; txHash: string; buyAmount: string | null }
  | { kind: "conflict_different_params" }
  | { kind: "in_progress" }
  | { kind: "failed_before" };

/**
 * What a repeated idempotency key means. A completed swap with the same parameters returns its
 * original outcome (never executes twice); the same key with different parameters conflicts; a
 * pending row means another worker is executing right now; anything else fails closed.
 */
export function swapGateDecision(existing: SwapGateExistingRow | undefined, gateFingerprint: string): SwapGateDecision {
  if (existing?.status === "completed" && existing.txHash) {
    if (existing.requestFingerprint !== gateFingerprint) return { kind: "conflict_different_params" };
    return { kind: "idempotent_success", txHash: existing.txHash, buyAmount: existing.buyAmount ?? null };
  }
  if (existing?.status === "pending") return { kind: "in_progress" };
  return { kind: "failed_before" };
}

export interface SwapErrorCleanup {
  /** Whether the reserved daily-limit envelope goes back (false once money really moved). */
  releaseEnvelope: boolean;
  /** What happens to the gate row: deleted when nothing executed so a retry may proceed, marked failed once funds moved. */
  gateAction: "delete" | "mark_failed";
}

/**
 * Error-path cleanup after a failed swap response. The exploit this closes: a stock-to-stock
 * swap whose first leg executed (stock already sold to USDC) but whose second leg failed used
 * to release the daily-limit envelope and free the idempotency key - so the real spend never
 * counted against the daily limit, repeatedly. Once any leg moved funds, the envelope stays
 * spent and the key stays burned; before any execution, both reset cleanly for a retry.
 */
export function swapErrorCleanup(fundsMoved: boolean): SwapErrorCleanup {
  return fundsMoved
    ? { releaseEnvelope: false, gateAction: "mark_failed" }
    : { releaseEnvelope: true, gateAction: "delete" };
}
