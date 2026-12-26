import { connection, type NextRequest } from "next/server";
import { db } from "@/db/client";
import type { PaymentResponse } from "@/lib/api/contract";
import { submitAndSettleRefund } from "@/lib/claim-bridge";
import { apiError, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { toPaymentResponse, visiblePayment } from "@/lib/payments";
import { limitRequest } from "@/lib/rate-limit";
import { paymentView } from "@/lib/send-deps";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { notifyMainnetRefundExecuted } from "@/lib/transactional-emails";

/**
 * POST /api/payments/[id]/refund
 * Allows the sender of an expired, unclaimed escrow payment to trigger immediate on-chain refund
 * settlement via Fazer's relayer without waiting for the background cron job.
 */
async function handlePost(request: NextRequest, ctx: RouteContext<"/api/payments/[id]/refund">) {
  await connection();
  const mode = networkModeFromRequest(request);
  const { id } = await ctx.params;

  const user = await requireUser();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  const limited = await limitRequest(`payment-refund:${user.id}`, 20);
  if (limited) return limited;

  const database = db();
  const row = await visiblePayment(database, user.id, id, mode);
  if (!row || row.senderUserId !== user.id) {
    return apiError(404, "NOT_FOUND", "Payment not found");
  }
  if (row.route !== "escrow") {
    return apiError(400, "BAD_REQUEST", "Direct payments cannot be refunded");
  }
  if (row.status === "refunded") {
    return Response.json({ payment: toPaymentResponse(row, paymentView(user.id)) } satisfies PaymentResponse);
  }
  if (row.status !== "held") {
    return apiError(409, "CONFLICT", `Payment is ${row.status} and cannot be refunded`);
  }
  if (!row.expiresAt || row.expiresAt.getTime() > Date.now() - 60_000) {
    return apiError(
      409,
      "CONFLICT",
      "Refund window has not opened yet, recipient can still claim until expiry",
    );
  }

  const refundResult = await submitAndSettleRefund(database, row.id);
  emitWalletBalanceEvent(user.id);

  const updated = (await visiblePayment(database, user.id, id, mode)) ?? row;
  if (updated.status === "held" && !updated.refundCircleTxId) {
    return apiError(
      503,
      "UPSTREAM",
      refundResult.error ? "Refund could not be submitted right now. Please try again." : "Refund submission is temporarily unavailable. Please try again.",
    );
  }
  notifyMainnetRefundExecuted(database, user.id, updated);
  return Response.json({ payment: toPaymentResponse(updated, paymentView(user.id)) } satisfies PaymentResponse);
}

export async function POST(request: NextRequest, ctx: RouteContext<"/api/payments/[id]/refund">) {
  return guarded("payment-refund", () => handlePost(request, ctx));
}
