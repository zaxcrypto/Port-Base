import { describe, expect, it, vi } from "vitest";
import { hydrateTokenizedStock } from "./tokenized-stock-feed";
import { formatStockAmount, TOKENIZED_STOCK_SEEDS, tokenizedStockSeed } from "./tokenized-stocks";

describe("TOKENIZED_STOCK_SEEDS", () => {
  it("keeps COIN unlisted until its contract is published while live B20 seeds carry 0x addresses", () => {
    const coin = TOKENIZED_STOCK_SEEDS.find((seed) => seed.symbol === "COIN");
    expect(coin).toBeDefined();
    expect(coin?.contractAddress).toBeNull();
    const live = TOKENIZED_STOCK_SEEDS.filter((seed) => seed.symbol !== "COIN");
    expect(live.length).toBe(12);
    for (const seed of live) {
      expect(seed.contractAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
    }
  });

  it("resolves seeds by display symbol or api symbol", () => {
    expect(tokenizedStockSeed("nvda")?.symbol).toBe("NVDA");
    expect(tokenizedStockSeed("AAPLc")?.symbol).toBe("AAPL");
    expect(tokenizedStockSeed("MSFTc")?.symbol).toBe("MSFT");
    expect(tokenizedStockSeed("SNDKc")?.symbol).toBe("SNDK");
    expect(tokenizedStockSeed("nope")).toBeNull();
  });
});

describe("hydrateTokenizedStock", () => {
  const seed = tokenizedStockSeed("NVDA")!;

  it("falls back to seed pricing when the feed has no token", () => {
    const asset = hydrateTokenizedStock(seed, undefined, 2);
    // The seed fallback prices one token unit directly - the multiplier never scales pricing,
    // it only ever converts between token units and share-equivalent display.
    expect(asset.price).toBeCloseTo(seed.fallbackPrice);
    expect(asset.usdValue).toBeCloseTo(2 * asset.price);
    expect(asset.live).toBe(false);
    expect(asset.contractAddress).toBe(seed.contractAddress);
  });

  it("prefers live feed price, name and contract", () => {
    const asset = hydrateTokenizedStock(
      seed,
      { symbol: "NVDAc", nav_price: 200, multiplier: 1.001, name: "NVIDIA Corp", decimals: 8 },
      1.5,
    );
    // B20 pricing rule: the API nav_price already includes the multiplier, so 200 is the exact
    // per-token price - multiplying again would double-count it (the SNDKc multiplier-8 bug).
    expect(asset.price).toBeCloseTo(200);
    expect(asset.name).toBe("NVIDIA Corp");
    expect(asset.usdValue).toBeCloseTo(1.5 * asset.price);
    expect(asset.live).toBe(true);
  });

  it("uses the live market price when the feed row carries no nav price", () => {
    // Regression, December 2026: Coinbase's feed stopped carrying nav_price for NFLXc while the
    // stock traded near $62. Valuations silently used the months-old $108.42 seed fallback, so a
    // holder of 0.016 NFLX saw $1.74 instead of ~$1.00 - money that was never there.
    const nflx = tokenizedStockSeed("NFLX")!;
    const asset = hydrateTokenizedStock(nflx, { symbol: "NFLXc", decimals: 8 }, 0.01602558, 62.33);
    expect(asset.price).toBeCloseTo(62.33);
    expect(asset.usdValue).toBeCloseTo(0.01602558 * 62.33);
  });

  it("never multiplies a live market price by the nav multiplier", () => {
    const asset = hydrateTokenizedStock(seed, { symbol: "NVDAc", multiplier: 1.001, decimals: 8 }, 1, 150);
    expect(asset.price).toBeCloseTo(150);
  });

  it("prefers nav price over market price when both exist", () => {
    const asset = hydrateTokenizedStock(seed, { symbol: "NVDAc", nav_price: 200, multiplier: 1.001, decimals: 8 }, 1, 150);
    expect(asset.price).toBeCloseTo(200);
  });

  it("keeps the seed fallback only when no live price exists at all", () => {
    const asset = hydrateTokenizedStock(seed, { symbol: "NVDAc", decimals: 8 }, 1, null);
    expect(asset.price).toBeCloseTo(seed.fallbackPrice);
  });
});

describe("formatStockAmount", () => {
  it("never renders scientific notation for sub-1e-6 fractional balances", () => {
    expect(formatStockAmount(6.3e-7)).toBe("0.00000063");
    expect(formatStockAmount(0.00000063)).toBe("0.00000063");
    expect(formatStockAmount(1e-8)).toBe("0.00000001");
    expect(formatStockAmount(0.000001)).toBe("0.000001");
    for (const value of [6.3e-7, 1e-8, 0.00000064, 0.00023863]) {
      expect(formatStockAmount(value)).not.toMatch(/e[+-]?\d/i);
    }
  });

  it("renders exact integer base-unit quantities digit-perfectly", () => {
    expect(formatStockAmount(64 / 1e8)).toBe("0.00000064");
    expect(formatStockAmount(246985 / 1e8)).toBe("0.00246985");
    expect(formatStockAmount(23863 / 1e8)).toBe("0.00023863");
    expect(formatStockAmount(1 / 1e8)).toBe("0.00000001");
  });

  it("floors instead of rounding, so the display never exceeds the true balance", () => {
    expect(formatStockAmount(1 / 3)).toBe("0.33333333");
    expect(formatStockAmount(0.00246985999)).toBe("0.00246985");
    expect(formatStockAmount(0.999999999)).toBe("0.99999999");
  });

  it("renders dust below one base unit as 0", () => {
    expect(formatStockAmount(5e-9)).toBe("0");
    expect(formatStockAmount(0.000000009)).toBe("0");
    expect(formatStockAmount(0)).toBe("0");
    expect(formatStockAmount(Number.NaN)).toBe("0");
    expect(formatStockAmount(Number.POSITIVE_INFINITY)).toBe("0");
    expect(formatStockAmount(-1)).toBe("0");
  });

  it("keeps grouping and trims trailing zeros for ordinary balances", () => {
    expect(formatStockAmount(1234.567891)).toBe("1,234.567891");
    expect(formatStockAmount(0.1)).toBe("0.1");
    expect(formatStockAmount(2.5)).toBe("2.5");
    expect(formatStockAmount(1000000)).toBe("1,000,000");
    expect(formatStockAmount(0.00246985)).toBe("0.00246985");
  });
});

describe("tokenizedStockMarketPrices", () => {
  it("queries LI.FI only for seeds whose feed row lacks a nav price", async () => {
    const { tokenizedStockMarketPrices } = await import("./tokenized-stock-feed");
    const { TOKENIZED_STOCK_SEEDS: seeds } = await import("./tokenized-stocks");
    const called: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      called.push(url);
      return new Response(JSON.stringify({ priceUSD: "62.33" }), { status: 200 });
    }));
    try {
      const feed = [
        { symbol: "NVDAc", nav_price: 200, decimals: 8 },
        { symbol: "NFLXc", decimals: 8 },
      ];
      const prices = await tokenizedStockMarketPrices(seeds, feed);
      const nflx = seeds.find((s) => s.symbol === "NFLX")!;
      const nvda = seeds.find((s) => s.symbol === "NVDA")!;
      expect(called.some((u) => u.includes(nvda.contractAddress!))).toBe(false);
      expect(called.some((u) => u.includes(nflx.contractAddress!))).toBe(true);
      expect(prices.get("NFLX")).toBeCloseTo(62.33);
      expect(prices.has("NVDA")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
