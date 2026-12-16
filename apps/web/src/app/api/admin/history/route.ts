import { connection } from "next/server";
import { count, desc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { adminAuditLogs, bridgeTransfers } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";

export const maxDuration = 10;

const PAGE = 25;

function offsetParam(url: URL, key: string): number {
  const raw = Number(url.searchParams.get(key) ?? "0");
  return Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw), 100_000) : 0;
}

/**
 * GET /api/admin/history - bridge transfer operations and the admin audit log, offset-paginated
 * independently so each section's Load more only moves its own window. Heavy queries live here,
 * never in the bridge policy snapshot, so /admin only pays for them when the History tab opens.
 */
export async function GET(request: Request) {
  return guarded("admin/history:get", async () => {
    await connection();
    const mode = networkModeFromRequest(request);
    const admin = await requireAdmin();
    if (admin instanceof Response) return admin;
    const limited = await limitRequest(`admin-history-read:${admin.id}`, 60);
    if (limited) return limited;

    const url = new URL(request.url);
    const transfersOffset = offsetParam(url, "transfersOffset");
    const auditsOffset = offsetParam(url, "auditsOffset");

    const database = db();
    const [transfers, transferCountRows, audits, auditCountRows] = await Promise.all([
      database
        .select()
        .from(bridgeTransfers)
        .where(eq(bridgeTransfers.networkMode, mode))
        .orderBy(desc(bridgeTransfers.createdAt))
        .limit(PAGE)
        .offset(transfersOffset),
      database
        .select({ total: count() })
        .from(bridgeTransfers)
        .where(eq(bridgeTransfers.networkMode, mode)),
      database.select().from(adminAuditLogs).orderBy(desc(adminAuditLogs.createdAt)).limit(PAGE).offset(auditsOffset),
      database.select({ total: count() }).from(adminAuditLogs),
    ]);

    return Response.json({
      pageSize: PAGE,
      transfers: transfers.map((t) => ({
        id: t.id,
        userId: t.userId,
        burnTxHash: t.burnTxHash,
        sourceChain: t.sourceChain,
        destChain: t.destChain,
        amountUsdc: (Number(t.amountUnits) / 1_000_000).toFixed(2),
        recipient: t.recipient,
        isManualClaim: t.isManualClaim,
        status: t.status,
        mintTxHash: t.mintTxHash,
        sponsoredGasUsd: (t.sponsoredGasCents / 100).toFixed(2),
        feeUsdc: (Number(t.feeUnits) / 1_000_000).toFixed(4),
        errorMessage: t.errorMessage,
        createdAt: t.createdAt.toISOString(),
      })),
      transfersTotal: transferCountRows[0]?.total ?? 0,
      audits: audits.map((a) => ({
        id: a.id,
        adminEmail: a.adminEmail,
        action: a.action,
        details: a.details,
        createdAt: a.createdAt.toISOString(),
      })),
      auditsTotal: auditCountRows[0]?.total ?? 0,
    });
  });
}
