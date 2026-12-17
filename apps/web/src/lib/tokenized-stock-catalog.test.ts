import { describe, expect, it } from "vitest";
import {
  B20_CONTRACT_PREFIX,
  bareTickerOf,
  buildCatalog,
  buildCatalogEntry,
  dedupeFeedTokens,
  fetchAllFeedPages,
  isB20ContractAddress,
  parseTotalSupplyResponse,
  resolveCatalogEntry,
  searchCatalog,
  sortCatalogForManage,
  type RawFeedToken,
} from "@/lib/tokenized-stock-catalog";

const VALID_CONTRACT = `${B20_CONTRACT_PREFIX}58B8c947e44011dFE6`;

function feedToken(overrides: Partial<RawFeedToken> = {}): RawFeedToken {
  return {
    contract_address: VALID_CONTRACT,
    symbol: "NFLXc",
    name: "Netflix Inc",
    decimals: 8,
    total_supply: 1200,
    multiplier: 1,
    nav_price: 108.42,
    ...overrides,
  };
}

describe("impostor guard: pinned B20 prefix allowlist", () => {
  it("accepts canonical B20 contracts case-insensitively", () => {
    expect(isB20ContractAddress(VALID_CONTRACT)).toBe(true);
    expect(isB20ContractAddress(`${B20_CONTRACT_PREFIX.toUpperCase().replace("0X", "0x")}58B8c947e44011dFE6`.replace("0xB200", "0xb200"))).toBe(true);
    expect(isB20ContractAddress("0xB200000000000000000000Ab99cFa739E253872B")).toBe(true);
  });

  it("rejects look-alike contracts without the pinned prefix", () => {
    expect(isB20ContractAddress("0xb30000000000000000000058B8c947e44011dFE6")).toBe(false);
    expect(isB20ContractAddress("0x58B8c947e44011dFE6b200000000000000000000")).toBe(false);
    expect(isB20ContractAddress("")).toBe(false);
    expect(isB20ContractAddress(null)).toBe(false);
    expect(isB20ContractAddress(undefined)).toBe(false);
  });

  it("drops impostor tokens from the catalog entirely", () => {
    const catalog = buildCatalog([
      feedToken(),
      feedToken({ symbol: "FAKEc", contract_address: "0xdead000000000000000000000000000000000000" }),
    ]);
    expect(catalog.map((entry) => entry.symbol)).toEqual(["NFLXc"]);
  });
});

describe("safe JSON defaults per the B20 spec", () => {
  it("omitted nav_price becomes null, never zero", () => {
    const entry = buildCatalogEntry(feedToken({ nav_price: undefined }));
    expect(entry).not.toBeNull();
    expect(entry!.navPrice).toBeNull();
  });

  it("omitted total_supply becomes zero and gates default enablement", () => {
    const entry = buildCatalogEntry(feedToken({ total_supply: undefined }));
    expect(entry!.totalSupply).toBe(0);
    expect(entry!.zeroSupply).toBe(true);
    expect(entry!.defaultEnabled).toBe(false);
  });

  it("zero total_supply is gated even when explicitly reported", () => {
    const entry = buildCatalogEntry(feedToken({ total_supply: 0 }));
    expect(entry!.zeroSupply).toBe(true);
    expect(entry!.defaultEnabled).toBe(false);
  });

  it("omitted paused_features becomes an empty array", () => {
    const entry = buildCatalogEntry(feedToken({ paused_features: undefined }));
    expect(entry!.pausedFeatures).toEqual([]);
    expect(entry!.transferPaused).toBe(false);
  });
});

describe("paused_features ordinal enforcement", () => {
  it("ordinal 0 (TRANSFER) marks the entry transfer-paused", () => {
    const entry = buildCatalogEntry(feedToken({ paused_features: [0] }));
    expect(entry!.transferPaused).toBe(true);
  });

  it("ordinals 1-3 (MINT/BURN/SEIZE) do not block transfers", () => {
    const entry = buildCatalogEntry(feedToken({ paused_features: [1, 2, 3] }));
    expect(entry!.transferPaused).toBe(false);
    expect(entry!.pausedFeatures).toEqual([1, 2, 3]);
  });
});

describe("multiplier and nav pricing - no double scaling", () => {
  it("keeps the API multiplier as a plain ratio, never WAD-divided", () => {
    const entry = buildCatalogEntry(feedToken({ multiplier: 8 }));
    expect(entry!.multiplier).toBe(8);
  });

  it("nav_price passes through un-multiplied since it already includes the multiplier", () => {
    const entry = buildCatalogEntry(feedToken({ nav_price: 757.24, multiplier: 8 }));
    expect(entry!.navPrice).toBe(757.24);
  });

  it("hydration prices one token unit at nav exactly, with no multiplier applied", async () => {
    const { hydrateCatalogStock } = await import("@/lib/tokenized-stock-feed");
    const entry = buildCatalogEntry(feedToken({ nav_price: 757.24, multiplier: 8 }))!;
    const stock = hydrateCatalogStock(entry, undefined, 2, null, null);
    expect(stock.price).toBe(757.24);
    expect(stock.usdValue).toBeCloseTo(2 * 757.24, 8);
  });

  it("legacy hydrate no longer multiplies nav by multiplier either", async () => {
    const { hydrateTokenizedStock } = await import("@/lib/tokenized-stock-feed");
    const seed = {
      symbol: "SNDK", apiSymbol: "SNDKc", name: "Sandisk", contractAddress: VALID_CONTRACT,
      icon: "/tokens/sndk.svg", remoteIconUrl: null, multiplier: 1, fallbackPrice: 690.91, decimals: 8,
    };
    const stock = hydrateTokenizedStock(seed, { nav_price: 757.24, multiplier: 8 }, 1, null);
    expect(stock.price).toBe(757.24);
  });
});

describe("bare JSON number parsing for /total-supply/{contract}", () => {
  it("accepts a bare number", () => {
    expect(parseTotalSupplyResponse(1613.72160006)).toBeCloseTo(1613.72160006, 8);
    expect(parseTotalSupplyResponse(0)).toBe(0);
  });

  it("rejects object wrappers and strings rather than coercing", () => {
    expect(parseTotalSupplyResponse({ total_supply: 5 })).toBeNull();
    expect(parseTotalSupplyResponse("1613")).toBeNull();
    expect(parseTotalSupplyResponse(null)).toBeNull();
    expect(parseTotalSupplyResponse(-4)).toBeNull();
  });
});

describe("pagination completeness and fail-closed abort", () => {
  function pageResponse(tokens: RawFeedToken[], nextPageToken?: string): Response {
    return new Response(JSON.stringify({ tokens, next_page_token: nextPageToken }), { status: 200 });
  }

  it("paginates with identical query params until the cursor stops", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      if (urls.length === 1) return pageResponse([feedToken({ symbol: "NFLXc" })], "cursor-2");
      return pageResponse([feedToken({ symbol: "TSLAc", contract_address: `${B20_CONTRACT_PREFIX}1e800a7f5189430cD0` })]);
    }) as typeof fetch;
    const tokens = await fetchAllFeedPages(fetchImpl);
    expect(tokens).toHaveLength(2);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("page_size=500");
    expect(urls[0]).toContain("include_zero_supply=true");
    expect(urls[1]).toContain("page_token=cursor-2");
    expect(urls[1]).toContain("include_zero_supply=true");
  });

  it("aborts the whole sync when any later page fails - never a partial catalog", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) return pageResponse([feedToken()], "cursor-2");
      return new Response("upstream exploded", { status: 503 });
    }) as typeof fetch;
    await expect(fetchAllFeedPages(fetchImpl)).rejects.toThrow(/page 2 failed/);
  });

  it("aborts when a page is malformed", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ nope: true }), { status: 200 })) as typeof fetch;
    await expect(fetchAllFeedPages(fetchImpl)).rejects.toThrow(/malformed/);
  });
});

describe("tier classification and default enablement", () => {
  const tier1 = ["NFLXc", "METAc", "AMZNc", "NVDAc", "AAPLc", "MCDc", "MSFTc", "TSLAc", "SPCXc", "GOOGLc", "CRCLc", "SNDKc", "ORCLc", "PLTRc", "AMDc", "NOWc", "MSTRc", "ANTc"];
  const tier2 = ["IVVc", "IQQc", "IEFAc", "IEMGc", "SOXXc", "ARTYc", "IAUc", "SLVc", "IBITc", "SGOVc", "TLTc"];

  it("every mandated Tier 1 symbol classifies as tier 1 and defaults on with live supply", () => {
    for (const symbol of tier1) {
      const entry = buildCatalogEntry(feedToken({ symbol, name: `${symbol} Inc` }))!;
      expect(entry.tier, symbol).toBe(1);
      expect(entry.defaultEnabled, symbol).toBe(true);
    }
  });

  it("every mandated Tier 2 ETF classifies as tier 2 and defaults off even with supply", () => {
    for (const symbol of tier2) {
      const entry = buildCatalogEntry(feedToken({ symbol, name: `${symbol} ETF` }))!;
      expect(entry.tier, symbol).toBe(2);
      expect(entry.defaultEnabled, symbol).toBe(false);
    }
  });

  it("unknown positive-supply symbols classify as tier 3 and default off", () => {
    const entry = buildCatalogEntry(feedToken({ symbol: "XYZWc", name: "Long Tail Co" }))!;
    expect(entry.tier).toBe(3);
    expect(entry.defaultEnabled).toBe(false);
  });

  it("a zero-supply Tier 1 token never defaults on", () => {
    const entry = buildCatalogEntry(feedToken({ symbol: "ORCLc", total_supply: 0 }))!;
    expect(entry.tier).toBe(1);
    expect(entry.defaultEnabled).toBe(false);
  });
});

describe("alias-aware search with zero duplicates", () => {
  const catalog = buildCatalog([
    feedToken({ symbol: "SPCXc", name: "Space Exploration Technologies Corp.", contract_address: `${B20_CONTRACT_PREFIX}7b9fcbd005511aCBd5` }),
    feedToken({ symbol: "AAPLc", name: "Apple Inc.", contract_address: `${B20_CONTRACT_PREFIX}C2e324d24d7eEcd1fb` }),
    feedToken({ symbol: "PLTRc", name: "Palantir Technologies Inc.", contract_address: `${B20_CONTRACT_PREFIX}0000000000000000aa01` }),
    feedToken({ symbol: "GOOGLc", name: "Alphabet Inc.", contract_address: `${B20_CONTRACT_PREFIX}2D0BA3164cc74f58B7` }),
    feedToken({ symbol: "METAc", name: "Meta Platforms Inc.", contract_address: `${B20_CONTRACT_PREFIX}8bC8786B856E61707C` }),
  ]);

  it.each([
    ["spacex", "SPCXc"],
    ["SpaceX", "SPCXc"],
    ["spcx", "SPCXc"],
    ["apple", "AAPLc"],
    ["aapl", "AAPLc"],
    ["palantir", "PLTRc"],
    ["pltr", "PLTRc"],
    ["google", "GOOGLc"],
    ["facebook", "METAc"],
  ] as const)("search %s lands on %s", (query, expected) => {
    const hits = searchCatalog(catalog, query);
    expect(hits.map((entry) => entry.symbol)).toEqual([expected]);
  });

  it("never returns the same entry twice for overlapping alias matches", () => {
    const hits = searchCatalog(catalog, "spc");
    const symbols = hits.map((entry) => entry.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
  });

  it("resolveCatalogEntry maps legacy SPACEX to canonical SPCXc exactly once", () => {
    const entry = resolveCatalogEntry(catalog, "SPACEX");
    expect(entry?.symbol).toBe("SPCXc");
    expect(resolveCatalogEntry(catalog, "spcxc")?.symbol).toBe("SPCXc");
    expect(resolveCatalogEntry(catalog, "SPCX")?.symbol).toBe("SPCXc");
    expect(resolveCatalogEntry(catalog, "nonsense")).toBeNull();
  });
});

describe("catalog ordering and dedupe", () => {
  it("dedupes feed tokens by contract, first occurrence wins", () => {
    const dupe = feedToken({ symbol: "NFLXc" });
    const tokens = dedupeFeedTokens([dupe, { ...dupe, name: "Impostor Duplicate" }]);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].name).toBe("Netflix Inc");
  });

  it("sorts enabled rows first, then tier, with zero-supply sinking inside the tier", () => {
    const entries = [
      buildCatalogEntry(feedToken({ symbol: "ZZZc", name: "Zed", contract_address: `${B20_CONTRACT_PREFIX}000000000000000000aa` }))!,
      buildCatalogEntry(feedToken({ symbol: "TSLAc", name: "Tesla", contract_address: `${B20_CONTRACT_PREFIX}1e800a7f5189430cD0` }))!,
      buildCatalogEntry(feedToken({ symbol: "IVVc", name: "iShares", contract_address: `${B20_CONTRACT_PREFIX}000000000000000000bb` }))!,
    ];
    const sorted = sortCatalogForManage(entries);
    expect(sorted[0].symbol).toBe("TSLAc");
    expect(sorted[1].symbol).toBe("IVVc");
    expect(sorted[2].symbol).toBe("ZZZc");
  });

  it("bareTickerOf strips only the canonical trailing c", () => {
    expect(bareTickerOf("NFLXc")).toBe("NFLX");
    expect(bareTickerOf("SPCXc")).toBe("SPCX");
    expect(bareTickerOf("USDC")).toBe("USDC");
    expect(bareTickerOf("A")).toBe("A");
  });
});

describe("nav staleness horizon", () => {
  it("a week-old nav steps aside for a live market price", async () => {
    const { hydrateCatalogStock } = await import("@/lib/tokenized-stock-feed");
    const stale = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const entry = buildCatalogEntry(feedToken({ nav_price: 100, nav_price_updated_at: stale }))!;
    const stock = hydrateCatalogStock(entry, undefined, 1, 62.5, null);
    expect(stock.price).toBeCloseTo(62.5);
  });

  it("a weekend-frozen nav is NOT stale - it is the correct closed-market valuation", async () => {
    const { hydrateCatalogStock } = await import("@/lib/tokenized-stock-feed");
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const entry = buildCatalogEntry(feedToken({ nav_price: 100, nav_price_updated_at: recent }))!;
    const stock = hydrateCatalogStock(entry, undefined, 1, 62.5, null);
    expect(stock.price).toBeCloseTo(100);
  });

  it("a stale nav still wins when no market price exists at all", async () => {
    const { hydrateCatalogStock } = await import("@/lib/tokenized-stock-feed");
    const stale = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const entry = buildCatalogEntry(feedToken({ nav_price: 100, nav_price_updated_at: stale }))!;
    const stock = hydrateCatalogStock(entry, undefined, 1, null, null);
    expect(stock.price).toBeCloseTo(100);
  });
});
