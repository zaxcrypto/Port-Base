import { after, type NextRequest } from "next/server";
import { db } from "@/db/client";
import type { PaymentResponse } from "@/lib/api/contract";
import { mockMode, mockPayment } from "@/lib/api/mocks";
import {
  nudgeClaimSettlement,
  nudgePendingDeposits,
  nudgeUnsubmittedPayment,
  submitAndSettleRefund,
} from "@/lib/claim-bridge";
import { apiError, mockResponse, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { toPaymentResponse, visiblePayment } from "@/lib/payments";
import { paymentView } from "@/lib/send-deps";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { limitRequest } from "@/lib/rate-limit";

/** One payment the signed-in user sent or received, for the status screen. Response: `paymentResponse`. */
async function handleGet(request: NextRequest, ctx: RouteContext<"/api/payments/[id]">) {
  const mode = networkModeFromRequest(request);
  const { id } = await ctx.params;
  if (mockMode()) return mockResponse(mockPayment(id));

  const user = await requireUser();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;
  const limited = await limitRequest(`payment:${user.id}`, 240);
  if (limited) return limited;

  const database = db();
  let row = await visiblePayment(database, user.id, id, mode);
  if (!row) return apiError(404, "NOT_FOUND", "Payment not found");

  if (row.status === "pending" && row.circleTxId) {
    await nudgePendingDeposits(database, { paymentId: row.id });
    row = (await visiblePayment(database, user.id, id, mode)) ?? row;
  } else if (row.status === "pending" && !row.circleTxId) {
    // A payment that never reached Circle otherwise hangs here until the twice-daily cron retries
    // it: reconcile it now (leased, throttled), so transient submission failures recover in seconds
    // and permanent ones flip the receipt to its failed state instead of spinning forever.
    await nudgeUnsubmittedPayment(database, row.id);
    row = (await visiblePayment(database, user.id, id, mode)) ?? row;
  } else if (
    row.senderUserId === user.id &&
    row.status === "held" &&
    !row.claimCircleTxId &&
    !row.refundCircleTxId &&
    row.expiresAt &&
    row.expiresAt.getTime() <= Date.now() - 60_000
  ) {
    const paymentId = row.id;
    after(() => submitAndSettleRefund(db(), paymentId));
  } else if (
    (row.status === "held" && (row.claimCircleTxId || row.refundCircleTxId)) ||
    (row.status === "claimed" && row.claimChain && row.claimChain !== "arc" && !row.claimBridgeTxHash)
  ) {
    await nudgeClaimSettlement(database, row.id);
    row = (await visiblePayment(database, user.id, id, mode)) ?? row;
  }

  return Response.json({ payment: toPaymentResponse(row, paymentView(user.id)) } satisfies PaymentResponse);
}

export async function GET(_request: NextRequest, ctx: RouteContext<"/api/payments/[id]">) {
  return guarded("payment", () => handleGet(_request, ctx));
}
