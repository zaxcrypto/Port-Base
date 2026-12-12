import { connection } from "next/server";
import type { Address } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import { circleRelayRailForMode } from "@/lib/circle";
import { getEscrowEnvironmentConfig } from "@/lib/env";
import { NETWORK_MODES } from "@/lib/network-mode";
import { badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { submitRefunds, syncRelays } from "@/lib/relay";
import { trackingDeps } from "@/lib/services";

const bodySchema = z.object({ paymentId: z.string().min(1).optional() }).strict();

/**
 * POST /api/admin/escrow/refund-due
 * Manually runs the escrow refund pass: submits on-chain `refund()` for every expired, unclaimed
 * escrow (or one `paymentId`) through the Circle relayer, then syncs pending txs to their on-chain
 * result. The contract only ever pays `escrow.sender`, so this can never redirect user funds. The
 * same pass runs on the cron worker; this exists so a stuck cron never strands sender funds.
 */
async function handlePost(request: Request) {
  await connection();
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const limited = await limitRequest(`admin-refund-due:${admin.id}`, 10);
  if (limited) return limited;

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return badRequest(parsed.error);
  const paymentId = parsed.data.paymentId;

  const database = db();
  const results: Record<string, { submitted?: unknown; synced?: unknown; skipped?: string }> = {};
  for (const mode of NETWORK_MODES) {
    let env;
    try {
      env = getEscrowEnvironmentConfig(mode);
    } catch (error) {
      results[mode] = { skipped: error instanceof Error ? error.message : String(error) };
      continue;
    }
    const escrows = {
      escrow: env.address as Address,
      previousEscrow: env.previousAddress as Address | undefined,
    };
    const submitted = await submitRefunds(database, circleRelayRailForMode(mode), escrows, undefined, { networkMode: mode, ...(paymentId ? { paymentId } : {}) });
    const synced = await syncRelays(database, trackingDeps(mode), mode);
    results[mode] = { submitted, synced };
  }
  const submitted = results.mainnet?.submitted;
  const synced = results.mainnet?.synced;

  await logAdminAction(admin, "escrow.refund_due", { paymentId: paymentId ?? null, submitted, synced, results });
  return Response.json({ ok: true, submitted, synced, modes: results });
}

export async function POST(request: Request) {
  return guarded("admin/escrow/refund-due", () => handlePost(request));
}
