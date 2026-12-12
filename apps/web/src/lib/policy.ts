/** Per-user spending rules, in USDC base units. Fazer checks them before asking Circle to sign. */
export interface SpendPolicy {
  dailyLimit: bigint;
  /**
   * Payments above this need an approval; smaller ones go through without one so verified agents
   * (Telegram bot, X replies) can pay inside their pre-authorized cap. Human-initiated transfers
   * always authenticate like Google Pay, so the callers that speak for a person pass 0 here.
   */
  passkeyThreshold: bigint;
}

/** Defaults for new users: every payment authenticates; the daily limit stays the placeholder. */
export const DEFAULT_POLICY: SpendPolicy = {
  dailyLimit: 500_000_000n, // 500 USDC
  passkeyThreshold: 0n, // 0 USDC: every payment needs approval
};

export type SpendDecision =
  | { ok: true; needsPasskey: boolean }
  | { ok: false; reason: "non_positive_amount" | "over_daily_limit" };

export function checkSpend(policy: SpendPolicy, amount: bigint, spentToday: bigint): SpendDecision {
  if (amount <= 0n) return { ok: false, reason: "non_positive_amount" };
  if (spentToday + amount > policy.dailyLimit) return { ok: false, reason: "over_daily_limit" };
  return { ok: true, needsPasskey: amount > policy.passkeyThreshold };
}
