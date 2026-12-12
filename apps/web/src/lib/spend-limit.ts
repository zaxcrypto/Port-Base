import { parseUsdc } from "./chain";

/**
 * Pure client-side daily-spend guard: the same check the server makes in
 * `authorizeAndReserveSpend` (`outbound-spend.ts`), evaluated against the cached
 * settings snapshot so an over-limit amount is caught on the frame it is typed,
 * zero network requests involved.
 */

/** Scope of an outbound flow, mirroring `authorizeAndReserveSpend`. */
export type SpendScope = "external" | "internal";

/**
 * Whether the daily limit applies to a flow:
 * - `external` (sends to other people / out of Fazer, incl. chat pay and @username
 *   sends, `/api/send/fazer` is `scope: "external"`): always enforced.
 * - `internal` (own-wallet Bridge/Gateway moves): enforced only when the user
 *   turned on `applyLimitsInternal` in Settings.
 */
export function shouldApplyDailyLimit(scope: SpendScope, applyLimitsInternal: boolean): boolean {
  return scope === "external" || applyLimitsInternal;
}

/**
 * Exact micro-USDC boundary check: `enteredUnits > remainingUnits` trips; an exact
 * match of the remaining amount passes (the server reserves the full remainder fine).
 * `limitsReady` keeps the guard quiet until the settings snapshot lands.
 */
export function checkSpendLimit({
  amountUnits,
  remainingUnits,
  scope = "external",
  applyLimitsInternal = false,
  limitsReady = true,
}: {
  amountUnits: bigint;
  remainingUnits: bigint;
  scope?: SpendScope;
  applyLimitsInternal?: boolean;
  limitsReady?: boolean;
}): boolean {
  if (!limitsReady || amountUnits <= 0n) return false;
  if (!shouldApplyDailyLimit(scope, applyLimitsInternal)) return false;
  return amountUnits > remainingUnits;
}

/**
 * Remaining daily allowance from the settings snapshot's decimal strings. A missing or empty
 * `spentToday` counts as 0 (never NaN); a genuine overage (spent >= limit) leaves 0 remaining.
 */
export function remainingAllowance(
  dailyLimitUnits: bigint,
  spentTodayDecimal: string | undefined,
): { spentTodayUnits: bigint; remainingUnits: bigint } {
  const spentTodayUnits = spentTodayDecimal ? parseUsdc(spentTodayDecimal) : 0n;
  const remainingUnits = dailyLimitUnits > spentTodayUnits ? dailyLimitUnits - spentTodayUnits : 0n;
  return { spentTodayUnits, remainingUnits };
}
