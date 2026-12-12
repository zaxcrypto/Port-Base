import { describe, expect, it } from "vitest";
import { hydrateTokenizedStock } from "./tokenized-stock-feed";
import { formatStockAmount, TOKENIZED_STOCK_SEEDS, tokenizedStockSeed } from "./tokenized-stocks";

describe("TOKENIZED_STOCK_SEEDS", () => {
  it("keeps COIN unlisted until its contract is published while live B20 seeds carry 0x addresses", () => {
    const coin = TOKENIZED_STOCK_SEEDS.find((seed) => seed.symbol === "COIN");
    expect(coin).toBeDefined();
    expect(coin?.contractAddress).toBeNull();
    const live = TOKENIZED_STOCK_SEEDS.filter((seed) => seed.symbol !== "COIN");
    expect(live.length).toBe(11);
    for (const seed of live) {
      expect(seed.contractAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
    }
  });

  it("resolves seeds by display symbol or api symbol", () => {
    expect(tokenizedStockSeed("nvda")?.symbol).toBe("NVDA");
    expect(tokenizedStockSeed("AAPLc")?.symbol).toBe("AAPL");
    expect(tokenizedStockSeed("nope")).toBeNull();
  });
});

describe("hydrateTokenizedStock", () => {
  const seed = tokenizedStockSeed("NVDA")!;

  it("falls back to seed pricing when the feed has no token", () => {
    const asset = hydrateTokenizedStock(seed, undefined, 2);
    expect(asset.price).toBeCloseTo(seed.fallbackPrice * seed.multiplier);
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
    expect(asset.price).toBeCloseTo(200 * 1.001);
    expect(asset.name).toBe("NVIDIA Corp");
    expect(asset.usdValue).toBeCloseTo(1.5 * asset.price);
    expect(asset.live).toBe(true);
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
