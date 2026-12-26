export const maxDuration = 60;

import { connection } from "next/server";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { bridgeTransfers, gatewayDeposits, gatewayMints } from "@/db/schema";
import { authEnv } from "@/lib/auth";
import { sweepPendingBridgeMints } from "@/lib/bridge-sweeper";
import {
  chainSyncHopDelay,
  chainSyncShouldContinue,
  scheduleChainSyncJob,
} from "@/lib/chain-sync-jobs";
import { MAX_GATEWAY_MINT_RETRIES, sweepPendingGatewayRows } from "@/lib/gateway-reconcile";
import { apiError, badRequest, guarded } from "@/lib/http";
import { qstashReceiver, verifyQstashRequest } from "@/lib/qstash";
import { MAX_WEBHOOK_BODY_BYTES, readBodyCapped } from "@/lib/request-body";

const jobBody = z.object({
  mode: z.enum(["mainnet", "testnet"]).default("testnet"),
  hop: z.number().int().min(0).default(0),
});

/**
 * POST /api/jobs/chain-sync - one hop of the event-driven finalization chain, delivered by QStash
 * (verified via Upstash-Signature). Runs the idempotent bridge and gateway sweeps for its network
 * mode, then re-queues itself with a growing backoff only while non-terminal rows remain. A quiet
 * system schedules nothing: no burn or deposit in flight means no hops fire at all.
 */
async function handlePost(request: Request) {
  await connection();
  const receiver = qstashReceiver();
  if (!receiver) return apiError(503, "SERVICE_UNAVAILABLE", "QStash signing keys are not configured");
  const signature = request.headers.get("upstash-signature");
  const capped = await readBodyCapped(request, MAX_WEBHOOK_BODY_BYTES);
  if (!capped.ok) return apiError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  const body = capped.text;
  if (!(await verifyQstashRequest({ signature, body, requestUrl: request.url, path: "/api/jobs/chain-sync", receiver }))) {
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
  const { mode, hop } = parsed.data;

  const database = db();
  const [bridge, gateway] = await Promise.all([
    sweepPendingBridgeMints(mode).catch(() => null),
    sweepPendingGatewayRows(database, mode).catch(() => null),
  ]);

  const [bridgeRows, depositRows, mintRows] = await Promise.all([
    database
      .select({ n: sql<number>`count(*)::int` })
      .from(bridgeTransfers)
      .where(and(eq(bridgeTransfers.networkMode, mode), eq(bridgeTransfers.status, "burned"), eq(bridgeTransfers.isManualClaim, false))),
    database
      .select({ n: sql<number>`count(*)::int` })
      .from(gatewayDeposits)
      .where(and(eq(gatewayDeposits.networkMode, mode), inArray(gatewayDeposits.status, ["submitted", "indexing"]))),
    database
      .select({ n: sql<number>`count(*)::int` })
      .from(gatewayMints)
      .where(
        and(
          eq(gatewayMints.networkMode, mode),
          inArray(gatewayMints.status, ["signed", "attested"]),
          eq(gatewayMints.useForwarder, false),
          lt(gatewayMints.retryCount, MAX_GATEWAY_MINT_RETRIES),
        ),
      ),
  ]);
  const bridgePending = bridgeRows[0]?.n ?? 0;
  const gatewayPending = (depositRows[0]?.n ?? 0) + (mintRows[0]?.n ?? 0);

  const rescheduled =
    chainSyncShouldContinue({ bridgePending, gatewayPending, hop }) &&
    (await scheduleChainSyncJob({ site: authEnv().BETTER_AUTH_URL, mode, hop: hop + 1, delaySeconds: chainSyncHopDelay(hop + 1) }));

  return Response.json({
    ok: true,
    mode,
    hop,
    bridge,
    gateway: gateway ? { finalizedDeposits: gateway.finalizedDeposits, retriedMints: gateway.retriedMints, finalizedMints: gateway.finalizedMints } : null,
    bridgePending,
    gatewayPending,
    rescheduled,
  });
}

export async function POST(request: Request) {
  return guarded("jobs/chain-sync", () => handlePost(request));
}
