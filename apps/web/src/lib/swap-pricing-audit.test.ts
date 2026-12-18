import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { computePercentageAmount } from "@/components/numeric-keypad";
import {
  buildReferenceSwapQuote,
  computeNavDeviationPct,
  NAV_DEVIATION_HIGH_PCT,
  NAV_DEVIATION_WARN_PCT,
  type SwapQuoteTokenPayloadInput,
} from "@/lib/swap";
import {
  hydrateCatalogStock,
  hydrateTokenizedStock,
  navPriceIsStale,
  type CoinbaseTokenizedStock,
} from "@/lib/tokenized-stock-feed";
import type { TokenizedStockCatalogEntry } from "@/lib/tokenized-stock-catalog";
import { TOKENIZED_STOCK_SEEDS } from "@/lib/tokenized-stocks";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const META_NAV = 684.94440433;
const SPCX_NAV = 147.84;
const sign = (payload: SwapQuoteTokenPayloadInput) => JSON.stringify(payload);

describe("swap pricing audit", () => {
  it("round-trip $10 METAc -> SPCXc -> MAX -> USDC returns strictly less than $10 with zero drift", () => {
    const sellAmount = (10 / META_NAV).toFixed(8);
    const leg1 = buildReferenceSwapQuote(
      { sellToken: "METAc", buyToken: "SPCXc", sellAmount, sellPrice: META_NAV, buyPrice: SPCX_NAV, userId: "user-1", jti: "jti-1" },
      sign,
    );
    expect(leg1).not.toBeNull();
    const leg1Buy = Number(leg1!.buyAmount);
    expect(leg1Buy).toBeGreaterThan(0);
    // NAV-implied expectation: (10 - 0.05% fee) * 0.9985 / 147.84
    const expectedLeg1 = ((10 - 10 * 0.0005) * 0.9985) / SPCX_NAV;
    expect(leg1Buy).toBeCloseTo(expectedLeg1, 6);

    // MAX at 8 decimals preserves the full fractional balance: no 6-decimal truncation, no
    // rounding above balance.
    const maxAmount = computePercentageAmount(leg1Buy, 1, undefined, 8);
    expect(Number(maxAmount)).toBeLessThanOrEqual(leg1Buy);
    expect(maxAmount).toBe(Number(maxAmount).toFixed(8).replace(/\.?0+$/, ""));

    const leg2 = buildReferenceSwapQuote(
      { sellToken: "SPCXc", buyToken: "USDC", sellAmount: maxAmount, sellPrice: SPCX_NAV, buyPrice: 1, userId: "user-1", jti: "jti-2" },
      sign,
    );
    expect(leg2).not.toBeNull();
    const leg2Buy = Number(leg2!.buyAmount);
    expect(leg2Buy).toBeGreaterThan(0);
    expect(leg2Buy).toBeLessThan(10);
    // Two legs at 0.05% + 0.15% spread each: total drag stays bounded and deterministic.
    expect(leg2Buy).toBeCloseTo(10 * 0.9985 * 0.9985 * (1 - 0.0005) * (1 - 0.0005), 1);
  });

  it("computePercentageAmount keeps full 8-decimal precision at 100%", () => {
    expect(computePercentageAmount(0.06713189, 1, undefined, 8)).toBe("0.06713189");
    expect(computePercentageAmount(0.06713189, 1, 6713189n, 8)).toBe("0.06713189");
    // Never rounds above balance and never truncates to 6 decimals.
    expect(computePercentageAmount(0.06713189, 1, undefined, 8)).not.toBe("0.067131");
    // Legacy 6-decimal USDC behaviour is unchanged.
    expect(computePercentageAmount(12.3456789, 1, undefined, 6)).toBe("12.345678");
    // Out-of-range decimals fall back to the 6-decimal scale safely.
    expect(computePercentageAmount(1.5, 1, undefined, 18)).toBe("1.5");
  });

  it("never multiplies nav_price by multiplier a second time in either hydrator", () => {
    const seed = TOKENIZED_STOCK_SEEDS.find((s) => s.symbol === "META")!;
    const feedToken: CoinbaseTokenizedStock = {
      contract_address: seed.contractAddress ?? undefined,
      symbol: "METAc",
      multiplier: 1.0003137922895982,
      nav_price: META_NAV,
      decimals: 8,
      total_supply: 1000,
    };
    const seeded = hydrateTokenizedStock(seed, feedToken, 0.01459967);
    expect(seeded.price).toBe(META_NAV);
    expect(seeded.usdValue).toBeCloseTo(0.01459967 * META_NAV, 8);

    const entry = {
      symbol: "METAc",
      bareSymbol: "META",
      name: seed.name,
      contractAddress: seed.contractAddress!,
      decimals: 8,
      iconUrl: null,
      localIcon: null,
      multiplier: 1.0003137922895982,
      totalSupply: 1000,
      navPrice: META_NAV,
      navPriceUpdatedAt: new Date().toISOString(),
      pausedFeatures: [],
      tier: 1,
      defaultEnabled: true,
      zeroSupply: false,
      transferPaused: false,
      aliases: [],
    } as unknown as TokenizedStockCatalogEntry;
    const cataloged = hydrateCatalogStock(entry, feedToken, 0.01459967);
    expect(cataloged.price).toBe(META_NAV);
    expect(cataloged.usdValue).toBeCloseTo(0.01459967 * META_NAV, 8);
  });

  it("staleness and null-NAV fallbacks never fabricate values", () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    expect(navPriceIsStale(eightDaysAgo)).toBe(true);
    expect(navPriceIsStale(new Date().toISOString())).toBe(false);
    expect(computeNavDeviationPct({ sellAmount: 1, buyAmount: 1, sellNavPrice: null, buyNavPrice: 100 })).toBeNull();
    expect(computeNavDeviationPct({ sellAmount: 1, buyAmount: 1, sellNavPrice: 100, buyNavPrice: null })).toBeNull();
    expect(computeNavDeviationPct({ sellAmount: 0, buyAmount: 1, sellNavPrice: 100, buyNavPrice: 100 })).toBeNull();
    // The review screen shows "Estimated" when no USD figure exists - never "$0.00".
    const view = src("src/components/swap-view.tsx");
    expect(view).toContain('"Estimated"');
    expect(view).not.toContain("$0.00");
  });

  it("computeNavDeviationPct flags warn and high thresholds, and the banner is wired", () => {
    expect(NAV_DEVIATION_WARN_PCT).toBe(3);
    expect(NAV_DEVIATION_HIGH_PCT).toBe(5);
    // sell $100 NAV -> expected 1 buy unit at NAV 100; quoted 1.03 units = +3%.
    expect(computeNavDeviationPct({ sellAmount: 1, buyAmount: 1.03, sellNavPrice: 100, buyNavPrice: 100 })).toBe(3);
    expect(computeNavDeviationPct({ sellAmount: 1, buyAmount: 0.95, sellNavPrice: 100, buyNavPrice: 100 })).toBe(-5);
    const view = src("src/components/swap-view.tsx");
    expect(view).toContain("NAV_DEVIATION_WARN_PCT");
    expect(view).toContain("NAV_DEVIATION_HIGH_PCT");
    expect(view).toContain("navDeviationPct");
    expect(view).toContain("reference NAV");
    expect(view).toContain("verify the output amount before confirming");
    // Live USD plumbing: the quote route attaches sellUsd/buyUsd and the deviation number.
    const route = src("src/app/api/swap/quote/route.ts");
    expect(route).toContain("computeNavDeviationPct");
    expect(route).toContain("sellUsd");
    expect(route).toContain("buyUsd");
    const lifi = src("src/lib/lifi.ts");
    expect(lifi).toContain("fromAmountUsd");
    expect(lifi).toContain("toAmountUsd");
  });

  it("invalidateBaseBalanceCache is exported and called after swap settlement", () => {
    const balances = src("src/lib/base-balances.ts");
    expect(balances).toContain("export function invalidateBaseBalanceCache");
    expect(balances).toContain("portfolioCache.delete");
    expect(balances).toContain("catalogBalanceCache.delete");
    const execute = src("src/app/api/swap/execute/route.ts");
    expect(execute).toContain("invalidateBaseBalanceCache(smartAccountAddress)");
  });
});
