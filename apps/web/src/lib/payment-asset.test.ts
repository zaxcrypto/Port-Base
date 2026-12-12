import { describe, expect, it } from "vitest";
import { assetCommas, paymentAsset, rowSymbol } from "./payment-asset";

describe("paymentAsset / rowSymbol", () => {
  it("a NULL token means USDC, a real symbol is never overwritten", () => {
    expect(paymentAsset({})).toEqual({ symbol: "USDC", decimals: 6 });
    expect(paymentAsset({ tokenSymbol: null, tokenDecimals: null })).toEqual({ symbol: "USDC", decimals: 6 });
    expect(paymentAsset({ tokenSymbol: "spacex", tokenDecimals: 8 })).toEqual({ symbol: "SPACEX", decimals: 8 });
    expect(rowSymbol({ tokenSymbol: "meta" })).toBe("META");
    expect(rowSymbol({})).toBe("USDC");
  });
});

describe("assetCommas", () => {
  it("USDC stays byte-identical to formatUsdcCommas", () => {
    expect(assetCommas(20_000_000n, 6)).toBe("20");
    expect(assetCommas(1_009_500_000n, 6)).toBe("1,009.5");
    expect(assetCommas(1_009_500_000n, null)).toBe("1,009.5");
  });
  it("8-decimal B20 stocks keep their real precision", () => {
    expect(assetCommas(101_156n, 8)).toBe("0.00101156");
    expect(assetCommas(1_234_500_000n, 8)).toBe("12.345");
  });
  it("18-decimal ETH keeps its real precision", () => {
    expect(assetCommas(500_000_000_000_000_000n, 18)).toBe("0.5");
    expect(assetCommas(1_000_000_000_000_000_123n, 18)).toBe("1.000000000000000123");
  });
});
