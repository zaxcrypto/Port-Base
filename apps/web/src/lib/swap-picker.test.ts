import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SwapAsset } from "@/lib/swap";
import { filterAndSortSwapAssets } from "./swap-picker";

const swapViewSrc = readFileSync(join(__dirname, "..", "components", "swap-view.tsx"), "utf8");

function asset(symbol: string, opts: { balance?: number; price?: number; name?: string } = {}): SwapAsset {
  return {
    symbol,
    name: opts.name ?? `${symbol} Inc`,
    icon: "",
    decimals: 18,
    price: opts.price ?? 1,
    balance: opts.balance ?? 0,
  } as SwapAsset;
}

const visibleAll = () => true;
const defaultsOn = new Map<string, boolean>();

describe("filterAndSortSwapAssets", () => {
  it("excludes assets hidden in Manage Assets when they carry no balance", () => {
    const assets = [asset("USDC"), asset("AAPLx"), asset("TSLAx", { balance: 2, price: 10 })];
    const hidden = new Set(["aaplx"]);
    const result = filterAndSortSwapAssets(assets, {
      isVisible: (key) => !hidden.has(key.replace(/^asset:/, "").toLowerCase()),
      defaultEnabledBySymbol: defaultsOn,
    });
    expect(result.map((a) => a.symbol)).toEqual(["TSLAx", "USDC"]);
  });

  it("excludes catalog-default-disabled tokens not explicitly enabled", () => {
    const assets = [asset("USDC"), asset("NVDIAx"), asset("MSFTx")];
    const defaults = new Map([["NVDIAX", false], ["MSFTX", true]]);
    const result = filterAndSortSwapAssets(assets, {
      isVisible: (key, defaultEnabled = true) => defaultEnabled,
      defaultEnabledBySymbol: defaults,
    });
    expect(result.map((a) => a.symbol)).toEqual(["USDC", "MSFTx"]);
  });

  it("keeps USDC, ETH and held balances even when Manage Assets disables them", () => {
    const assets = [asset("USDC"), asset("ETH"), asset("AAPLx", { balance: 3, price: 20 })];
    const result = filterAndSortSwapAssets(assets, {
      isVisible: () => false,
      defaultEnabledBySymbol: new Map([["USDC", false], ["ETH", false], ["AAPLX", false]]),
    });
    expect(result.map((a) => a.symbol)).toEqual(["AAPLx", "USDC", "ETH"]);
  });

  it("sorts held assets above empty ones by USD value descending", () => {
    const assets = [
      asset("USDC", { balance: 10, price: 1 }),
      asset("ETH", { balance: 0.02, price: 3000 }),
      asset("BIGx", { balance: 5, price: 100 }),
      asset("SMx", { balance: 1, price: 10 }),
      asset("ZZZx"),
      asset("AAAx"),
    ];
    const result = filterAndSortSwapAssets(assets, { isVisible: visibleAll, defaultEnabledBySymbol: defaultsOn });
    expect(result.map((a) => a.symbol)).toEqual(["BIGx", "ETH", "USDC", "SMx", "AAAx", "ZZZx"]);
  });

  it("pins zero-balance USDC first and ETH second among empty assets", () => {
    const assets = [asset("ZZZx"), asset("ETH"), asset("USDC"), asset("AAAx")];
    const result = filterAndSortSwapAssets(assets, { isVisible: visibleAll, defaultEnabledBySymbol: defaultsOn });
    expect(result.map((a) => a.symbol)).toEqual(["USDC", "ETH", "AAAx", "ZZZx"]);
  });

  it("matches the query case-insensitively against ticker, symbol and name", () => {
    const assets = [
      asset("USDC", { name: "USD Coin" }),
      asset("ETH", { name: "Ethereum" }),
      asset("NVDAc", { name: "NVIDIA Corp" }),
      asset("AAPLx", { name: "Apple Inc" }),
    ];
    const q = (query: string) =>
      filterAndSortSwapAssets(assets, { isVisible: visibleAll, defaultEnabledBySymbol: defaultsOn, query }).map((a) => a.symbol);
    expect(q("apple")).toEqual(["AAPLx"]);
    expect(q("NVDA")).toEqual(["NVDAc"]);
    expect(q("usd")).toEqual(["USDC"]);
    expect(q("eth")).toEqual(["ETH"]);
    expect(q("ethereum")).toEqual(["ETH"]);
    expect(q("nope")).toEqual([]);
  });
});

describe("swap-view picker surface", () => {
  it("uses the canonical DrawerPortal wizard sheet and drops the inline dropdown", () => {
    expect(swapViewSrc).toContain("<DrawerPortal isOpen={selector !== null} onClose={closeSelector}>");
    expect(swapViewSrc).toContain('from "@/components/drawer-shell"');
    expect(swapViewSrc).not.toContain("swap-dropdown");
    expect(swapViewSrc).not.toContain("RouteLoadingSkeleton");
    // Sheet anatomy: rounded top sheet, grabber pill, search bar, empty state.
    expect(swapViewSrc).toContain("rounded-t-[36px]");
    expect(swapViewSrc).toContain('"Search assets"');
    expect(swapViewSrc).toContain("No matching assets");
    expect(swapViewSrc).toContain("filterAndSortSwapAssets(assets");
    expect(swapViewSrc).toContain("useAssetVisibility()");
    expect(swapViewSrc).toContain("useTokenizedStockCatalog(active)");
  });
});
