import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { payments } from "@/db/schema";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { lookupBaseOperation } from "@/lib/cdp";
import { apiError, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { releaseReservedSpend } from "@/lib/outbound-spend";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { settlement } from "@/lib/submission";

// Explicit status checks only. Never replay an approval, quote or transfer.
export async function POST(request: Request) {
  return guarded("mainnet/confirmation", async () => {
    const user = await requireUser();
    if (user instanceof Response) return user;
    const block = await requireAppLockReadAccess(db(), request, user.id);
    if (block) return block;
    const limited = await limitRequest(`base-confirmation:${user.id}`, 20);
    if (limited) return limited;
    const parsed = z.object({ idempotencyKey: z.uuid(), kind: z.enum(["swap", "vault"]) }).safeParse(await request.json().catch(() => null));
    if (!parsed.success || networkModeFromRequest(request) !== "mainnet") return apiError(400, "BAD_REQUEST", "Invalid confirmation request.");
    const { kind, idempotencyKey } = parsed.data;
    const [row] = await db().select().from(payments).where(and(
      eq(payments.senderUserId, user.id), eq(payments.networkMode, "mainnet"), eq(payments.idempotencyKey, idempotencyKey),
    )).limit(1);
    if (!row || !row.requestFingerprint.startsWith(kind + ":")) return apiError(404, "NOT_FOUND", "Submission not found.");
    if (row.status !== "pending") {
      return Response.json({ status: row.status === "completed" ? "confirmed" :
        row.failureReason === "partial_leg1" ? "partial" : row.failureReason === "approval_only" ? "approval_only" : "failed" });
    }
    const pending = () => Response.json({ status: "pending_confirmation" }, { status: 202 });
    if (!row.txHash || !row.requestFingerprint.includes(":confirm:")) return pending();
    const result = await lookupBaseOperation(user.id, row.txHash as `0x${string}`);
    const next = settlement(row.requestFingerprint, row.txHash, result);
    if (!next) return pending();
    await db().transaction(async (tx) => {
      const [won] = await tx.update(payments).set({
        status: next.outcome === "confirmed" ? "completed" : "failed",
        txHash: next.txHash, requestFingerprint: next.original,
        failureReason: next.outcome === "confirmed" ? null : next.outcome === "partial" ? "partial_leg1" : next.outcome,
      }).where(and(eq(payments.id, row.id), eq(payments.status, "pending"), eq(payments.txHash, row.txHash!))).returning({ id: payments.id });
      if (won && next.release) await releaseReservedSpend(tx, user.id, next.release, next.day, "mainnet");
    });
    return Response.json({ status: next.outcome });
  });
}
