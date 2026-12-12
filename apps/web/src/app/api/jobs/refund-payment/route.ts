export const maxDuration = 60;

import { connection } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { payments } from "@/db/schema";
import { authEnv } from "@/lib/auth";
import { REFUND_JOB_CONFIRM_WAIT_MS, submitAndSettleRefund } from "@/lib/claim-bridge";
import { apiError, badRequest, guarded } from "@/lib/http";
import { MAX_WEBHOOK_BODY_BYTES, readBodyCapped } from "@/lib/request-body";
import {
  qstashReceiver,
  verifyQstashRequest,
  REFUND_MAX_HOPS,
  REFUND_SYNC_DELAY_S,
  refundHopDelay,
  refundJobAction,
  refundTargetSeconds,
  scheduleRefundJob,
} from "@/lib/qstash";

const jobBody = z.object({
  paymentId: z.string().min(1),
  hop: z.number().int().min(0).default(0),
});

/**
 * POST /api/jobs/refund-payment - one escrow payment's expiry timer, delivered by QStash (verified
 * via Upstash-Signature). Long expiries chain hops (QStash's free tier caps a single delay at
 * QSTASH_MAX_DELAY_S): an early delivery re-queues itself; a due one runs the idempotent refund
 * path, which can only ever pay the deposit's original sender on-chain.
 */
async function handlePost(request: Request) {
  await connection();
  const receiver = qstashReceiver();
  if (!receiver) return apiError(503, "SERVICE_UNAVAILABLE", "QStash signing keys are not configured");
  const signature = request.headers.get("upstash-signature");
  const capped = await readBodyCapped(request, MAX_WEBHOOK_BODY_BYTES);
  if (!capped.ok) return apiError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  const body = capped.text;
  if (!(await verifyQstashRequest({ signature, body, requestUrl: request.url, path: "/api/jobs/refund-payment", receiver }))) {
    return apiError(401, "UNAUTHORIZED", "Invalid QStash signature");
  }

  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {
    /* falls through to badRequest */
  }
  const parsed = jobBody.safeParse(json);
  if (!parsed.success) return badRequest(parsed.error);
  const { paymentId, hop } = parsed.data;

  const database = db();
  const [row] = await database
    .select({ status: payments.status, expiresAt: payments.expiresAt, refundCircleTxId: payments.refundCircleTxId, route: payments.route })
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);

  // Anything not sitting in escrow waiting out its window (claimed, refunded, missing, direct)
  // costs one read and nothing else.
  const action = refundJobAction(row && row.route === "escrow" ? row : undefined);
  if (action === "skip") return Response.json({ ok: true, skipped: true });

  const site = authEnv().BETTER_AUTH_URL;
  if (action === "reschedule") {
    const rescheduled =
      hop < REFUND_MAX_HOPS &&
      (await scheduleRefundJob({ site, paymentId, hop: hop + 1, delaySeconds: refundHopDelay(refundTargetSeconds(row!.expiresAt!)) }));
    return Response.json({ ok: true, rescheduled });
  }

  await submitAndSettleRefund(database, paymentId, { confirmWaitMs: REFUND_JOB_CONFIRM_WAIT_MS });

  // The refund tx may still be confirming: queue one short sync hop so the Refunded event lands
  // in the DB (and its notification) without waiting for the next cron pass.
  const [after] = await database
    .select({ status: payments.status, refundCircleTxId: payments.refundCircleTxId })
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);
  const syncScheduled =
    after?.status === "held" &&
    after.refundCircleTxId !== null &&
    hop < REFUND_MAX_HOPS &&
    (await scheduleRefundJob({ site, paymentId, hop: hop + 1, delaySeconds: REFUND_SYNC_DELAY_S }));

  // Still held with nothing submitted (the relayer was down or skipped it): try again soon.
  const retryScheduled =
    after?.status === "held" &&
    after.refundCircleTxId === null &&
    hop < REFUND_MAX_HOPS &&
    (await scheduleRefundJob({ site, paymentId, hop: hop + 1, delaySeconds: 60 }));

  return Response.json({ ok: true, status: after?.status ?? "held", syncScheduled, retryScheduled });
}

export async function POST(request: Request) {
  return guarded("jobs/refund-payment", () => handlePost(request));
}
