import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isStalePendingRelay, RELAY_STALE_TX_MS } from "./relay";

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), "src", rel), "utf8");

describe("High audit fixes (#120, #122, #123)", () => {
  it("#120: detects stale pending relayer txs only at or past RELAY_STALE_TX_MS", () => {
    const t0 = new Date("2026-12-25T10:00:00.000Z");
    expect(isStalePendingRelay(null, t0)).toBe(false);
    expect(isStalePendingRelay(t0, new Date(t0.getTime() + RELAY_STALE_TX_MS - 1))).toBe(false);
    expect(isStalePendingRelay(t0, new Date(t0.getTime() + RELAY_STALE_TX_MS))).toBe(true);
    expect(isStalePendingRelay(t0, new Date(t0.getTime() + RELAY_STALE_TX_MS + 60_000))).toBe(true);
  });

  it("#122: refunds-view counts only settled items as returned and keeps pending items retryable", () => {
    const view = readSrc("app/refunds/refunds-view.tsx");
    expect(view).toContain('type ItemState = "queued" | "run" | "pending" | "fail" | "settled"');
    expect(view).toContain('setState((s) => ({ ...s, [item.id]: settled ? "settled" : "pending" }))');
    expect(view).toContain("Refund submitted - awaiting confirmation");
    expect(view).not.toContain('state[i.id] === "ok"');
  });

  it("#123: gateway marks Mint Confirmed only for finalized transfers with a mintTxHash", () => {
    const ctx = readSrc("features/gateway/gateway-context.tsx");
    const form = readSrc("features/gateway/components/gateway-claim-form.tsx");
    expect(ctx).toContain('const isFinalized = data?.status === "finalized" && Boolean(data?.mintTxHash)');
    expect(ctx).not.toContain('data?.status === "finalized" || data?.status === "attested"');
    expect(form).toContain("activeClaim.isCompleted && Boolean(activeClaim.txHash)");
  });
});
