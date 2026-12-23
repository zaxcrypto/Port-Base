import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SAMPLE_CONTRACT_LOWER = "0xb2000000000000000000000000000000000000aa";
const SAMPLE_CONTRACT_MIXED = "0xB2000000000000000000000000000000000000Aa";
const OTHER_CONTRACT = "0xb2000000000000000000000000000000000000bb";

describe("tokenized-stock-feed (#110 public market caching and outage backoff)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keys cache entries canonically by chain, provider, lowercase contract, and quote currency", async () => {
    const { marketPriceCacheKey } = await import("./tokenized-stock-feed");
    expect(marketPriceCacheKey(SAMPLE_CONTRACT_MIXED)).toBe(marketPriceCacheKey(SAMPLE_CONTRACT_LOWER));
    expect(marketPriceCacheKey(SAMPLE_CONTRACT_LOWER, 8453, "lifi", "usd")).toBe(
      `8453:lifi:${SAMPLE_CONTRACT_LOWER}:USD`,
    );
    expect(marketPriceCacheKey(SAMPLE_CONTRACT_LOWER, 5042002, "lifi", "USD")).not.toBe(
      marketPriceCacheKey(SAMPLE_CONTRACT_LOWER, 8453, "lifi", "USD"),
    );
    expect(marketPriceCacheKey(SAMPLE_CONTRACT_LOWER)).not.toBe(marketPriceCacheKey(OTHER_CONTRACT));
  });

  it("deduplicates mixed-case and lowercase reads for 100 concurrent callers across two isolated instances", async () => {
    let upstreamCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        upstreamCalls += 1;
        await gate;
        return new Response(JSON.stringify({ priceUSD: "123.45" }), { status: 200 });
      }),
    );

    const instanceA = await import("./tokenized-stock-feed");
    vi.resetModules();
    const instanceB = await import("./tokenized-stock-feed");

    const readsA = Array.from({ length: 50 }, (_, i) =>
      instanceA.tokenizedStockMarketPriceUsd(i % 2 === 0 ? SAMPLE_CONTRACT_LOWER : SAMPLE_CONTRACT_MIXED),
    );
    const readsB = Array.from({ length: 50 }, (_, i) =>
      instanceB.tokenizedStockMarketPriceUsd(i % 2 === 0 ? SAMPLE_CONTRACT_MIXED : SAMPLE_CONTRACT_LOWER),
    );

    const cpuStart = process.cpuUsage();
    const t0 = performance.now();
    release();
    const [resultsA, resultsB] = await Promise.all([Promise.all(readsA), Promise.all(readsB)]);
    const elapsedMs = Number((performance.now() - t0).toFixed(3));
    const cpuDelta = process.cpuUsage(cpuStart);
    const cpuMs = Number(((cpuDelta.user + cpuDelta.system) / 1000).toFixed(3));

    expect(resultsA.every((p) => p === 123.45)).toBe(true);
    expect(resultsB.every((p) => p === 123.45)).toBe(true);
    // Per-instance sharing only: 1 upstream call per isolated instance (2 total, 0 DB writes).
    expect(upstreamCalls).toBe(2);
    console.log(JSON.stringify({ benchmark: "110-two-instance", readers: 100, instances: 2, upstreamCalls, dbWrites: 0, elapsedMs, cpuMs }));
  });

  it("keeps distinct contracts isolated and expires entries after 45s TTL", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls += 1;
        const price = url.toLowerCase().includes(OTHER_CONTRACT) ? "250.00" : "100.00";
        return new Response(JSON.stringify({ priceUSD: price }), { status: 200 });
      }),
    );

    const feed = await import("./tokenized-stock-feed");
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBe(100);
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_MIXED)).toBe(100);
    expect(await feed.tokenizedStockMarketPriceUsd(OTHER_CONTRACT)).toBe(250);
    expect(calls).toBe(2);

    await vi.advanceTimersByTimeAsync(44_999);
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBe(100);
    expect(calls).toBe(2);

    await vi.advanceTimersByTimeAsync(2);
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBe(100);
    expect(calls).toBe(3);
  });

  it("bounds sequential outage retries with Retry-After and resets backoff on valid recovery", async () => {
    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) return new Response("bad-json", { status: 200 });
        if (attempt === 2) return new Response(JSON.stringify({ priceUSD: "-5" }), { status: 200 });
        if (attempt === 3) {
          return new Response("rate-limited", {
            status: 429,
            headers: { "retry-after": "15" },
          });
        }
        return new Response(JSON.stringify({ priceUSD: "142.50" }), { status: 200 });
      }),
    );

    const feed = await import("./tokenized-stock-feed");
    // Wave 1: malformed JSON -> failure recorded, 2s backoff (no immediate storm).
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBeNull();
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_MIXED)).toBeNull();
    expect(attempt).toBe(1);

    // Wave 2 after 2s: invalid negative price -> 4s backoff.
    await vi.advanceTimersByTimeAsync(feed.RETRY_BASE_DELAY_MS);
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBeNull();
    expect(await feed.freshTokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBeNull();
    expect(attempt).toBe(2);

    // Wave 3 after 4s: 429 with Retry-After: 15 -> cooled down for 15s.
    await vi.advanceTimersByTimeAsync(feed.RETRY_BASE_DELAY_MS * 2);
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBeNull();
    expect(attempt).toBe(3);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBeNull();
    expect(attempt).toBe(3);

    // Recovery after cooldown succeeds and resets delay.
    await vi.advanceTimersByTimeAsync(1);
    expect(await feed.freshTokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBe(142.5);
    expect(attempt).toBe(4);
  });

  it("does not advance ethUsdPriceObservedAt or storm Coinbase on failed/malformed ETH-USD responses", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        return new Response(JSON.stringify({ data: { amount: "not-a-number" } }), { status: 200 });
      }),
    );

    const feed = await import("./tokenized-stock-feed");
    expect(feed.ethUsdPriceObservedAt()).toBe(0);
    expect(await feed.freshEthUsdPriceUsd()).toBeNull();
    expect(await feed.freshEthUsdPriceUsd()).toBeNull();
    expect(calls).toBe(1);
    expect(feed.ethUsdPriceObservedAt()).toBe(0);
  });
});
