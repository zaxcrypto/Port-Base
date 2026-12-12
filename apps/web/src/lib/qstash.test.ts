import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@upstash/qstash", () => ({
  Client: vi.fn(),
  Receiver: vi.fn(),
}));
import type { Database } from "@/db/client";
import { cronIdle } from "./cron";
import {
  QSTASH_MAX_DELAY_S,
  refundHopDelay,
  refundJobAction,
  refundJobRequest,
  refundTargetSeconds,
} from "./qstash";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("refund timer scheduling", () => {
  it("targets expiresAt plus the 60s relay margin, in whole seconds", () => {
    const expiresAt = new Date("2026-06-01T12:00:00.500Z");
    expect(refundTargetSeconds(expiresAt)).toBe(Math.floor(expiresAt.getTime() / 1000) + 60);
  });

  it("fires exactly at the target when it is within one hop", () => {
    const now = 1_000_000;
    expect(refundHopDelay(now + 3_600, now)).toBe(3_600);
    expect(refundHopDelay(now + QSTASH_MAX_DELAY_S, now)).toBe(QSTASH_MAX_DELAY_S);
  });

  it("caps a hop at the free-tier 6-day max so long expiries chain hops", () => {
    const now = 1_000_000;
    const thirtyDays = now + 30 * 24 * 60 * 60;
    expect(refundHopDelay(thirtyDays, now)).toBe(QSTASH_MAX_DELAY_S);
    // After a 6-day hop lands, the next hop is also capped until the target is close.
    expect(refundHopDelay(thirtyDays, now + QSTASH_MAX_DELAY_S)).toBe(QSTASH_MAX_DELAY_S);
  });

  it("never schedules a negative delay for an already-due target", () => {
    expect(refundHopDelay(1_000_000, 2_000_000)).toBe(0);
  });

  it("builds a deterministic publish request per payment and hop", () => {
    const req = refundJobRequest({ site: "https://fazer.pro", paymentId: "pay_1", hop: 2, delaySeconds: 123.9 });
    expect(req.url).toBe("https://fazer.pro/api/jobs/refund-payment");
    expect(req.body).toEqual({ paymentId: "pay_1", hop: 2 });
    expect(req.delay).toBe(123);
    expect(req.deduplicationId).toBe("refund-pay_1-2");
  });
});

describe("refundJobAction", () => {
  const held = { status: "held", expiresAt: new Date("2026-06-01T12:00:00Z") };

  it("skips missing rows and anything not sitting in escrow", () => {
    expect(refundJobAction(undefined)).toBe("skip");
    expect(refundJobAction({ status: "claimed", expiresAt: held.expiresAt })).toBe("skip");
    expect(refundJobAction({ status: "refunded", expiresAt: held.expiresAt })).toBe("skip");
    expect(refundJobAction({ status: "failed", expiresAt: held.expiresAt })).toBe("skip");
    expect(refundJobAction({ status: "held", expiresAt: null })).toBe("skip");
  });

  it("reschedules while the window is still closed and refunds once it opens", () => {
    const expires = held.expiresAt.getTime();
    expect(refundJobAction(held, expires)).toBe("reschedule");
    expect(refundJobAction(held, expires + 59_999)).toBe("reschedule");
    expect(refundJobAction(held, expires + 60_000)).toBe("refund");
    expect(refundJobAction(held, expires + 600_000)).toBe("refund");
  });
});

describe("cronIdle", () => {
  const dbWith = (rows: { active: boolean }[]) => ({ execute: async () => ({ rows }) }) as unknown as Database;

  it("always runs a full pass in the first five minutes of the hour", async () => {
    const idle = { execute: async () => { throw new Error("must not query"); } } as unknown as Database;
    for (const minute of [0, 1, 4]) {
      expect(await cronIdle(idle, new Date(Date.UTC(2026, 5, 1, 12, minute)))).toBe(false);
    }
  });

  it("is idle only when the sweep finds no active work", async () => {
    const at = new Date(Date.UTC(2026, 5, 1, 12, 30));
    expect(await cronIdle(dbWith([{ active: false }]), at)).toBe(true);
    expect(await cronIdle(dbWith([{ active: true }]), at)).toBe(false);
    expect(await cronIdle(dbWith([]), at)).toBe(true);
  });
});

/** Source guards: the expiry timer's wiring, not its arithmetic. */
describe("qstash refund timer wiring", () => {
  it("job route verifies the Upstash signature before it reads the body", () => {
    const route = src("src/app/api/jobs/refund-payment/route.ts");
    expect(route).toContain("upstash-signature");
    expect(route).toContain("verifyQstashRequest({ signature, body");
    expect(route).toContain('apiError(401, "UNAUTHORIZED"');
    expect(route).toContain("submitAndSettleRefund");
    expect(route).toContain("{ ok: true, skipped: true }");
    expect(route).toContain("{ ok: true, rescheduled }");
    expect(route).toContain("REFUND_SYNC_DELAY_S");
    expect(route).toContain("REFUND_MAX_HOPS");
    // The refund destination is never a parameter: the contract pays d.sender.
    expect(route).not.toMatch(/refund\([^)]*address/i);
  });

  it("both held-transition paths arm the expiry timer", () => {
    const indexer = src("src/lib/indexer.ts");
    expect(indexer).toContain("scheduleRefundTimer({ site: escrows.site");
    const tracking = src("src/lib/tracking.ts");
    expect(tracking).toContain("scheduleRefundTimer({ site: authEnv().BETTER_AUTH_URL");
    expect(tracking).toContain('settled.status === "held"');
  });

  it("every refunded transition notifies the sender, Telegram DM included", () => {
    const relay = src("src/lib/relay.ts");
    expect(relay).toContain("notifySenderRefunded(db, row)");
    const indexer = src("src/lib/indexer.ts");
    expect(indexer).toContain("notifySenderRefunded(db, refunded)");
    const helper = src("src/lib/telegram-claim.ts");
    expect(helper).toContain("payment:refunded:${row.id}");
    expect(helper).toContain('eq(identities.platform, "telegram")');
    expect(helper).toContain("expired unclaimed and has been refunded to your wallet");
  });

  it("cron idle check precedes every worker phase and exits cleanly", () => {
    const route = src("src/app/api/cron/payments/route.ts");
    expect(route).toContain("{ ok: true, idle: true }");
    expect(route.indexOf("cronIdle(database)")).toBeLessThan(route.indexOf("runPhase("));
    const cron = src("src/lib/cron.ts");
    expect(cron).toContain("payments.status} in ('pending', 'held')");
    expect(cron).toContain("xMentions.status} = 'pending'");
    expect(cron).toContain("xClaimMentions.status} in ('pending', 'claiming')");
  });
});

describe("qstashClient region endpoint", () => {
  const env = { token: process.env.QSTASH_TOKEN, url: process.env.QSTASH_URL };
  const restore = () => {
    for (const [key, val] of [
      ["QSTASH_TOKEN", env.token],
      ["QSTASH_URL", env.url],
    ] as const) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  };

  it("forwards QSTASH_URL as the client baseUrl (US region endpoint)", async () => {
    vi.resetModules();
    process.env.QSTASH_TOKEN = "tok_test";
    process.env.QSTASH_URL = "https://qstash-us-east-1.upstash.io";
    try {
      const { Client } = await import("@upstash/qstash");
      const { qstashClient } = await import("./qstash");
      expect(qstashClient()).not.toBeNull();
      expect(Client).toHaveBeenCalledWith({
        token: "tok_test",
        baseUrl: "https://qstash-us-east-1.upstash.io",
      });
    } finally {
      restore();
    }
  });

  it("falls back to the SDK default endpoint when QSTASH_URL is unset", async () => {
    vi.resetModules();
    process.env.QSTASH_TOKEN = "tok_test";
    delete process.env.QSTASH_URL;
    try {
      const { Client } = await import("@upstash/qstash");
      const { qstashClient } = await import("./qstash");
      expect(qstashClient()).not.toBeNull();
      expect(Client).toHaveBeenCalledWith({ token: "tok_test", baseUrl: undefined });
    } finally {
      restore();
    }
  });
});
