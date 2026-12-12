import { Client, Receiver } from "@upstash/qstash";
import { authEnv } from "./auth";
import { log } from "./log";

/**
 * Per-payment refund timers on Upstash QStash: each escrow deposit that lands `held` schedules a
 * delayed POST to /api/jobs/refund-payment for the moment its claim window closes, instead of the
 * payments cron polling every expiry every minute. QStash's free tier caps a single delay, so a
 * long expiry chains hops: each job re-schedules the next until the window actually opens.
 *
 * QSTASH_TOKEN (outbound) and the two signing keys (inbound verification) are env-only. With no
 * token the helpers no-op with a warning - the payments cron still refunds, only slower.
 */

/** Longest single hop the QStash free tier accepts: 6 days, in seconds. */
export const QSTASH_MAX_DELAY_S = 6 * 24 * 60 * 60;

/** Short follow-up after a refund tx is submitted but not yet confirmed on-chain. */
export const REFUND_SYNC_DELAY_S = 30;

/** Bound on chained hops so a stuck refund can never loop jobs forever. */
export const REFUND_MAX_HOPS = 50;

let client: Client | undefined;

/** The outbound QStash client, or null when QSTASH_TOKEN is unset (local dev/tests). */
export function qstashClient(): Client | null {
  const token = process.env.QSTASH_TOKEN?.trim();
  if (!token) return null;
  // QSTASH_URL pins the project's region endpoint (e.g. us-east-1); unset means SDK default.
  client ??= new Client({ token, baseUrl: process.env.QSTASH_URL?.trim() || undefined });
  return client;
}

/** The inbound signature verifier, or null when the signing keys are unset. */
export function qstashReceiver(): Receiver | null {
  const currentSigningKey = process.env.QSTASH_CURRENT_SIGNING_KEY?.trim();
  const nextSigningKey = process.env.QSTASH_NEXT_SIGNING_KEY?.trim();
  if (!currentSigningKey || !nextSigningKey) return null;
  return new Receiver({ currentSigningKey, nextSigningKey });
}

/**
 * Verify an inbound QStash signature bound to this route's URL: the JWT's `sub` must equal the
 * URL it was published to, so a signature minted for a different route fails. Accepted: the
 * canonical `${BETTER_AUTH_URL}${path}` (skipped silently if authEnv is not configured) or the
 * actual request URL. Never throws - returns false on any error.
 */
export async function verifyQstashRequest(p: {
  signature: string | null;
  body: string;
  requestUrl: string;
  path: string;
  receiver?: Receiver | null;
}): Promise<boolean> {
  if (!p.signature) return false;
  const receiver = p.receiver === undefined ? qstashReceiver() : p.receiver;
  if (!receiver) return false;
  const urls = [p.requestUrl];
  try {
    urls.unshift(`${authEnv().BETTER_AUTH_URL}${p.path}`);
  } catch { /* BETTER_AUTH_URL not configured - requestUrl only */ }
  for (const url of urls) {
    try {
      if (await receiver.verify({ signature: p.signature, body: p.body, url })) return true;
    } catch { /* try the other URL */ }
  }
  return false;
}

/** The epoch second a payment's refund window opens: expiresAt plus the 60s relay margin. */
export function refundTargetSeconds(expiresAt: Date): number {
  return Math.floor((expiresAt.getTime() + 60_000) / 1000);
}

/** Seconds until the next hop fires: the target, capped at the free-tier max single delay. */
export function refundHopDelay(targetSeconds: number, nowSeconds = Math.floor(Date.now() / 1000)): number {
  return Math.max(0, Math.min(targetSeconds - nowSeconds, QSTASH_MAX_DELAY_S));
}

/** What one hop asks QStash to deliver: deterministic per (payment, hop) so re-schedules dedupe. */
export function refundJobRequest(p: { site: string; paymentId: string; hop: number; delaySeconds: number }) {
  return {
    url: `${p.site}/api/jobs/refund-payment`,
    body: { paymentId: p.paymentId, hop: p.hop },
    delay: Math.max(0, Math.floor(p.delaySeconds)),
    deduplicationId: `refund-${p.paymentId}-${p.hop}`,
    retries: 3,
  } as const;
}

/** Queue the next hop for a payment's refund timer. False when QStash is not configured. */
export async function scheduleRefundJob(p: { site: string; paymentId: string; hop: number; delaySeconds: number }): Promise<boolean> {
  const c = qstashClient();
  if (!c) {
    log.warn("qstash not configured; refund timer not scheduled", { paymentId: p.paymentId });
    return false;
  }
  await c.publishJSON(refundJobRequest(p));
  return true;
}

/** Arm the expiry timer for a freshly-held escrow payment. Never throws: a QStash outage only
 * means the backup cron handles the refund a little later. */
export async function scheduleRefundTimer(p: { site: string; paymentId: string; expiresAt: Date }): Promise<void> {
  try {
    await scheduleRefundJob({ site: p.site, paymentId: p.paymentId, hop: 0, delaySeconds: refundHopDelay(refundTargetSeconds(p.expiresAt)) });
  } catch (error) {
    log.warn("refund timer schedule failed", { paymentId: p.paymentId, error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * What the refund job should do with a payment row: skip work that's already done, hop forward
 * when the window is still closed (multi-hop expiry), or refund.
 */
export function refundJobAction(row: { expiresAt: Date | null; status: string } | undefined, nowMs = Date.now()): "skip" | "reschedule" | "refund" {
  if (!row || !row.expiresAt || row.status !== "held") return "skip";
  return nowMs < row.expiresAt.getTime() + 60_000 ? "reschedule" : "refund";
}
