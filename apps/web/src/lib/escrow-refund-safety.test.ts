import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

/**
 * Source guards for the escrow refund invariants the Foundry tests prove on-chain
 * (contracts/test/DotsPayEscrowInvariants.t.sol): refunds only ever reach the deposit's
 * sender, so the off-chain layer must never add a second destination and must always
 * let the sender trigger a reclaim the cron might not have run yet.
 */
describe("escrow refund safety", () => {
  it("sender refund route is sender-only, escrow-only, held-only and idempotent", () => {
    const route = src("src/app/api/payments/[id]/refund/route.ts");
    expect(route).toContain("requireUser");
    expect(route).toContain("row.senderUserId !== user.id");
    expect(route).toContain('row.route !== "escrow"');
    expect(route).toContain('row.status === "refunded"');
    expect(route).toContain('row.status !== "held"');
    expect(route).toContain("row.expiresAt");
    expect(route).toContain("submitAndSettleRefund");
    // No destination ever reaches this call: the contract decides, and it picks d.sender.
    expect(route).not.toMatch(/refund\([^)]*address/i);
  });

  it("relay layer only picks expired held rows and retries failed refund txs", () => {
    const relay = src("src/lib/relay.ts");
    expect(relay).toContain('eq(payments.status, "held")');
    expect(relay).toContain("isNull(payments.refundCircleTxId)");
    expect(relay).toContain("lte(payments.expiresAt");
    expect(relay).toContain("REFUND_MARGIN_MS");
    // A failed Circle tx clears refundCircleTxId so the next pass retries the refund.
    expect(relay).toContain("refundCircleTxId: null, refundAttempts");
    // The on-chain Refunded event must land on the sender's actual wallet.
    expect(relay).toContain("same(e.args.sender, sender?.address)");
  });

  it("admin release endpoint is admin-gated, audited, and routes through the same refund pass", () => {
    const route = src("src/app/api/admin/escrow/refund-due/route.ts");
    expect(route).toContain("requireAdmin");
    expect(route).toContain("submitRefunds");
    expect(route).toContain("syncRelays");
    expect(route).toContain("logAdminAction");
    expect(route).not.toMatch(/safeTransfer|transfer\(/);
  });

  it("activity UI offers sender reclaim on expired held escrows and refreshes after", () => {
    const activity = src("src/components/activity.tsx");
    expect(activity).toContain('/api/payments/${payment.id}/refund');
    expect(activity).toContain('payment.status === "held"');
    expect(activity).toContain('payment.direction === "sent"');
    expect(activity).toContain("refundReady(payment.expiresAt)");
    expect(activity).toContain("onChanged={reload}");
  });

  it("claim path rejects expired escrows under a row lock before any relayer call", () => {
    const claims = src("src/lib/claims.ts");
    expect(claims).toContain("claim_window_closing");
    expect(claims).toContain("CLAIM_SAFETY_MARGIN_MS");
  });
});
