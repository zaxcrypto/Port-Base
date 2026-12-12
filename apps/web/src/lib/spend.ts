import type { Database } from "@/db/client";
import { verifyApproval, type Approval, type ApprovalFailure } from "./approvals";
import type { NetworkMode } from "./network-mode";
import type { Platform } from "./platforms";
import { checkSpend, type SpendPolicy } from "./policy";
import type { StepUpRp } from "./step-up";

export type SpendAuthorization =
  | { ok: true; steppedUp: boolean }
  | { ok: false; reason: "non_positive_amount" | "over_daily_limit" }
  | ({ ok: false } & ApprovalFailure);

/**
 * May this user send this payment now? The spending policy is checked first, so a payment refused on
 * limits does not use up the user's approval. Above the threshold (every payment a person initiates:
 * the caller passes 0), or for any amount with `alwaysPasskey`, the payment needs an approval: a
 * passkey step-up for exactly this payment (recipient, amount, idempotency key), a 2FA challenge this
 * request already completed, or the user's password - none of which `alwaysPasskey` takes but the
 * passkey's own.
 */
export async function authorizeSpend(
  db: Database,
  p: {
    userId: string;
    policy: SpendPolicy;
    amountUnits: bigint;
    spentToday: bigint;
    platform: Platform;
    handle: string;
    idempotencyKey: string;
    networkMode?: NetworkMode;
    approval: Approval;
    /** Sent from the wallet drawn inside another site's page, which could cover it to fake a click, or draw its own password box. */
    alwaysPasskey?: boolean;
    /**
     * Non-USDC asset sends: `amountUnits`/`spentToday` stay USDC-denominated for the daily envelope,
     * while the approval binds the exact typed amount in the asset's own units plus its symbol.
     */
    actionAmountUnits?: bigint;
    actionToken?: string;
    rp: StepUpRp;
  },
): Promise<SpendAuthorization> {
  const decision = checkSpend(p.policy, p.amountUnits, p.spentToday);
  if (!decision.ok) return { ok: false, reason: decision.reason };
  if (!decision.needsPasskey && !p.alwaysPasskey) return { ok: true, steppedUp: false };

  const approved = await verifyApproval(db, {
    userId: p.userId,
    action: {
      type: "payment",
      platform: p.platform,
      handle: p.handle,
      amountUnits: p.actionAmountUnits ?? p.amountUnits,
      idempotencyKey: p.idempotencyKey,
      ...(p.actionToken ? { token: p.actionToken } : {}),
      networkMode: p.networkMode,
    },
    approval: p.approval,
    passkeyOnly: p.alwaysPasskey,
    rp: p.rp,
  });
  return approved.ok ? { ok: true, steppedUp: true } : approved;
}
