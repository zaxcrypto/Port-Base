/**
 * The $5 USD floor for "Claim with X reply": reading X posts costs real money per poll, so
 * dust-size escrows never opt into reply claiming. Shared by the send wizard toggle, createPayment,
 * and the verify-intent route - this module intentionally imports nothing so every side can use it.
 */

export const REPLY_CLAIM_MIN_USD = 5;
/** Same floor in 6-decimal USD base units, for unit-exact backend checks. */
export const REPLY_CLAIM_MIN_USD_UNITS = 5_000_000n;

/** True only for a finite USD value at or above the reply-claim minimum. */
export function isReplyClaimAmountEligible(usdValue: number | null | undefined): boolean {
  return typeof usdValue === "number" && Number.isFinite(usdValue) && usdValue >= REPLY_CLAIM_MIN_USD;
}
