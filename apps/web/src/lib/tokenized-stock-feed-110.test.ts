import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SAMPLE_CONTRACT_LOWER = "0xb2000000000000000000000000000000000000aa";
const SAMPLE_CONTRACT_MIXED = "0xB2000000000000000000000000000000000000Aa";
const OTHER_CONTRACT = "0xb2000000000000000000000000000000000000bb";

describe("tokenized-stock-feed (#110 public market caching)", () => {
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
    expect(marketPriceCacheKey(SAMPLE_CONTRACT_MIXED)).toBe(
      marketPriceCacheKey(SAMPLE_CONTRACT_LOWER),
    );
    expect(marketPriceCacheKey(SAMPLE_CONTRACT_LOWER, 8453, "lifi", "usd")).toBe(
      `8453:lifi:${SAMPLE_CONTRACT_LOWER}:USD`,
    );
    expect(marketPriceCacheKey(SAMPLE_CONTRACT_LOWER, 5042002, "lifi", "USD")).not.toBe(
      marketPriceCacheKey(SAMPLE_CONTRACT_LOWER, 8453, "lifi", "USD"),
    );
    expect(marketPriceCacheKey(SAMPLE_CONTRACT_LOWER)).not.toBe(
      marketPriceCacheKey(OTHER_CONTRACT),
    );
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

    // 50 readers on instance A (mix of checksum/lowercase) + 50 readers on instance B.
    const readsA = Array.from({ length: 50 }, (_, i) =>
      instanceA.tokenizedStockMarketPriceUsd(i % 2 === 0 ? SAMPLE_CONTRACT_LOWER : SAMPLE_CONTRACT_MIXED),
    );
    const readsB = Array.from({ length: 50 }, (_, i) =>
      instanceB.tokenizedStockMarketPriceUsd(i % 2 === 0 ? SAMPLE_CONTRACT_MIXED : SAMPLE_CONTRACT_LOWER),
    );

    release();
    const [resultsA, resultsB] = await Promise.all([Promise.all(readsA), Promise.all(readsB)]);

    expect(resultsA.every((p) => p === 123.45)).toBe(true);
    expect(resultsB.every((p) => p === 123.45)).toBe(true);
    // In-process single-flight collapses 50->1 per isolated instance (2 total, 0 DB writes).
    expect(upstreamCalls).toBe(2);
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

    // Still inside 45s TTL.
    await vi.advanceTimersByTimeAsync(44_999);
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBe(100);
    expect(calls).toBe(2);

    // Past 45s TTL -> refreshes.
    await vi.advanceTimersByTimeAsync(2);
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBe(100);
    expect(calls).toBe(3);
  });

  it("never caches malformed/failed responses as fresh and releases in-flight for retry", async () => {
    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) return new Response("bad-json", { status: 200 });
        if (attempt === 2) return new Response(JSON.stringify({ priceUSD: "-5" }), { status: 200 });
        if (attempt === 3) return new Response("down", { status: 503 });
        return new Response(JSON.stringify({ priceUSD: "142.50" }), { status: 200 });
      }),
    );

    const feed = await import("./tokenized-stock-feed");
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBeNull();
    expect(await feed.tokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBeNull();
    expect(await feed.freshTokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBeNull();
    // Retry immediately succeeds once upstream recovers.
    expect(await feed.freshTokenizedStockMarketPriceUsd(SAMPLE_CONTRACT_LOWER)).toBe(142.5);
    expect(attempt).toBe(4);
  });

  it("does not advance ethUsdPriceObservedAt on malformed or failed ETH-USD responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ data: { amount: "not-a-number" } }), { status: 200 })),
    );

    const feed = await import("./tokenized-stock-feed");
    expect(feed.ethUsdPriceObservedAt()).toBe(0);
    expect(await feed.freshEthUsdPriceUsd()).toBeNull();
    expect(feed.ethUsdPriceObservedAt()).toBe(0);
  });
});
