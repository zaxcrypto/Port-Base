import { describe, expect, it } from "vitest";
import { parseSnapshotCatalog } from "@/lib/tokenized-stock-catalog-server";
import {
  B20_CONTRACT_PREFIX,
  getStoredAssetByAddress,
  getStoredAssetBySymbol,
  isPrimaryCatalogEntry,
  isSecondaryCatalogEntry,
  toCatalogListEntry,
} from "@/lib/tokenized-stock-catalog";

/**
 * Stored-catalog snapshot semantics: the runtime serves the synced local snapshot and never
 * fetches Coinbase. These tests pin the validation behavior of the snapshot parser - impostor
 * rejection, safe defaults, metadata completeness - plus the selectors the upcoming Asset
 * Detail sheet is built on.
 */

const TSLA_CONTRACT = `${B20_CONTRACT_PREFIX}1e800a7f5189430cD0`;
const SPCX_CONTRACT = `${B20_CONTRACT_PREFIX}7b9fcbd005511aCBd5`;

function snapshotAsset(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chainId: 8453,
    network: "base",
    contractAddress: TSLA_CONTRACT,
    symbol: "TSLAc",
    bareTicker: "TSLA",
    name: "Tesla Inc.",
    description: "About Tesla Inc. (Coinbase Tokenized Stock)",
    assetType: "stock",
    decimals: 8,
    iconPath: "/assets/tokenized-stocks/tslac.png",
    iconUrl: "https://api.coinbase.com/v1/tokenized-stocks/images/TSLAc.png",
    isin: "US88160R1014",
    adgmIsin: "ADGM000000001",
    prospectusUrl: "https://api.coinbase.com/v1/tokenized-stocks/prospectus/TSLAc.pdf",
    firstMintDate: "2026-09-03T18:16:27Z",
    totalSupply: "6621.72774916",
    multiplier: 1,
    navPrice: "369.65353504",
    navPriceUpdatedAt: "2026-12-17T02:44:56Z",
    pausedFeatures: [],
    underlyingInstrumentType: "common_stock",
    ...overrides,
  };
}

function snapshotOf(assets: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ version: 1, syncedAt: "2026-12-17T03:00:00Z", count: assets.length, assets, ...extra });
}

describe("parseSnapshotCatalog", () => {
  it("validates a well-formed snapshot into full-detail entries", () => {
    const result = parseSnapshotCatalog(snapshotOf([snapshotAsset()]));
    expect(result).not.toBeNull();
    expect(result!.syncedAt).toBe("2026-12-17T03:00:00Z");
    const entry = result!.entries[0];
    expect(entry.symbol).toBe("TSLAc");
    expect(entry.bareSymbol).toBe("TSLA");
    expect(entry.tier).toBe(1);
    expect(entry.defaultEnabled).toBe(true);
    // Detail-page metadata survives the round trip.
    expect(entry.description).toContain("Tesla");
    expect(entry.isin).toBe("US88160R1014");
    expect(entry.adgmIsin).toBe("ADGM000000001");
    expect(entry.prospectusUrl).toContain("TSLAc.pdf");
    expect(entry.firstMintDate).toBe("2026-09-03T18:16:27Z");
    expect(entry.assetType).toBe("stock");
    expect(entry.chainId).toBe(8453);
    expect(entry.network).toBe("base");
    // Numeric-string snapshot fields parse back into runtime numbers.
    expect(entry.totalSupply).toBeCloseTo(6621.72774916);
    expect(entry.navPrice).toBeCloseTo(369.65353504);
    // The locally synced icon path wins - rendering never depends on a remote burst.
    expect(entry.localIcon).toBe("/assets/tokenized-stocks/tslac.png");
  });

  it("rejects corrupted or shapeless snapshots outright", () => {
    expect(parseSnapshotCatalog("not json at all")).toBeNull();
    expect(parseSnapshotCatalog("{}")).toBeNull();
    expect(parseSnapshotCatalog(JSON.stringify({ version: 2, assets: [snapshotAsset()] }))).toBeNull();
    expect(parseSnapshotCatalog(snapshotOf([]))).toBeNull();
  });

  it("never lets a foreign contract survive even inside a hand-edited snapshot", () => {
    const impostor = snapshotAsset({
      contractAddress: "0xdead000000000000000000000000000000000001",
      symbol: "FAKEc",
    });
    const result = parseSnapshotCatalog(snapshotOf([impostor, snapshotAsset()]));
    expect(result).not.toBeNull();
    expect(result!.entries.map((entry) => entry.symbol)).toEqual(["TSLAc"]);
  });

  it("applies safe JSON defaults: null nav and empty pauses", () => {
    const result = parseSnapshotCatalog(snapshotOf([
      snapshotAsset({ navPrice: null, navPriceUpdatedAt: null, pausedFeatures: undefined }),
    ]));
    const entry = result!.entries[0];
    expect(entry.navPrice).toBeNull();
    expect(entry.pausedFeatures).toEqual([]);
  });

  it("excludes zero-supply dormant assets from the runtime catalog entirely (Phase 0)", () => {
    const dormant = snapshotAsset({
      contractAddress: `${B20_CONTRACT_PREFIX}ffffffffffffffffffff`,
      symbol: "TLTc",
      bareTicker: "TLT",
      totalSupply: "0",
    });
    const result = parseSnapshotCatalog(snapshotOf([dormant, snapshotAsset()]));
    expect(result).not.toBeNull();
    // Only the positive-supply asset survives - users never see a dead "No supply yet" row.
    expect(result!.entries.map((entry) => entry.symbol)).toEqual(["TSLAc"]);
    expect(result!.entries.every((entry) => !entry.zeroSupply)).toBe(true);
  });

  it("treats omitted supply as dormant and drops it the same way", () => {
    const noSupply = snapshotAsset({
      contractAddress: `${B20_CONTRACT_PREFIX}eeeeeeeeeeeeeeeeeeee`,
      symbol: "ZZZc",
      bareTicker: "ZZZ",
      totalSupply: undefined,
    });
    const result = parseSnapshotCatalog(snapshotOf([noSupply, snapshotAsset()]));
    expect(result!.entries.map((entry) => entry.symbol)).toEqual(["TSLAc"]);
  });

  it("rejects a snapshot whose every asset is dormant - never an empty catalog", () => {
    const dormant = snapshotAsset({ totalSupply: "0" });
    expect(parseSnapshotCatalog(snapshotOf([dormant]))).toBeNull();
  });

  it("never multiplies nav by multiplier and never rescales the multiplier", () => {
    const result = parseSnapshotCatalog(snapshotOf([
      snapshotAsset({ symbol: "SNDKc", contractAddress: `${B20_CONTRACT_PREFIX}397293Cb8cda9a10c5`, navPrice: "757.2359552", multiplier: 8 }),
    ]));
    const entry = result!.entries[0];
    expect(entry.navPrice).toBeCloseTo(757.2359552);
    expect(entry.multiplier).toBe(8);
  });
});

describe("stored asset selectors (Asset Detail sheet foundation)", () => {
  const entries = parseSnapshotCatalog(snapshotOf([
    snapshotAsset(),
    snapshotAsset({
      contractAddress: SPCX_CONTRACT,
      symbol: "SPCXc",
      bareTicker: "SPCX",
      name: "Space Exploration Technologies Corp.",
    }),
  ]))!.entries;

  it("resolves a contract address case-insensitively to the complete record", () => {
    const record = getStoredAssetByAddress(entries, TSLA_CONTRACT.toLowerCase());
    expect(record).not.toBeNull();
    expect(record!.symbol).toBe("TSLAc");
    expect(record!.bareTicker).toBe("TSLA");
    expect(record!.description).toContain("Tesla");
    expect(record!.isin).toBe("US88160R1014");
    expect(record!.adgmIsin).toBe("ADGM000000001");
    expect(record!.prospectusUrl).toContain("TSLAc.pdf");
    expect(record!.firstMintDate).toBe("2026-09-03T18:16:27Z");
    expect(record!.totalSupply).toBe("6621.72774916");
    expect(record!.navPrice).toBe("369.65353504");
    expect(record!.multiplier).toBe(1);
    expect(record!.pausedFeatures).toEqual([]);
    expect(record!.decimals).toBe(8);
    expect(record!.assetType).toBe("stock");
    expect(record!.iconPath).toBe("/assets/tokenized-stocks/tslac.png");
  });

  it("resolves canonical, bare and brand-alias symbol forms", () => {
    expect(getStoredAssetBySymbol(entries, "TSLAc")!.symbol).toBe("TSLAc");
    expect(getStoredAssetBySymbol(entries, "tsla")!.symbol).toBe("TSLAc");
    expect(getStoredAssetBySymbol(entries, "SpaceX")!.symbol).toBe("SPCXc");
    expect(getStoredAssetBySymbol(entries, "spcx")!.symbol).toBe("SPCXc");
  });

  it("serves core assets (USDC stablecoin, ETH native) in the same uniform shape", () => {
    const usdc = getStoredAssetBySymbol(entries, "usdc");
    expect(usdc!.assetType).toBe("stablecoin");
    expect(usdc!.contractAddress).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(usdc!.decimals).toBe(6);
    const eth = getStoredAssetByAddress(entries, "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
    expect(eth).toBeNull();
    const ethBySymbol = getStoredAssetBySymbol(entries, "ETH");
    expect(ethBySymbol!.assetType).toBe("native");
    expect(ethBySymbol!.contractAddress).toBeNull();
  });

  it("returns null for unknown assets - never a partial or guessed record", () => {
    expect(getStoredAssetByAddress(entries, "0xdead000000000000000000000000000000000001")).toBeNull();
    expect(getStoredAssetBySymbol(entries, "NOTACOIN")).toBeNull();
    expect(getStoredAssetBySymbol(entries, "")).toBeNull();
  });
});

describe("primary vs secondary classification (Phase 0 formal model)", () => {
  const entries = parseSnapshotCatalog(snapshotOf([
    snapshotAsset(),
    snapshotAsset({
      contractAddress: `${B20_CONTRACT_PREFIX}aaaaaaaaaaaaaaaaaaaa`,
      symbol: "IVVc",
      bareTicker: "IVV",
      name: "iShares Core S&P 500 ETF",
    }),
    snapshotAsset({
      contractAddress: `${B20_CONTRACT_PREFIX}bbbbbbbbbbbbbbbbbbbb`,
      symbol: "RKTc",
      bareTicker: "RKT",
      name: "Rocket Companies, Inc.",
    }),
  ]))!.entries;

  it("every positive-supply Tier 1 stock is primary (default enabled)", () => {
    const tsla = entries.find((entry) => entry.symbol === "TSLAc")!;
    expect(isPrimaryCatalogEntry(tsla)).toBe(true);
    expect(isSecondaryCatalogEntry(tsla)).toBe(false);
    expect(tsla.defaultEnabled).toBe(true);
  });

  it("Tier 2 ETFs and Tier 3 long-tail stocks are secondary even with live supply", () => {
    const ivv = entries.find((entry) => entry.symbol === "IVVc")!;
    const rkt = entries.find((entry) => entry.symbol === "RKTc")!;
    for (const entry of [ivv, rkt]) {
      expect(isSecondaryCatalogEntry(entry)).toBe(true);
      expect(isPrimaryCatalogEntry(entry)).toBe(false);
      expect(entry.defaultEnabled).toBe(false);
      expect(entry.zeroSupply).toBe(false);
    }
    expect(ivv.tier).toBe(2);
    expect(rkt.tier).toBe(3);
  });
});

describe("slim list payload (Phase 0.3)", () => {
  it("strips detail-only heavyweights from the list wire shape", () => {
    const entry = parseSnapshotCatalog(snapshotOf([snapshotAsset()]))!.entries[0];
    const list = toCatalogListEntry(entry) as unknown as Record<string, unknown>;
    expect(list.description).toBeUndefined();
    expect(list.isin).toBeUndefined();
    expect(list.adgmIsin).toBeUndefined();
    expect(list.prospectusUrl).toBeUndefined();
    expect(list.firstMintDate).toBeUndefined();
    // Everything the portfolio, Manage Assets and pickers need survives the strip.
    expect(list.symbol).toBe("TSLAc");
    expect(list.contractAddress).toBe(TSLA_CONTRACT);
    expect(list.searchText).toContain("tesla");
    expect(list.totalSupply).toBeCloseTo(6621.72774916);
    expect(list.localIcon).toBe("/assets/tokenized-stocks/tslac.png");
  });
});
