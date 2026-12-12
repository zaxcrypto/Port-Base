import { zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import {
  assetBalanceUnits,
  ETH_SEND_GAS_BUFFER,
  heldAssetOptions,
  isSendableSymbol,
  overlayBalanceSlotState,
  presetAmountForDecimals,
  sendAssetDecimals,
  sendAssetForSymbol,
} from "./send-asset-options";
import { tokenizedStockSeed } from "./tokenized-stocks";

describe("sendAssetForSymbol", () => {
  it("resolves ETH to the zero address with 18 decimals", () => {
    expect(sendAssetForSymbol("ETH")).toEqual({ symbol: "ETH", tokenAddress: zeroAddress, decimals: 18 });
    expect(sendAssetForSymbol("eth")).toEqual({ symbol: "ETH", tokenAddress: zeroAddress, decimals: 18 });
  });

  it("resolves live B20 stocks to their contract and decimals", () => {
    const seed = tokenizedStockSeed("MCD")!;
    expect(sendAssetForSymbol("mcd")).toEqual({
      symbol: "MCD",
      tokenAddress: seed.contractAddress,
      decimals: seed.decimals,
    });
  });

  it("returns null for USDC, COIN (no live contract), and unknown symbols", () => {
    expect(sendAssetForSymbol("USDC")).toBeNull();
    expect(sendAssetForSymbol(null)).toBeNull();
    expect(sendAssetForSymbol(undefined)).toBeNull();
    expect(sendAssetForSymbol("COIN")).toBeNull();
    expect(sendAssetForSymbol("DOGE")).toBeNull();
    expect(sendAssetForSymbol("")).toBeNull();
  });

  it("flags only USDC/ETH/live stocks as sendable", () => {
    expect(isSendableSymbol("USDC")).toBe(true);
    expect(isSendableSymbol("ETH")).toBe(true);
    expect(isSendableSymbol("NVDA")).toBe(true);
    expect(isSendableSymbol("COIN")).toBe(false);
    expect(isSendableSymbol("EURC")).toBe(false);
  });

  it("reports per-asset decimals", () => {
    expect(sendAssetDecimals("USDC")).toBe(6);
    expect(sendAssetDecimals("ETH")).toBe(18);
    expect(sendAssetDecimals("MCD")).toBe(8);
    expect(sendAssetDecimals("UNKNOWN")).toBe(6);
  });
});

describe("assetBalanceUnits", () => {
  it("floors to the asset's own base units", () => {
    expect(assetBalanceUnits(1.5, 6)).toBe(1_500_000n);
    // Float inputs floor conservatively: at most one dust unit below the true value,
    // never one above it.
    expect(assetBalanceUnits(1.23456789, 8)).toBe(123_456_788n);
    expect(assetBalanceUnits(0.00000001, 8)).toBe(1n);
    expect(assetBalanceUnits(0.012345, 18)).toBe(12_345_000_000_000_000n);
  });

  it("returns 0 for zero, negative, or non-finite balances", () => {
    expect(assetBalanceUnits(0, 6)).toBe(0n);
    expect(assetBalanceUnits(-1, 6)).toBe(0n);
    expect(assetBalanceUnits(Number.NaN, 18)).toBe(0n);
    expect(assetBalanceUnits(Number.POSITIVE_INFINITY, 18)).toBe(0n);
  });
});

describe("heldAssetOptions", () => {
  const opts = [
    { symbol: "USDC", balance: 0 },
    { symbol: "ETH", balance: 0 },
    { symbol: "MCD", balance: 0 },
    { symbol: "META", balance: 0 },
  ];

  it("keeps only positive-balance assets", () => {
    const list = heldAssetOptions([{ ...opts[0], balance: 10 }, { ...opts[1], balance: 0.5 }, opts[2], opts[3]]);
    expect(list.map((o) => o.symbol)).toEqual(["USDC", "ETH"]);
  });

  it("counts dust as held (any positive balance stays selectable)", () => {
    const list = heldAssetOptions([opts[0], { ...opts[2], balance: 0.00000001 }]);
    expect(list.map((o) => o.symbol)).toEqual(["MCD"]);
  });

  it("falls back to USDC alone when every balance is zero", () => {
    const list = heldAssetOptions(opts);
    expect(list.map((o) => o.symbol)).toEqual(["USDC"]);
  });
});

describe("presetAmountForDecimals", () => {
  it("100% returns the exact base units, never rounded up", () => {
    expect(presetAmountForDecimals(1_500_000n, 1, 6)).toBe("1.5");
    expect(presetAmountForDecimals(229_539_629n, 1, 6)).toBe("229.539629");
    expect(presetAmountForDecimals(12_345_678_901_234_567n, 1, 18)).toBe("0.012345678901234567");
    expect(presetAmountForDecimals(123_456_789n, 1, 8)).toBe("1.23456789");
  });

  it("USDC fractional presets floor to cents (legacy behaviour)", () => {
    expect(presetAmountForDecimals(1_000_000n, 0.25, 6)).toBe("0.25");
    expect(presetAmountForDecimals(1_000_001n, 0.5, 6)).toBe("0.50");
    expect(presetAmountForDecimals(999_999n, 0.75, 6)).toBe("0.74");
  });

  it("stock presets floor inside 8 decimals", () => {
    // 50% of 1.23456789 -> 61728394.5 floored to 61728394 units = 0.61728394.
    expect(presetAmountForDecimals(123_456_789n, 0.5, 8)).toBe("0.61728394");
    expect(presetAmountForDecimals(123_456_789n, 0.25, 8)).toBe("0.30864197");
  });

  it("ETH presets floor display at 8 decimals and fall back to exact for dust", () => {
    // 25% of 0.001 ETH -> 250000000000000 wei -> exactly 0.00025.
    expect(presetAmountForDecimals(1_000_000_000_000_000n, 0.25, 18)).toBe("0.00025");
    // 25% of 0.0015 ETH -> 375000000000000 -> 8dp floor keeps 0.000375.
    expect(presetAmountForDecimals(1_500_000_000_000_000n, 0.25, 18)).toBe("0.000375");
    // Dust: 25% of 40 wei -> 10 wei, exact fallback rather than "0".
    expect(presetAmountForDecimals(40n, 0.25, 18)).toBe("0.00000000000000001");
  });

  it("returns 0 for empty or zero balances", () => {
    expect(presetAmountForDecimals(0n, 1, 6)).toBe("0");
    expect(presetAmountForDecimals(0n, 0.5, 18)).toBe("0");
  });

  it("keeps the ETH gas buffer constant outside the helper", () => {
    expect(ETH_SEND_GAS_BUFFER).toBe(0.00005);
  });
});

describe("overlayBalanceSlotState", () => {
  it("reports locked while the App Lock engages, even with a cached balance or a mid-flight read", () => {
    expect(overlayBalanceSlotState({ locked: true, signedOut: false, remoteStatus: "loading", hasCache: false })).toBe("locked");
    expect(overlayBalanceSlotState({ locked: true, signedOut: false, remoteStatus: "loading", hasCache: true })).toBe("locked");
    // A server 423 arrives as remote "failed"; the caller folds it into `locked`.
    expect(overlayBalanceSlotState({ locked: true, signedOut: false, remoteStatus: "failed", hasCache: false })).toBe("locked");
  });

  it("reports empty for a signed-out frame so the overlay never spins a skeleton", () => {
    expect(overlayBalanceSlotState({ locked: false, signedOut: true, remoteStatus: "loading", hasCache: false })).toBe("empty");
    // A lock + no session both end at the sign-in path, not the locked pill.
    expect(overlayBalanceSlotState({ locked: true, signedOut: true, remoteStatus: "loading", hasCache: true })).toBe("empty");
  });

  it("reports ready from the cache or a completed read", () => {
    expect(overlayBalanceSlotState({ locked: false, signedOut: false, remoteStatus: "loading", hasCache: true })).toBe("ready");
    expect(overlayBalanceSlotState({ locked: false, signedOut: false, remoteStatus: "ready", hasCache: false })).toBe("ready");
  });

  it("reports loading only while unlocked, signed-in and without cache", () => {
    expect(overlayBalanceSlotState({ locked: false, signedOut: false, remoteStatus: "loading", hasCache: false })).toBe("loading");
  });

  it("reports failed for a real read failure so the retry affordance shows", () => {
    expect(overlayBalanceSlotState({ locked: false, signedOut: false, remoteStatus: "failed", hasCache: false })).toBe("failed");
  });
});
