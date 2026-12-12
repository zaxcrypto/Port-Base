export const maxDuration = 10;

import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import type { PaymentsResponse } from "@/lib/api/contract";
import { MOCK, mockMode } from "@/lib/api/mocks";
import { badRequest, mockResponse, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { pagedHistory, toPaymentResponse, toTransferResponse, toWalletResponse } from "@/lib/payments";
import { paymentView } from "@/lib/send-deps";
import { requireUser } from "@/lib/session";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest } from "@/lib/rate-limit";

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

/**
 * Payments the signed-in user sent, received directly, claimed into their wallet, or moved by
 * Fazer-ID transfer, newest first, one page at a time. Response: `paymentsResponse`.
 */
async function handleGet(request: Request) {
  await connection();

  const parsed = pageQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return badRequest(parsed.error);
  const { page, pageSize } = parsed.data;

  if (mockMode()) {
    const all = MOCK.payments.payments;
    const start = (page - 1) * pageSize;
    return mockResponse({
      status: 200,
      body: { payments: all.slice(start, start + pageSize), total: all.length, page, pageSize } satisfies PaymentsResponse,
    });
  }

  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`payments:${user.id}`, 120);
  if (limited) return limited;

  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;
  const mode = networkModeFromRequest(request);
  const view = paymentView(user.id);
  const { items, total } = await pagedHistory(db(), user.id, page, pageSize, mode);
  const payments = items.map((item) =>
    item.kind === "payment"
      ? toPaymentResponse(item.row, view)
      : item.kind === "wallet"
        ? toWalletResponse(item.row)
        : toTransferResponse(item.row, user.id),
  );
  return Response.json({ payments, total, page, pageSize } satisfies PaymentsResponse);
}

export async function GET(request: Request) {
  return guarded("payments", () => handleGet(request));
}
