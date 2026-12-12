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

  it("alerts on broken non-USDC assets with money at stake, but never twice for USDC or for empty rows", () => {
    const usdc = "0x00000000000000000000000000000000000000aa" as const;
    const stock = "0xb20000000000000000000058b8c947e44011dfe6" as const;
    const phantom = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as const;
    const empty = "0x00000000000000000000000000000000000000bb" as const;
    const alerts = alertsFromReport({
      stuck: [],
      reconciliation: {
        orphanDeposits: [],
        // The USDC bucket is fine; only the stock and the unreadable phantom token are broken.
        balance: { ok: true, onChain: 5n, held: 5n, pending: 0n },
        assets: [
          { token: usdc, ok: true, onChain: 5n, heldTotal: 5n, held: 5n, pending: 0n },
          { token: stock, ok: false, onChain: 99n, heldTotal: 100n, held: 100n, pending: 0n },
          { token: phantom, ok: false, onChain: 0n, heldTotal: null, held: 40n, pending: 10n, error: 'function "balanceOf" returned no data' },
          // Nothing at stake here even though the read failed: no alert, report-only.
          { token: empty, ok: false, onChain: 0n, heldTotal: null, held: 0n, pending: 0n, error: "reverted" },
        ],
      },
    });
    expect(alerts.map((a) => a.key)).toEqual([`escrow-asset-${stock}`, `escrow-asset-${phantom}`]);
    expect(alerts[1]?.text).toContain("cannot be read on-chain");

    // When USDC itself is broken its own escrow-balance alert carries it; the per-asset loop skips the duplicate.
    const usdcBroken = alertsFromReport({
      stuck: [],
      reconciliation: {
        orphanDeposits: [],
        balance: { ok: false, onChain: 4n, held: 5n, pending: 0n },
        assets: [{ token: usdc, ok: false, onChain: 4n, heldTotal: null, held: 5n, pending: 0n }],
      },
    });
    expect(usdcBroken.map((a) => a.key)).toEqual(["escrow-balance"]);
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
  it("a failed delivery is retried after the lease, not suppressed for the full window", async () => {
    const t0 = new Date("2026-10-10T07:00:00Z");
    const calls: number[] = [];
    const fail503 = (async () => (calls.push(1), new Response(null, { status: 503 }))) as typeof fetch;
    await sendAlerts(t.db, [{ key: "lease-503", text: "x" }], { webhookUrl: "https://hooks.example/x", fetchImpl: fail503, now: t0 });
    // One minute later the lease still holds: no hammering on every pass.
    await sendAlerts(t.db, [{ key: "lease-503", text: "x" }], { webhookUrl: "https://hooks.example/x", fetchImpl: fail503, now: new Date(t0.getTime() + 60_000) });
    expect(calls).toHaveLength(1);
    // Three minutes later the lease expired, so the pass retries, and on success the hour starts.
    const ok = fakeWebhook();
    await sendAlerts(t.db, [{ key: "lease-503", text: "x" }], { webhookUrl: "https://hooks.example/x", fetchImpl: ok.impl, now: new Date(t0.getTime() + 3 * 60_000) });
    expect(calls).toHaveLength(1);
    expect(ok.bodies).toHaveLength(1);
    await sendAlerts(t.db, [{ key: "lease-503", text: "x" }], { webhookUrl: "https://hooks.example/x", fetchImpl: ok.impl, now: new Date(t0.getTime() + 13 * 60_000) });
    expect(ok.bodies).toHaveLength(1);
  });

  it("an unreachable webhook behaves like a failed delivery", async () => {
    const t0 = new Date("2026-10-10T08:00:00Z");
    const calls: number[] = [];
    const down = (async () => (calls.push(1), Promise.reject(new Error("down")))) as unknown as typeof fetch;
    await sendAlerts(t.db, [{ key: "lease-down", text: "x" }], { webhookUrl: "https://hooks.example/x", fetchImpl: down, now: t0 });
    await sendAlerts(t.db, [{ key: "lease-down", text: "x" }], { webhookUrl: "https://hooks.example/x", fetchImpl: down, now: new Date(t0.getTime() + 60_000) });
    expect(calls).toHaveLength(1);
    await sendAlerts(t.db, [{ key: "lease-down", text: "x" }], { webhookUrl: "https://hooks.example/x", fetchImpl: down, now: new Date(t0.getTime() + 3 * 60_000) });
    expect(calls).toHaveLength(2);
  });

  it("a delivered alert stays quiet for an hour, then resends", async () => {
    const t0 = new Date("2026-10-10T09:00:00Z");
    const ok = fakeWebhook();
    const alert = [{ key: "lease-ok", text: "x" }];
    await sendAlerts(t.db, alert, { webhookUrl: "https://hooks.example/x", fetchImpl: ok.impl, now: t0 });
    await sendAlerts(t.db, alert, { webhookUrl: "https://hooks.example/x", fetchImpl: ok.impl, now: new Date(t0.getTime() + 59 * 60_000) });
    await sendAlerts(t.db, alert, { webhookUrl: "https://hooks.example/x", fetchImpl: ok.impl, now: new Date(t0.getTime() + 61 * 60_000) });
    expect(ok.bodies).toHaveLength(2);
  });

  it("two concurrent passes deliver the same alert exactly once", async () => {
    const t0 = new Date("2026-10-10T10:00:00Z");
    const ok = fakeWebhook();
    const alert = [{ key: "lease-race", text: "x" }];
    await Promise.all([
      sendAlerts(t.db, alert, { webhookUrl: "https://hooks.example/x", fetchImpl: ok.impl, now: t0 }),
      sendAlerts(t.db, alert, { webhookUrl: "https://hooks.example/x", fetchImpl: ok.impl, now: t0 }),
    ]);
    expect(ok.bodies).toHaveLength(1);
  });
});
