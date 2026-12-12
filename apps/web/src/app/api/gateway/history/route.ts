export const maxDuration = 10;

import { and, desc, eq } from "drizzle-orm";
import { after, connection } from "next/server";
import { formatUnits } from "viem";
import { db } from "@/db/client";
import { gatewayDeposits, gatewayMints } from "@/db/schema";
import { mockMode } from "@/lib/api/mocks";
import { sweepPendingGatewayRows } from "@/lib/gateway-reconcile";
import { guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

export async function GET(request: Request) {
  return guarded("gateway/history", async () => {
    await connection();
    const mode = networkModeFromRequest(request);
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`gateway-history:${user.id}`, 60);
    if (limited) return limited;

    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    if (mockMode()) {
      return Response.json({ deposits: [], mints: [] });
    }

    const [deposits, mints] = await Promise.all([
      db()
        .select()
        .from(gatewayDeposits)
        .where(and(eq(gatewayDeposits.userId, user.id), eq(gatewayDeposits.networkMode, mode)))
        .orderBy(desc(gatewayDeposits.createdAt))
        .limit(30),
      db()
        .select()
        .from(gatewayMints)
        .where(and(eq(gatewayMints.userId, user.id), eq(gatewayMints.networkMode, mode)))
        .orderBy(desc(gatewayMints.createdAt))
        .limit(30),
    ]);

    // Read-time reconciliation (#audit): any non-terminal row triggers the shared sweep after
    // the response, so the Refresh button is a live reconciliation, never a stale cache read.
    // after() keeps the Vercel lambda alive past the response, so the retry actually finishes.
    const hasNonTerminal =
      deposits.some((d) => d.status === "submitted" || d.status === "indexing") ||
      mints.some((m) => m.status === "signed" || m.status === "attested");
    if (hasNonTerminal) {
      after(() => sweepPendingGatewayRows(db(), mode).catch(() => {}));
    }

    return Response.json({
      deposits: deposits.map((d) => ({
        id: d.id,
        type: "deposit" as const,
        sourceChain: d.sourceChain,
        sourceDomain: d.sourceDomain,
        token: d.token,
        amountUsdc: formatUnits(d.amountUnits, 6),
        txHash: d.txHash,
        status: d.status,
        errorMessage: d.errorMessage,
        createdAt: d.createdAt.toISOString(),
        finalizedAt: d.finalizedAt?.toISOString() ?? null,
      })),
      mints: mints.map((m) => ({
        id: m.id,
        type: "mint" as const,
        sourceChain: m.sourceChain,
        destChain: m.destChain,
        recipient: m.recipient,
        token: m.token,
        amountUsdc: formatUnits(m.amountUnits, 6),
        receiveUsdc: formatUnits(m.receiveUnits, 6),
        platformFeeUsdc: formatUnits(m.platformFeeUnits, 6),
        gasFeeUsdc: formatUnits(m.gasFeeUnits, 6),
        mintTxHash: m.mintTxHash,
        status: m.status,
        errorMessage: m.errorMessage,
        createdAt: m.createdAt.toISOString(),
        finalizedAt: m.finalizedAt?.toISOString() ?? null,
      })),
    });
  });
}
