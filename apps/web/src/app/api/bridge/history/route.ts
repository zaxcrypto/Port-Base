export const maxDuration = 10;

import { after, connection } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { bridgeTransfers } from "@/db/schema";
import { serializeBridgeTransferForHistory } from "@/lib/bridge-history";
import { sweepPendingBridgeMints } from "@/lib/bridge-sweeper";
import { sanitizeBridgeErrorMessage } from "@/lib/bridge-policy";
import { guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

async function handleGet(request: Request) {
  await connection();
  const mode = networkModeFromRequest(request);
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`bridge-history:${user.id}`, 60);
  if (limited) return limited;

  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  const url = new URL(request.url);
  const rawPage = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
  const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "10", 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 20) : 10;
  const offset = (page - 1) * limit;

  const rows = await db()
    .select()
    .from(bridgeTransfers)
    .where(and(eq(bridgeTransfers.userId, user.id), eq(bridgeTransfers.networkMode, mode)))
    .orderBy(desc(bridgeTransfers.createdAt))
    .limit(limit + 1)
    .offset(offset);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  if (pageRows.some((t) => t.status === "burned" && !t.isManualClaim)) {
    after(() => sweepPendingBridgeMints(mode).catch(() => {}));
  }

  return Response.json({
    page,
    limit,
    hasMore,
    transfers: pageRows.map((t) =>
      serializeBridgeTransferForHistory(
        {
          ...t,
          // Older rows may hold raw driver/SQL text from before error sanitization, never show it.
          errorMessage: t.errorMessage ? sanitizeBridgeErrorMessage(t.errorMessage) : null,
        },
        mode,
      ),
    ),
  });
}

export async function GET(request: Request) {
  return guarded("bridge/history", () => handleGet(request));
}
