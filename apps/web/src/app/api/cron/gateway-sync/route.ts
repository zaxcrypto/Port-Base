export const maxDuration = 60;

import { connection } from "next/server";
import { db } from "@/db/client";
import { sweepPendingGatewayRows } from "@/lib/gateway-reconcile";
import { cronAuthorized } from "@/lib/cron";
import { apiError, guarded } from "@/lib/http";
import { NETWORK_MODES } from "@/lib/network-mode";

/** GET /api/cron/gateway-sync - backstop sweep; /api/gateway/history also triggers it on read. */
export async function GET(request: Request) {
  return guarded("cron/gateway-sync", async () => {
    await connection();
    const auth = request.headers.get("authorization") ?? request.headers.get("upstash-forward-authorization");
    if (!cronAuthorized(auth, process.env.CRON_SECRET)) {
      return apiError(401, "UNAUTHORIZED", "Invalid cron secret");
    }
    const entries = await Promise.all(
      NETWORK_MODES.map(async (mode) => [mode, await sweepPendingGatewayRows(db(), mode)] as const),
    );
    const result = entries.reduce(
      (totals, [, modeResult]) => ({
        finalizedDeposits: totals.finalizedDeposits + modeResult.finalizedDeposits,
        retriedMints: totals.retriedMints + modeResult.retriedMints,
        finalizedMints: totals.finalizedMints + modeResult.finalizedMints,
      }),
      { finalizedDeposits: 0, retriedMints: 0, finalizedMints: 0 },
    );
    return Response.json({ ok: true, ...result, modes: Object.fromEntries(entries) });
  });
}
