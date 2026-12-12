import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const requiredIndexes = [
  "gateway_deposits_user_mode_idem_uidx",
  "gateway_mints_user_mode_idem_uidx",
  "rate_limits_window_start_idx",
  "payments_mode_status_created_idx",
  "payments_mode_recipient_created_idx",
  "payments_mode_held_expires_idx",
  "fazer_transfers_sender_mode_created_idx",
  "fazer_transfers_recipient_mode_created_idx",
  "bridge_transfers_user_mode_created_idx",
  "bridge_transfers_mode_burned_auto_idx",
  "gateway_mints_mode_attested_retry_idx",
  "notifications_user_mode_unread_idx",
  "chat_messages_conv_unread_idx",
  "chat_calls_status_created_idx",
  "chat_call_signals_created_at_idx",
  "farcaster_sign_ins_expires_at_idx",
  "x_oauth_flows_expires_at_idx",
  "x_claim_sessions_expires_at_idx",
];

describe("Phase 4 hot-path migration and schema sync", () => {
  it("creates and registers migration 0062", () => {
    const migration = src("drizzle/0062_perf_hot_path_indexes.sql");
    expect(migration).toContain('ALTER TABLE "gateway_deposits" ADD COLUMN IF NOT EXISTS "idempotency_key" text;');
    expect(migration).toContain('ALTER TABLE "gateway_mints" ADD COLUMN IF NOT EXISTS "idempotency_key" text;');
    for (const name of requiredIndexes) {
      expect(migration).toContain(`"${name}"`);
      expect(migration).toContain("IF NOT EXISTS");
    }
    const journal = JSON.parse(src("drizzle/meta/_journal.json")) as {
      entries: Array<{ idx: number; version: string; tag: string; breakpoints: boolean }>;
    };
    // Registered in the journal in order, with later migrations (app lock controls and beyond)
    // free to follow it.
    expect(journal.entries.find((entry) => entry.tag === "0062_perf_hot_path_indexes")).toMatchObject({
      idx: 62,
      version: "7",
      tag: "0062_perf_hot_path_indexes",
      breakpoints: true,
    });
  });

  it("syncs every hot-path index into the Drizzle schema once", () => {
    const schema = src("src/db/schema.ts");
    for (const name of requiredIndexes) {
      expect(schema).toContain(name);
      expect(schema.match(new RegExp(name, "g"))).toHaveLength(1);
    }
    expect(schema).toContain('idempotencyKey: text("idempotency_key")');
  });
});

describe("Phase 4 bounded SSE streams", () => {
  for (const rel of ["src/app/api/wallet/stream/route.ts", "src/app/api/bridge/stream/route.ts"]) {
    it(`${rel} rotates before the platform duration limit`, () => {
      const route = src(rel);
      // The wallet stream rotates every 180s under a 200s budget (fewer reconnects, less connect CPU);
      // the bridge stream keeps the 50s / 60s pair.
      const wallet = rel.includes("wallet");
      expect(route).toContain(wallet ? "export const maxDuration = 200" : "export const maxDuration = 60");
      expect(route).toContain(wallet ? "STREAM_LIFETIME_MS = 180_000" : "STREAM_LIFETIME_MS = 50_000");
      expect(route).toContain(String.raw`retry: 3000\nevent: close\ndata: {\"reason\":\"rotate\"}\n\n`);
      expect(route).toContain("clearTimeout(lifetimeTimer)");
      expect(route).toContain('"X-Accel-Buffering": "no"');
    });
  }

  it("prevents overlapping bridge stream ticks and uses mode-aware Solana recipients", () => {
    const route = src("src/app/api/bridge/stream/route.ts");
    expect(route).toContain("let inFlight = false");
    expect(route).toContain("if (closed || inFlight) return");
    expect(route).toContain("inFlight = true");
    expect(route).toContain("inFlight = false");
    expect(route).toContain("solanaAddressToUsdcAtaBytes32(addr, mode)");
  });
});

describe("Phase 4 route duration bounds", () => {
  it("bounds cron and job routes at sixty seconds", () => {
    for (const rel of [
      "src/app/api/cron/payments/route.ts",
      "src/app/api/cron/gateway-sync/route.ts",
      "src/app/api/cron/bridge-mint/route.ts",
      "src/app/api/jobs/refund-payment/route.ts",
    ]) {
      expect(src(rel)).toContain("export const maxDuration = 60");
    }
  });

  it("bounds hot read routes at ten seconds", () => {
    for (const rel of [
      "src/app/api/payments/route.ts",
      "src/app/api/notifications/route.ts",
      "src/app/api/bridge/history/route.ts",
      "src/app/api/gateway/history/route.ts",
      "src/app/api/gateway/balance/route.ts",
      "src/app/api/settings/route.ts",
      "src/app/api/settings/network-mode/route.ts",
      "src/app/api/chat/conversations/route.ts",
      "src/app/api/wallet/refresh/route.ts",
      "src/app/api/auth/2fa/status/route.ts",
    ]) {
      expect(src(rel)).toContain("export const maxDuration = 10");
    }
  });
});

describe("Phase 4 bounded sweep queries", () => {
  it("bounds stale call expiry", () => {
    const source = src("src/lib/chat-calls.ts");
    const expire = source.slice(source.indexOf("export async function expireStaleCalls"));
    expect(expire).toContain(".limit(50)");
  });

  it("bounds payment relay, refund relay, tracking, and worker sweeps", () => {
    const relay = src("src/lib/relay.ts");
    expect(relay.match(/\.limit\(50\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    const tracking = src("src/lib/tracking.ts");
    expect(tracking.match(/\.limit\(50\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    const payments = src("src/lib/payments.ts");
    expect(payments).toContain(".limit(50)");
  });
});

describe("Phase 4 external fetch timeouts", () => {
  const files = [
    "gateway.ts",
    "circle-webhooks.ts",
    "x.ts",
    "x-users.ts",
    "google.ts",
    "github.ts",
    "farcaster.ts",
    "discord.ts",
    "telegram.ts",
    "alerts.ts",
    "payment-pin.ts",
    "two-step-alerts.ts",
  ];

  it("applies a ten second abort signal to direct external fetches", () => {
    for (const file of files) {
      const source = src(`src/lib/${file}`);
      expect(source).toContain("AbortSignal.timeout(10_000)");
      const calls = source.match(/await\s+(?:\(p\.fetchImpl \?\? fetch\)|fetchImpl|fetch)\(/g) ?? [];
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        const at = source.indexOf(call);
        expect(source.slice(at, at + 400)).toContain("signal:");
      }
    }
  });

  it("preserves the explicit email OTP attempt timeout signal", () => {
    const source = src("src/lib/email-otp.ts");
    expect(source).toContain("new AbortController()");
    expect(source).toContain("setTimeout(() => controller.abort(), timeoutMs)");
    expect(source).toContain("signal: controller.signal");
  });
});
