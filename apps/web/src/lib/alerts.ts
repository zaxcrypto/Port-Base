import { eq, lt, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { alertsSent } from "@/db/schema";
import type { Reconciliation } from "./indexer";
import { log } from "./log";

/**
 * Alerts for problems that need a person: payments stuck in pending, deposits no payment accounts for,
 * and an escrow balance the database cannot explain. Always logged; also posted to ALERT_WEBHOOK_URL
 * (Slack or Discord) at most once an hour per alert while the problem lasts.
 */

export interface Alert {
  key: string;
  text: string;
}

export function alertsFromReport(report: { stuck: string[]; reconciliation?: Pick<Reconciliation, "orphanDeposits" | "balance"> & { assets?: Reconciliation["assets"] } }): Alert[] {
  const alerts: Alert[] = [];
  if (report.stuck.length > 0) {
    alerts.push({ key: "stuck-payments", text: `${report.stuck.length} payment(s) pending for over 10 minutes: ${report.stuck.join(", ")}` });
  }
  const reconciliation = report.reconciliation;
  if (reconciliation && reconciliation.orphanDeposits.length > 0) {
    alerts.push({ key: "orphan-deposits", text: `escrow deposits no payment accounts for: ${reconciliation.orphanDeposits.join(", ")}` });
  }
  if (reconciliation && !reconciliation.balance.ok) {
    const b = reconciliation.balance;
    alerts.push({ key: "escrow-balance", text: `escrow holds ${b.onChain} units; the database expects ${b.held} to ${b.held + b.pending}` });
  }
  // The USDC check above has its own alert; every other asset with money at stake gets one too, so
  // a broken or drifting non-USDC bucket (stocks, native ETH) never hides in the pass report. Rows
  // with nothing held or pending stay report-only: there is nothing at stake to wake anyone for.
  for (const asset of reconciliation?.assets ?? []) {
    if (asset.ok || asset.held + asset.pending === 0n) continue;
    // The USDC asset is what the escrow-balance alert above already reports, exactly; skip it here.
    if (
      reconciliation?.balance &&
      asset.onChain === reconciliation.balance.onChain &&
      asset.held === reconciliation.balance.held &&
      asset.pending === reconciliation.balance.pending
    ) {
      continue;
    }
    const key = `escrow-asset-${asset.token.toLowerCase()}`;
    alerts.push({
      key,
      text: asset.error
        ? `escrow asset ${asset.token} cannot be read on-chain (${asset.error.slice(0, 120)}); the database expects ${asset.held} held + ${asset.pending} pending`
        : `escrow asset ${asset.token} holds ${asset.onChain} units on-chain; the database expects ${asset.held} to ${asset.held + asset.pending}`,
    });
  }
  return alerts;
}

const RESEND_AFTER_MS = 60 * 60 * 1000;
/** A claimed send owns the alert for this long even when its delivery fails, so a dead webhook is
    retried minutes later instead of being silenced for the full resend window. */
const ALERT_LEASE_MS = 2 * 60 * 1000;

export async function sendAlerts(db: Database, alerts: Alert[], p: { webhookUrl?: string; fetchImpl?: typeof fetch; now?: Date }): Promise<void> {
  const now = p.now ?? new Date();
  for (const alert of alerts) {
    log.error("alert", { alert: alert.key, detail: alert.text });
    if (!p.webhookUrl) continue;

    // Claim the right to send atomically, so concurrent passes do not double-post. The stamped
    // value is a lease, not a delivery record: it sits inside the resend window, so a failed send
    // becomes claimable again once the lease expires while concurrent passes stay blocked.
    const leaseUntil = new Date(now.getTime() - RESEND_AFTER_MS + ALERT_LEASE_MS);
    const [claimed] = await db
      .insert(alertsSent)
      .values({ key: alert.key, lastSentAt: leaseUntil })
      .onConflictDoUpdate({
        target: alertsSent.key,
        set: { lastSentAt: leaseUntil },
        setWhere: lt(alertsSent.lastSentAt, sql`${new Date(now.getTime() - RESEND_AFTER_MS)}`),
      })
      .returning({ key: alertsSent.key });
    if (!claimed) continue;

    const text = `Fazer alert: ${alert.text}`;
    try {
      const res = await (p.fetchImpl ?? fetch)(p.webhookUrl, {
        signal: AbortSignal.timeout(10_000),
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, content: text }),
      });
      if (!res.ok) {
        log.error("alert webhook failed", { status: res.status, alert: alert.key });
      } else {
        // Confirmed delivery: the full resend window starts now.
        await db.update(alertsSent).set({ lastSentAt: now }).where(eq(alertsSent.key, alert.key));
      }
    } catch (error) {
      log.error("alert webhook unreachable", { alert: alert.key, error: error instanceof Error ? error.message : String(error) });
    }
  }
}
