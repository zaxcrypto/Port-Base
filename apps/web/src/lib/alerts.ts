import { lt, sql } from "drizzle-orm";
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

export function alertsFromReport(report: { stuck: string[]; reconciliation?: Pick<Reconciliation, "orphanDeposits" | "balance"> }): Alert[] {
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
  return alerts;
}

const RESEND_AFTER_MS = 60 * 60 * 1000;

export async function sendAlerts(db: Database, alerts: Alert[], p: { webhookUrl?: string; fetchImpl?: typeof fetch; now?: Date }): Promise<void> {
  const now = p.now ?? new Date();
  for (const alert of alerts) {
    log.error("alert", { alert: alert.key, detail: alert.text });
    if (!p.webhookUrl) continue;

    // Claim the right to send atomically, so concurrent passes do not double-post.
    const [claimed] = await db
      .insert(alertsSent)
      .values({ key: alert.key, lastSentAt: now })
      .onConflictDoUpdate({
        target: alertsSent.key,
        set: { lastSentAt: now },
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
      if (!res.ok) log.error("alert webhook failed", { status: res.status, alert: alert.key });
    } catch (error) {
      log.error("alert webhook unreachable", { alert: alert.key, error: error instanceof Error ? error.message : String(error) });
    }
  }
}
