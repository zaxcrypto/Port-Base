import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ScopedActivityItem } from "@/lib/asset-activity";
import {
  shortContractAddress,
  TokenInfoDetailView,
  TokenInfoSummaryCard,
  TransactionHistoryDetailView,
  TransactionHistorySummaryCard,
  type AssetDetailPayload,
} from "./asset-detail-sheet";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");
const sheetSrc = src("src/components/asset-detail-sheet.tsx");

const USDC_CA = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const NVDA_CA = "0xb20000000000000000000078EE7ce2Fe4908108c";

function payload(over: { asset: Partial<AssetDetailPayload["asset"]> } & Partial<Omit<AssetDetailPayload, "asset">>): AssetDetailPayload {
  const { asset, ...rest } = over;
  return {
    primary: false,
    escrowAllowlisted: null,
    routing: "direct+escrow",
    morphoMarket: null,
    liveTransferPaused: false,
    activity: [],
    activityTotal: 0,
    ...rest,
    asset: {
      symbol: "X",
      bareTicker: "X",
      name: "X",
      description: "",
      assetType: "stock",
      contractAddress: null,
      decimals: 18,
      multiplier: 1,
      totalSupply: "0",
      navPrice: null,
      navPriceUpdatedAt: null,
      isin: null,
      adgmIsin: null,
      firstMintDate: null,
      prospectusUrl: null,
      iconPath: null,
      iconUrl: null,
      pausedFeatures: [],
      ...asset,
    },
  };
}

const usdc = payload({
  asset: { symbol: "USDC", bareTicker: "USDC", name: "USDC", assetType: "stablecoin", contractAddress: USDC_CA, decimals: 6 },
});
const eth = payload({
  asset: { symbol: "ETH", bareTicker: "ETH", name: "Ethereum", assetType: "native", contractAddress: null, decimals: 18 },
});
const nvda = payload({
  primary: true,
  escrowAllowlisted: true,
  morphoMarket: { id: "0xmarket", lltv: 0.86 },
  asset: {
    symbol: "NVDAc",
    bareTicker: "NVDA",
    name: "NVIDIA",
    assetType: "stock",
    contractAddress: NVDA_CA,
    description: "Tokenized NVIDIA shares backed one to one.",
    totalSupply: "1250000",
    multiplier: 1,
    isin: "US67066G1040",
    adgmIsin: "ADGM67066G1040",
    firstMintDate: "2026-01-15T00:00:00.000Z",
    prospectusUrl: "https://example.com/nvda.pdf",
  },
});
const rkt = payload({
  routing: "direct",
  asset: {
    symbol: "RKTc",
    bareTicker: "RKT",
    name: "Rocket",
    assetType: "stock",
    contractAddress: "0xabc0000000000000000000000000000000000001",
    description: "Tokenized Rocket shares.",
    totalSupply: "40000",
    isin: "US77311W1018",
    firstMintDate: "2026-03-01T00:00:00.000Z",
    prospectusUrl: "https://example.com/rkt.pdf",
  },
});

describe("shortContractAddress", () => {
  it("produces a single middle ellipsis and never a double", () => {
    expect(shortContractAddress(NVDA_CA)).toBe("0xb20000...08108c");
    expect(shortContractAddress(USDC_CA)).toBe("0x833589...A02913");
    expect(shortContractAddress("0x1234")).toBe("0x1234");
    expect(shortContractAddress(USDC_CA).split("...")).toHaveLength(2);
  });
});

describe("TokenInfoSummaryCard", () => {
  const markup = renderToStaticMarkup(
    createElement(TokenInfoSummaryCard, {
      contractAddress: USDC_CA,
      description: "A dollar stablecoin on Base.",
      loading: false,
      failed: false,
      onOpenInfo: () => {},
    }),
  );

  it("renders the header, contract row, single-ellipsis CA and clamped description only", () => {
    expect(markup).toContain("Token info");
    expect(markup).toContain("Contract address");
    expect(markup).toContain("0x833589...A02913");
    expect(markup).toContain('aria-label="Copy Contract address"');
    expect(markup).toContain("line-clamp-3");
    // No external redirect anywhere on the card.
    expect(markup).not.toContain("basescan.org");
    expect(markup).not.toContain("target=\"_blank\"");
    // No nested metadata dump on the compact card.
    for (const label of ["ISIN", "ADGM ISIN", "First mint", "Decimals", "Prospectus"]) {
      expect(markup).not.toContain(label);
    }
  });

  it("copy stops propagation so it never opens the nested view", () => {
    // No DOM in vitest - the contract is the source: stopPropagation inside the copy handler,
    // writeText bound to the full contractAddress, onClick={onOpenInfo} on the card div.
    expect(sheetSrc).toContain("e.stopPropagation();");
    expect(sheetSrc).toContain("navigator.clipboard.writeText(contractAddress)");
    expect(sheetSrc).toContain("onClick={onOpenInfo}");
    expect(sheetSrc).not.toContain("addressUrl(");
    expect(sheetSrc).not.toContain("basescan.org");
  });

  it("shows a native-asset row without a copy button", () => {
    const m = renderToStaticMarkup(
      createElement(TokenInfoSummaryCard, { contractAddress: null, description: "", loading: false, failed: false, onOpenInfo: () => {} }),
    );
    expect(m).toContain("Native asset");
    expect(m).not.toContain("Copy Contract address");
  });
});

describe("TokenInfoDetailView", () => {
  it("renders the full untruncated description and grouped metadata for a primary stock", () => {
    const m = renderToStaticMarkup(createElement(TokenInfoDetailView, { detail: nvda }));
    expect(m).toContain("Tokenized NVIDIA shares backed one to one.");
    expect(m).not.toContain("line-clamp-3");
    expect(m).toContain("0xb20000...08108c");
    expect(m).toContain("Copy Contract address");
    expect(m).not.toContain("basescan.org");
    expect(m).toContain("Stock");
    expect(m).toContain("Direct + Payment links");
    expect(m).toContain("86.0% LLTV");
    expect(m).toContain("1.25M");
    expect(m).toContain("US67066G1040");
    expect(m).toContain("ADGM67066G1040");
    expect(m).toContain("First mint");
    expect(m).toContain("Decimals");
    expect(m).toContain("View PDF");
    expect(m).toContain("https://example.com/nvda.pdf");
    expect(m).toContain("Regulation S");
  });

  it("USDC: stablecoin, payment links, contract, no Reg S", () => {
    const m = renderToStaticMarkup(createElement(TokenInfoDetailView, { detail: usdc }));
    expect(m).toContain("Stablecoin");
    expect(m).toContain("Direct + Payment links");
    expect(m).toContain("0x833589...A02913");
    expect(m).not.toContain("Regulation S");
    expect(m).not.toContain("Borrow market");
  });

  it("ETH: native asset, no copy button, no Reg S", () => {
    const m = renderToStaticMarkup(createElement(TokenInfoDetailView, { detail: eth }));
    expect(m).toContain("Native");
    expect(m).toContain("Native asset");
    expect(m).toContain("Direct + Payment links");
    expect(m).not.toContain("Copy Contract address");
    expect(m).not.toContain("Regulation S");
  });

  it("secondary stock: direct only, no borrow market, full metadata + Reg S", () => {
    const m = renderToStaticMarkup(createElement(TokenInfoDetailView, { detail: rkt }));
    expect(m).toContain("Direct only");
    expect(m).not.toContain("Borrow market");
    expect(m).toContain("US77311W1018");
    expect(m).toContain("40.0K");
    expect(m).toContain("Regulation S");
  });

  it("Multiplier row renders only when the multiplier differs from 1", () => {
    const noMult = renderToStaticMarkup(createElement(TokenInfoDetailView, { detail: nvda }));
    expect(noMult).not.toContain("Multiplier");
    const withMult = renderToStaticMarkup(
      createElement(TokenInfoDetailView, { detail: payload({ asset: { symbol: "TSTc", assetType: "stock", multiplier: 0.1 } }) }),
    );
    expect(withMult).toContain("0.1000");
    expect(withMult).toContain("Multiplier");
  });
});

function activity(over: Partial<ScopedActivityItem> & { id: string }): ScopedActivityItem {
  return {
    kind: "received",
    label: "Received",
    subtitle: null,
    symbol: "USDC",
    amount: "7",
    sign: "+",
    date: "2026-12-17T10:00:00.000Z",
    failed: false,
    ...over,
  };
}

describe("TransactionHistorySummaryCard", () => {
  const many = Array.from({ length: 9 }, (_, i) => activity({ id: `p${i}`, kind: i % 2 ? "sent" : "received", label: i % 2 ? "Sent" : "Received", sign: i % 2 ? "-" : "+" }));
  const markup = renderToStaticMarkup(
    createElement(TransactionHistorySummaryCard, { items: many, loading: false, failed: false, unitPrice: 1, onOpenHistory: () => {} }),
  );

  it("renders the header, chevron hook and directional icon badges", () => {
    expect(markup).toContain("Transaction history");
    expect(markup).toContain("Received");
    expect(markup).toContain("Sent");
    // Directional badges, not asset logos.
    expect(markup).toContain("lucide-arrow-down");
    expect(markup).toContain("lucide-arrow-up");
    // USD estimate under a unit-priced asset.
    expect(markup).toContain("$7.00");
  });

  it("caps the preview at 5 rows even when more items are passed", () => {
    expect(markup.match(/px-4 py-3\.5/g)?.length ?? 0).toBe(5);
  });
});

describe("TransactionHistoryDetailView", () => {
  it("renders the filter pills (DeFi only on a vault surface) and loads 20-row pages", () => {
    const withVault = renderToStaticMarkup(
      createElement(TransactionHistoryDetailView, { symbol: "USDC", hasVaultSurface: true, unitPrice: 1, refreshTick: 0, onSelectItem: () => {} }),
    );
    for (const pill of ["All", "Received", "Sent", "Swaps", "DeFi"]) expect(withVault).toContain(pill);
    const noVault = renderToStaticMarkup(
      createElement(TransactionHistoryDetailView, { symbol: "RKTc", hasVaultSurface: false, unitPrice: 1, refreshTick: 0, onSelectItem: () => {} }),
    );
    expect(noVault).toContain("Swaps");
    expect(noVault).not.toContain("DeFi");

    // Static markup runs no effects: pills + skeleton are the first paint; the contract is
    // the source - strictly 20-row pages against /api/asset-activity with dedupe + Load more.
    expect(sheetSrc).toContain("api/asset-activity?symbol=");
    expect(sheetSrc).toContain("pageSize=20");
    expect(sheetSrc).toContain("Load more");
    expect(sheetSrc).toContain('"Loading..."');
    expect(sheetSrc).toContain("activityDayLabel");
    expect(sheetSrc).toContain("!seen.has(entry.id)");
  });
});

describe("sheet wiring", () => {
  it("navigates overview -> token-info inside the same drawer and restores scroll on Back", () => {
    expect(sheetSrc).toContain('useState<"overview" | "token-info" | "history" | "tx-detail">("overview")');
    expect(sheetSrc).toContain("savedScrollTopRef");
    expect(sheetSrc).toContain('aria-label="Back"');
    // The single-ellipsis CA is never CSS-truncated.
    expect(sheetSrc).not.toMatch(/truncate[^"]*shortContractAddress|shortContractAddress[^"]*truncate/);
  });
});

describe("client asset-detail cache", () => {
  const sample = {
    payload: payload({ asset: { symbol: "USDC", contractAddress: USDC_CA } }),
    staleNote: null,
  };

  it("returns hits within the TTL, misses cold, and expires stale entries", async () => {
    const { clearAssetDetailCache, setCachedAssetDetail, getCachedAssetDetail, ASSET_DETAIL_CACHE_TTL_MS } =
      await import("./asset-detail-sheet");
    clearAssetDetailCache();
    expect(getCachedAssetDetail("mainnet", "usdc")).toBeNull();
    setCachedAssetDetail("mainnet", "usdc", sample, 1000);
    expect(getCachedAssetDetail("mainnet", "USDC", 1000)).toEqual(sample);
    expect(getCachedAssetDetail("mainnet", "usdc", 1000 + ASSET_DETAIL_CACHE_TTL_MS - 1)).toEqual(sample);
    expect(getCachedAssetDetail("mainnet", "usdc", 1000 + ASSET_DETAIL_CACHE_TTL_MS)).toBeNull();
    clearAssetDetailCache();
  });

  it("scopes entries by network mode and clears wholesale on invalidation", async () => {
    const { clearAssetDetailCache, setCachedAssetDetail, getCachedAssetDetail } = await import("./asset-detail-sheet");
    clearAssetDetailCache();
    setCachedAssetDetail("mainnet", "usdc", sample);
    setCachedAssetDetail("testnet", "usdc", { ...sample, staleNote: "test" });
    expect(getCachedAssetDetail("mainnet", "usdc")?.staleNote).toBeNull();
    expect(getCachedAssetDetail("testnet", "usdc")?.staleNote).toBe("test");
    clearAssetDetailCache();
    expect(getCachedAssetDetail("mainnet", "usdc")).toBeNull();
    expect(getCachedAssetDetail("testnet", "usdc")).toBeNull();
  });

  it("initializes the frame from cache and clears entries on activity/balance events", () => {
    expect(sheetSrc).toContain("getCachedAssetDetail(readNetworkMode(), shown.symbol)");
    expect(sheetSrc).toContain("setCachedAssetDetail(readNetworkMode(), shown.symbol, result)");
    expect(sheetSrc).toContain("clearAssetDetailCache()");
    expect(sheetSrc).toContain('const bump = () => {\n      // A settled transaction makes every cached detail stale');
    expect(sheetSrc).toContain('window.addEventListener(ASSET_ACTIVITY_CHANGED_EVENT, bump)');
    expect(sheetSrc).toContain('window.addEventListener("fazer:wallet-balance-updated", bump)');
  });
});
