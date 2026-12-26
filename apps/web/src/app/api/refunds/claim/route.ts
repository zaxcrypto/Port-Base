import { connection, type NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import type { PaymentResponse } from "@/lib/api/contract";
import { submitAndSettleRefund } from "@/lib/claim-bridge";
import { apiError, guarded } from "@/lib/http";
import { toPaymentResponse, visiblePayment } from "@/lib/payments";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";
import { paymentView } from "@/lib/send-deps";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { notifyMainnetRefundExecuted } from "@/lib/transactional-emails";

const bodySchema = z.object({ paymentId: z.string().min(1) });

/**
 * POST /api/refunds/claim { paymentId }
 * The refunds-page counterpart of POST /api/payments/[id]/refund: same audited guard
 * chain (signed-in sender only, escrow route, held-only, refund window opened,
 * idempotent on `refunded`), then one `submitAndSettleRefund` pass. If QStash or the
 * cron already settled the deposit, the row reads `refunded` and this returns the
 * recorded payment with its real tx hash instead of surfacing a revert.
 * `Claim All` in the UI calls this once per item so each row gets live progress.
 */
async function handlePost(request: NextRequest) {
  await connection();
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(400, "BAD_REQUEST", "paymentId is required");

  const user = await requireUser();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  const limited = await limitRequest(`refund-claim:${user.id}`, 20);
  if (limited) return limited;

  const database = db();
  const mode = networkModeFromRequest(request);
  const row = await visiblePayment(database, user.id, parsed.data.paymentId, mode);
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

  const updated = (await visiblePayment(database, user.id, parsed.data.paymentId, mode)) ?? row;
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

export async function POST(request: NextRequest) {
  return guarded("refund-claim", () => handlePost(request));
}
