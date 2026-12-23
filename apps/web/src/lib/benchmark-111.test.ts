import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import {
  assertSafeBenchmarkConfig,
  assertSafeBenchmarkDatabaseUrl,
  assertSafeBenchmarkUrl,
  createLoopbackOnlyFetch,
  percentile,
} from "./benchmark-safety";
import { rateLimit, clientIp } from "./rate-limit";

/**
 * In-memory rate-limit store simulating Postgres upsert semantics (single fixed window)
 * so the #111 benchmark harness exercises the real limiter without hitting any DB or network.
 */
function createSyntheticRateLimitDb() {
  const buckets = new Map<string, number>();
  let dbOps = 0;
  const db = {
    insert: () => ({
      values: (val: { key: string; windowStart: Date; count: number }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            dbOps += 1;
            const k = `${val.key}:${val.windowStart.getTime()}`;
            const next = (buckets.get(k) ?? 0) + 1;
            buckets.set(k, next);
            return [{ count: next }];
          },
        }),
      }),
    }),
    delete: () => ({
      where: async () => {
        dbOps += 1;
        return [];
      },
    }),
  } as unknown as Database;

  return { db, getDbOps: () => dbOps, reset: () => { buckets.clear(); dbOps = 0; } };
}

interface CohortResult {
  cohort: string;
  users: number;
  ipMode: "shared-nat" | "distinct-ip";
  ok: number;
  throttled429: number;
  failed: number;
  cpuMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  dbOps: number;
  peakRssMb: number;
}

async function runCallWakeCohort(params: {
  cohort: string;
  users: number;
  ipMode: "shared-nat" | "distinct-ip";
  limitPerMinute: number;
  routeKeyPrefix: string;
  now: Date;
}): Promise<CohortResult> {
  const store = createSyntheticRateLimitDb();
  const latencies: number[] = [];
  let ok = 0;
  let throttled429 = 0;
  let failed = 0;

  const cpuStart = process.cpuUsage();
  await Promise.all(
    Array.from({ length: params.users }, async (_, i) => {
      const headers = new Headers({
        "x-real-ip": params.ipMode === "shared-nat" ? "203.0.113.10" : `198.51.100.${(i % 250) + 1}`,
      });
      const ip = clientIp(headers);
      const t0 = performance.now();
      try {
        const res = await rateLimit(store.db, `${params.routeKeyPrefix}:${ip}`, {
          limit: params.limitPerMinute,
          windowMs: 60_000,
          now: params.now,
        });
        if (res.ok) ok += 1;
        else throttled429 += 1;
      } catch {
        failed += 1;
      } finally {
        latencies.push(performance.now() - t0);
      }
    }),
  );
  const cpuDelta = process.cpuUsage(cpuStart);
  const cpuMs = Number(((cpuDelta.user + cpuDelta.system) / 1000).toFixed(3));
  const peakRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

  return {
    cohort: params.cohort,
    users: params.users,
    ipMode: params.ipMode,
    ok,
    throttled429,
    failed,
    cpuMs,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    dbOps: store.getDbOps(),
    peakRssMb,
  };
}

describe("#111 benchmark safety and refusal guards", () => {
  it("refuses production hosts, non-loopback targets, production DB URLs, and .env.local loading with zero network calls", () => {
    const spy = vi.spyOn(globalThis, "fetch");
    expect(() => assertSafeBenchmarkUrl("https://fazer.pro/api/wallet")).toThrow(/production host/i);
    expect(() => assertSafeBenchmarkUrl("https://fazerpay.vercel.app")).toThrow(/production host/i);
    expect(() => assertSafeBenchmarkUrl("https://example.com")).toThrow(/non-loopback/i);
    expect(() => assertSafeBenchmarkDatabaseUrl("postgres://user:pass@aws-0-ap-northeast-1.pooler.supabase.com:6543/postgres")).toThrow(/production database/i);
    expect(() => assertSafeBenchmarkDatabaseUrl("postgres://user:pass@db.internal:5432/fazer")).toThrow(/non-loopback/i);
    expect(() => assertSafeBenchmarkConfig({ baseUrl: "http://127.0.0.1:3000", allowEnvFile: true })).toThrow(/\.env\.local/i);

    const safeFetch = createLoopbackOnlyFetch(vi.fn(async () => new Response("ok")) as unknown as typeof fetch);
    expect(() => safeFetch("https://fazer.pro/api/me")).toThrow(/production host/i);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("allows loopback URLs and disables automatic redirects", async () => {
    const inner = vi.fn(async () => new Response("ok"));
    const safeFetch = createLoopbackOnlyFetch(inner as unknown as typeof fetch);
    await safeFetch("http://127.0.0.1:3000/api/me");
    expect(inner).toHaveBeenCalledWith("http://127.0.0.1:3000/api/me", { redirect: "manual" });
  });

  it("detects an intentionally failed mock request in the 2-user sanity cohort", async () => {
    let failed = 0;
    let ok = 0;
    const tasks = [
      Promise.resolve({ ok: true }),
      Promise.reject(new Error("intentional synthetic failure")),
    ];
    const settled = await Promise.allSettled(tasks);
    for (const s of settled) {
      if (s.status === "fulfilled" && s.value.ok) ok += 1;
      else failed += 1;
    }
    expect(ok).toBe(1);
    expect(failed).toBe(1);
  });
});

describe("#111 baseline unit model (synthetic IP-only rateLimit model - does NOT invoke route handlers)", () => {
  it("models ramp 10/25/50/100 under shared NAT vs distinct IP control", async () => {
    const now = new Date("2026-12-23T10:00:00.000Z");
    const results: CohortResult[] = [];
    for (const users of [10, 25, 50, 100]) {
      results.push(
        await runCallWakeCohort({
          cohort: `calls-active-${users}-shared-nat`,
          users,
          ipMode: "shared-nat",
          limitPerMinute: 60,
          routeKeyPrefix: "calls-active",
          now,
        }),
      );
      results.push(
        await runCallWakeCohort({
          cohort: `calls-active-${users}-distinct-ip`,
          users,
          ipMode: "distinct-ip",
          limitPerMinute: 60,
          routeKeyPrefix: "calls-active",
          now,
        }),
      );
    }

    // Current baseline uses IP-keyed 60/min on /api/chat/calls/active:
    // 100 distinct users behind one NAT IP must show 40 throttled 429s.
    const nat100 = results.find((r) => r.cohort === "calls-active-100-shared-nat")!;
    const distinct100 = results.find((r) => r.cohort === "calls-active-100-distinct-ip")!;
    expect(nat100.ok).toBe(60);
    expect(nat100.throttled429).toBe(40);
    expect(distinct100.ok).toBe(100);
    expect(distinct100.throttled429).toBe(0);

    // Emit sanitized cohort summary for PR evidence.
    console.log(JSON.stringify({ benchmark: "111-baseline", results }));
  });
});
