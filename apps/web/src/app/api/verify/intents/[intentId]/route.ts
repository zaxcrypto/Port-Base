import { connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { payments } from "@/db/schema";
import { toPaymentResponse } from "@/lib/payments";
import { paymentView } from "@/lib/send-deps";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { getVerificationIntentForOwner, refreshVerificationIntentSettlement, verificationPaymentKey } from "@/lib/verification-intents";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ intentId: string }> },
) {
  return guarded("verify/intents:get", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`verify-intent-get:${user.id}`, 120);
    if (limited) return limited;
    const { intentId } = await params;
    await refreshVerificationIntentSettlement(db(), { intentId, userId: user.id });
    const result = await getVerificationIntentForOwner(db(), { intentId, userId: user.id });
    if (!result) return apiError(404, "NOT_FOUND", "Verification intent not found.");
    if (result.intent.networkMode !== networkModeFromRequest(request)) {
      return apiError(409, "NETWORK_MODE_MISMATCH", "Payment belongs to a different network mode");
    }
    let receipt = null;
    if (result.intent.status === "executed" || result.intent.status === "verifying") {
      const [intentPayment] = await db().select().from(payments)
        .where(and(eq(payments.senderUserId, user.id), eq(payments.idempotencyKey, verificationPaymentKey(intentId)), eq(payments.networkMode, result.intent.networkMode)));
      if (intentPayment) {
        const payment = toPaymentResponse(intentPayment, paymentView(user.id));
        receipt = {
          paymentId: payment.id, route: payment.route,
          claimUrl: payment.route === "escrow" ? payment.claimUrl : null,
          claimCode: payment.route === "escrow" ? payment.claimCode ?? null : null,
          recipientDmStatus: payment.route === "escrow" ? payment.recipientDmStatus ?? null : null,
          telegramShareUrl: payment.route === "escrow" ? payment.telegramShareUrl ?? null : null,
        };
      }
    }
    return Response.json({ ...result, receipt }, { headers: { "Cache-Control": "private, no-store" } });
  });
}
