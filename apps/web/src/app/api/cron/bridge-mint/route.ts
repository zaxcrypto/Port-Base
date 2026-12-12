export const maxDuration = 60;

import { Receiver } from "@upstash/qstash";
import { connection } from "next/server";
import { sweepPendingBridgeMints } from "@/lib/bridge-sweeper";
import { cronAuthorized } from "@/lib/cron";
import { apiError, guarded } from "@/lib/http";
import { NETWORK_MODES } from "@/lib/network-mode";
import { verifyQstashRequest } from "@/lib/qstash";
import { MAX_WEBHOOK_BODY_BYTES, readBodyCapped } from "@/lib/request-body";

/**
 * Who may trigger a sweep: Vercel Cron (`Authorization: Bearer $CRON_SECRET`), or a QStash schedule
 * proven by its signed `Upstash-Signature` JWT (needs QSTASH_CURRENT_SIGNING_KEY and
 * QSTASH_NEXT_SIGNING_KEY). With neither configured the route refuses everything.
 */
async function authorized(request: Request, body: string): Promise<boolean | "unconfigured"> {
  const secret = process.env.CRON_SECRET?.trim();
  const currentSigningKey = process.env.QSTASH_CURRENT_SIGNING_KEY?.trim();
  const nextSigningKey = process.env.QSTASH_NEXT_SIGNING_KEY?.trim();
  if (!secret && !(currentSigningKey && nextSigningKey)) return "unconfigured";

  const auth = request.headers.get("authorization") ?? request.headers.get("upstash-forward-authorization");
  if (cronAuthorized(auth, secret)) return true;

  const signature = request.headers.get("upstash-signature");
  if (signature && currentSigningKey && nextSigningKey) {
    return verifyQstashRequest({
      signature,
      body,
      requestUrl: request.url,
      path: "/api/cron/bridge-mint",
      receiver: new Receiver({ currentSigningKey, nextSigningKey }),
    });
  }
  return false;
}

async function handleSweep(request: Request) {
  await connection();
  const capped = request.method === "POST" ? await readBodyCapped(request, MAX_WEBHOOK_BODY_BYTES) : null;
  if (capped && !capped.ok) return apiError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  const body = capped?.ok ? capped.text : "";
  const ok = await authorized(request, body);
  if (ok === "unconfigured") return apiError(503, "SERVICE_UNAVAILABLE", "Cron is not configured");
  if (!ok) return apiError(401, "UNAUTHORIZED", "Invalid cron credentials");

  const entries = await Promise.all(
    NETWORK_MODES.map(async (mode) => [mode, await sweepPendingBridgeMints(mode)] as const),
  );
  const summary = entries.reduce(
    (totals, [, result]) => ({
      checked: totals.checked + result.checked,
      minted: totals.minted + result.minted,
      pending: totals.pending + result.pending,
      failed: totals.failed + result.failed,
    }),
    { checked: 0, minted: 0, pending: 0, failed: 0 },
  );
  return Response.json({ ...summary, modes: Object.fromEntries(entries) });
}

export async function GET(request: Request) {
  return guarded("cron/bridge-mint", () => handleSweep(request));
}

export async function POST(request: Request) {
  return guarded("cron/bridge-mint", () => handleSweep(request));
}
