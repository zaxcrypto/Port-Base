import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { describeDb, freshDatabase } from "@/db/testing";
import { alertsFromReport, sendAlerts } from "./alerts";

describeDb("alerts", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  const fakeWebhook = () => {
    const bodies: unknown[] = [];
    const impl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    return { impl, bodies };
  };

  it("turns stuck payments, orphan deposits and a balance mismatch into alerts", () => {
    const alerts = alertsFromReport({
      stuck: ["p1", "p2"],
      reconciliation: { orphanDeposits: [7n], balance: { ok: false, onChain: 1n, held: 5n, pending: 0n } },
    });
    expect(alerts.map((a) => a.key)).toEqual(["stuck-payments", "orphan-deposits", "escrow-balance"]);
    expect(alertsFromReport({ stuck: [], reconciliation: { orphanDeposits: [], balance: { ok: true, onChain: 5n, held: 5n, pending: 0n } } })).toEqual([]);
  });

  it("posts each alert to the webhook at most once an hour", async () => {
    const hook = fakeWebhook();
    const alert = [{ key: "stuck-payments", text: "2 payments stuck" }];
    const t0 = new Date("2026-10-10T06:00:00Z");
    await sendAlerts(t.db, alert, { webhookUrl: "https://hooks.example/x", fetchImpl: hook.impl, now: t0 });
    await sendAlerts(t.db, alert, { webhookUrl: "https://hooks.example/x", fetchImpl: hook.impl, now: new Date(t0.getTime() + 30 * 60_000) });
    await sendAlerts(t.db, alert, { webhookUrl: "https://hooks.example/x", fetchImpl: hook.impl, now: new Date(t0.getTime() + 61 * 60_000) });
    expect(hook.bodies).toHaveLength(2);
    expect(hook.bodies[0]).toEqual({ text: "Fazer alert: 2 payments stuck", content: "Fazer alert: 2 payments stuck" });
  });

  it("still logs when no webhook is configured, and never throws when the webhook fails", async () => {
    const write = vi.spyOn(console, "error").mockImplementation(() => {});
    await sendAlerts(t.db, [{ key: "escrow-balance", text: "mismatch" }], {});
    const failing = (async () => {
      throw new Error("down");
    }) as typeof fetch;
    await expect(sendAlerts(t.db, [{ key: "orphan-deposits", text: "orphans" }], { webhookUrl: "https://hooks.example/x", fetchImpl: failing })).resolves.toBeUndefined();
    expect(write).toHaveBeenCalled();
    write.mockRestore();
  });
});
