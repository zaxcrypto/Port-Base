import { after } from "next/server";
import { log } from "./log";
import type { NetworkMode } from "./network-mode";
import { qstashClient } from "./qstash";

/**
 * Runs a follow-up task after the response, keeping the serverless invocation alive. Outside a
 * request scope (unit tests invoking handlers directly) `after` throws, so the task just runs
 * inline instead - correctness never depends on the scheduling primitive.
 */
export function afterRequestScope(task: () => Promise<void>): void {
  try {
    after(() => {
      void task();
    });
  } catch {
    void task();
  }
}

/**
 * Event-driven finalization for bridge mints and Gateway rows, replacing the old in-process
 * 20-second sweeper interval (which barely ran on serverless anyway) and any hot polling:
 *
 * - A burn, gateway deposit or mint arms hop 0 of a QStash hop chain for its network mode.
 * - Circle wallet webhooks (transactions.*) nudge an immediate sweep as the fast path.
 * - Each hop runs both idempotent sweeps and re-queues itself with a growing backoff only while
 *   non-terminal rows remain, so a quiet system schedules nothing at all.
 *
 * CCTP attestation readiness has no push channel anywhere (Circle Iris is pull-only), so the hop
 * chain is the time-based fallback - sparse, bounded, and only active while work actually exists.
 */

/** Bound on chained hops so a stuck row can never loop jobs forever. */
export const CHAIN_SYNC_MAX_HOPS = 30;

/**
 * Seconds before the hop fires, by hop index: fast chains attest in seconds so the chain starts
 * hot and cools off - 15s, 30s, 1m, 2m, 4m, then a flat 8m. Thirty hops span roughly 3.5 hours,
 * after which the daily cron backstop and read-time reconcile remain.
 */
export function chainSyncHopDelay(hop: number): number {
  const ladder = [15, 30, 60, 120, 240];
  return hop < ladder.length ? ladder[hop] : 480;
}

/** What one hop asks QStash to deliver: deterministic per (mode, hop) so overlapping chains converge. */
export function chainSyncJobRequest(p: { site: string; mode: NetworkMode; hop: number; delaySeconds: number }) {
  return {
    url: `${p.site}/api/jobs/chain-sync`,
    body: { mode: p.mode, hop: p.hop },
    delay: Math.max(0, Math.floor(p.delaySeconds)),
    deduplicationId: `chainsync-${p.mode}-${p.hop}`,
    retries: 3,
  } as const;
}

/** Queue one hop. False when QStash is not configured (local dev/tests). */
export async function scheduleChainSyncJob(p: { site: string; mode: NetworkMode; hop: number; delaySeconds: number }): Promise<boolean> {
  const c = qstashClient();
  if (!c) {
    log.warn("qstash not configured; chain-sync hop not scheduled", { mode: p.mode, hop: p.hop });
    return false;
  }
  await c.publishJSON(chainSyncJobRequest(p));
  return true;
}

/**
 * Arm the hop chain for a mode, typically right after a burn/deposit/mint is accepted. Never
 * throws: a QStash outage only means the daily cron backstop finalizes a little later.
 */
export async function armChainSync(p: { site: string; mode: NetworkMode }): Promise<void> {
  if (!p.site) return;
  try {
    await scheduleChainSyncJob({ site: p.site, mode: p.mode, hop: 0, delaySeconds: chainSyncHopDelay(0) });
  } catch (error) {
    log.warn("chain-sync arm failed", { mode: p.mode, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Whether another hop is worth scheduling: anything non-terminal left, within the hop budget. */
export function chainSyncShouldContinue(p: { bridgePending: number; gatewayPending: number; hop: number }): boolean {
  return p.hop < CHAIN_SYNC_MAX_HOPS && p.bridgePending + p.gatewayPending > 0;
}
