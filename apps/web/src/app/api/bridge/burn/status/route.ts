import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { findBridgeTransferByKey } from "@/lib/bridge-policy";
import { explorerTxUrl, type CctpChainId } from "@/lib/cctp";
import { badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";

const querySchema = z.object({
  idempotencyKey: z.string().uuid(),
});

/**
 * Recovery lookup for a bridge burn whose stream dropped before the client learned the burn hash.
 * Keyed by the client-generated idempotency key (already scoped to the user in the row itself), so a
 * reconnecting client can always find its in-flight transfer without guessing. Never leaks another
 * user's transfer: findBridgeTransferByKey filters on userId and unknown keys answer not_found.
 */
async function handleGet(request: Request) {
  await connection();
  const user = await requireUser();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;
  const limited = await limitRequest(`bridge-burn-status:${user.id}`, 120);
  if (limited) return limited;
  const mode = networkModeFromRequest(request);

  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    idempotencyKey: url.searchParams.get("idempotencyKey") ?? undefined,
  });
  if (!parsed.success) return badRequest(parsed.error);

  const row = await findBridgeTransferByKey(db(), user.id, parsed.data.idempotencyKey, mode);
  if (!row) {
    // No row means the burn never started or failed before broadcast (failed burns delete their
    // pending row), so no funds moved or will move for this key.
    return Response.json({ state: "not_found" as const });
  }
  if (row.burnTxHash.startsWith("pending:")) {
    return Response.json({ state: "pending" as const });
  }
  return Response.json({
    state: "burned" as const,
    burnTxHash: row.burnTxHash,
    explorerUrl: explorerTxUrl(row.sourceChain as CctpChainId, row.burnTxHash, mode),
    sourceChain: row.sourceChain,
    destChain: row.destChain,
    isManualClaim: row.isManualClaim,
  });
}

export async function GET(request: Request) {
  return guarded("bridge/burn/status", () => handleGet(request));
}
