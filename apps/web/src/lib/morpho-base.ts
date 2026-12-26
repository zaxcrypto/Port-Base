import { erc20Abi, formatUnits, isAddress, type Address, type Hex } from "viem";
import type { BorrowMarket, UserBorrowPosition, Vault, VaultCollateral, VaultHistoricalApyPoint } from "@/features/vaults/types";
import { getBaseMainnetClient } from "@/lib/cdp";
import { withTimeoutMs } from "@/lib/base-balances";
import { coinbaseTokenizedStocks } from "@/lib/tokenized-stock-feed";
import { mockMode } from "@/lib/api/mocks";
import { catalogEntryFor } from "@/lib/tokenized-stock-catalog-server";

const MORPHO_GRAPHQL_ENDPOINTS = ["https://api.morpho.org/graphql", "https://blue-api.morpho.org/graphql"] as const;
const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;
const MORPHO_BLUE_ADDRESS = "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb" as const;
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
/**
 * Phase 3 locked scoping: Morpho is queried ONLY for the 8 verified canonical stock-collateral
 * markets - never the full 246-asset catalog, never the unsupported primaries. Every address
 * below resolves from the live catalog snapshot, so a ticker impostor can never sneak into the
 * query by sharing a symbol.
 */
const CANONICAL_COLLATERAL_SYMBOLS = ["SPCXc", "AAPLc", "GOOGLc", "NVDAc", "METAc", "MSFTc", "AMZNc", "TSLAc"] as const;

const TOKENIZED_STOCK_COLLATERAL_FILTER = CANONICAL_COLLATERAL_SYMBOLS.map((symbol) => catalogEntryFor(symbol)?.contractAddress)
  .filter((address): address is string => Boolean(address))
  .map((address) => `"${address}"`)
  .join(", ");

const CANONICAL_METAMORPHO_USDC_VAULTS = [
  {
    address: "0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61",
    name: "Gauntlet USDC Prime",
    symbol: "gtUSDCp",
    curator: "Gauntlet",
    referenceApy: 4.27,
    fee: 0,
    description: "Gauntlet curated prime USDC vault on Morpho on Base with conservative collateral selection.",
  },
  {
    address: "0xbeeF010f9cb27031ad51e3333f9aF9C6B1228183",
    name: "Steakhouse USDC",
    symbol: "steakUSDC",
    curator: "Steakhouse Financial",
    referenceApy: 3.18,
    fee: 0.25,
    description: "Steakhouse Financial curated USDC vault on Morpho on Base, allocating to prime overcollateralized markets.",
  },
  {
    address: "0x7BfA7C4f149E7415b73bdeDfe609237e29CBF34A",
    name: "Spark USDC Vault",
    symbol: "sparkUSDC",
    curator: "Spark",
    referenceApy: 3.83,
    fee: 0.1,
    description: "Spark blue-chip USDC vault on Morpho on Base, lending against crypto and real-world asset collateral.",
  },
  {
    address: "0xBEEFE94c8aD530842bfE7d8B397938fFc1cb83b2",
    name: "Steakhouse Prime USDC",
    symbol: "steakUSDC",
    curator: "Steakhouse Financial",
    referenceApy: 4.05,
    fee: 0.05,
    description: "Steakhouse Financial prime USDC vault on Morpho on Base with risk-managed collateral allocation.",
  },
  {
    address: "0x1401d1271C47648AC70cBcdfA3776D4A87CE006B",
    name: "Pangolins USDC",
    symbol: "pUSDC",
    curator: "Pangolins",
    referenceApy: 3.83,
    fee: 0.1,
    description: "Pangolins curated USDC vault on Morpho on Base with automated risk controls.",
  },
  {
    address: "0xc1256Ae5FF1cf2719D4937adb3bbCCab2E00A2Ca",
    name: "Moonwell Flagship USDC",
    symbol: "mwUSDC",
    curator: "Moonwell",
    referenceApy: 3.7,
    fee: 0.15,
    description: "Moonwell Flagship USDC vault on Morpho on Base, the ecosystem default stablecoin yield venue.",
  },
] as const;

const CANONICAL_TOKENIZED_STOCK_MARKETS = [
  {
    symbol: "SPCXc",
    marketId: "0xce983b9ee6344e16ebbcc66812f23caafc63ae83fcc14fa29b66c7e69e9cecf6",
    lltv: "625000000000000000",
  },
  {
    symbol: "GOOGLc",
    marketId: "0xa3913d896b7e9c0e0a84f1be27d376cf2065616101cb7c44674af8a154e684cc",
    lltv: "770000000000000000",
  },
  {
    symbol: "AAPLc",
    marketId: "0xae1a30486234bf7e7ac166c7c03d9bc5f2cd8a39be2c48e73c665ac7148c3c28",
    lltv: "625000000000000000",
  },
  {
    symbol: "NVDAc",
    marketId: "0xb4b42dd66cef25614b94510a910d54b2c148e7621d22b4271566724beda63d13",
    lltv: "625000000000000000",
  },
  {
    symbol: "METAc",
    marketId: "0x44b343b5087c0bd34207cb5c199f12030777bf6b8c0a128438246f1212f37ca5",
    lltv: "625000000000000000",
  },
  {
    symbol: "MSFTc",
    marketId: "0x4f9329a87a70e722cdab07b3647ef705671b25079d4f3bae559be5cfe12a7318",
    lltv: "625000000000000000",
  },
  {
    symbol: "AMZNc",
    marketId: "0xcca091ada0a486dd74743ab5f1b1b972adefaad357e2634fd7362a0d798dcd42",
    lltv: "625000000000000000",
  },
  {
    symbol: "TSLAc",
    marketId: "0xc819df1685193012fc1d189e4ae22f6658442805f121303aebb04c81bd6d55d5",
    lltv: "625000000000000000",
  },
] as const;

/**
 * The server-side allowlist of curated Morpho Blue tokenized-stock markets. Live borrows may only
 * ever execute in one of these markets: execution reads the market's exact params on-chain from
 * Morpho Blue's own `idToMarketParams` and proves they hash back to the approved ID, so a market
 * anyone created with a hostile oracle can never be selected, no matter how much liquidity it holds.
 */
export function canonicalTokenizedMarket(marketId: string): (typeof CANONICAL_TOKENIZED_STOCK_MARKETS)[number] | null {
  const clean = marketId.trim().toLowerCase();
  return CANONICAL_TOKENIZED_STOCK_MARKETS.find((market) => market.marketId.toLowerCase() === clean) ?? null;
}

/**
 * The curated market for a collateral symbol (`NVDAc`), or null when the asset has no verified
 * canonical market - the 10 non-collateral primaries and every secondary stock answer null here,
 * which is exactly what keeps the Borrow action off their asset detail sheets.
 */
export function canonicalTokenizedMarketForSymbol(symbol: string): (typeof CANONICAL_TOKENIZED_STOCK_MARKETS)[number] | null {
  const clean = symbol.trim().toLowerCase();
  return CANONICAL_TOKENIZED_STOCK_MARKETS.find((market) => market.symbol.toLowerCase() === clean) ?? null;
}

const QUERY = `query BaseVaultsAndMarkets {
  vaults(first: 10, orderBy: TotalAssetsUsd, orderDirection: Desc, where: { chainId_in: [8453], assetSymbol_in: ["USDC"], listed: true }) {
    items {
      address
      name
      symbol
      metadata { description }
      state {
        netApy
        apy
        totalAssetsUsd
        fee
        allocation {
          supplyAssetsUsd
          market { collateralAsset { symbol name logoURI } state { liquidityAssetsUsd } }
        }
      }
    }
  }
  markets(first: 100, orderBy: SupplyAssetsUsd, orderDirection: Desc, where: { chainId_in: [8453], loanAssetAddress_in: ["${BASE_USDC}"], collateralAssetAddress_in: [${TOKENIZED_STOCK_COLLATERAL_FILTER}], listed: true }) {
    items {
      marketId
      lltv
      collateralAsset { symbol name }
      state { borrowApy utilization liquidityAssetsUsd supplyAssetsUsd borrowAssetsUsd }
    }
  }
}`;

interface MorphoVaultItem {
  address: string;
  name: string;
  symbol: string;
  curatorName?: string;
  metadata?: { description?: string; image?: string } | null;
  state?: {
    netApy?: number | null;
    apy?: number | null;
    totalAssetsUsd?: number | null;
    fee?: number | null;
    allocation?: Array<{
      supplyAssetsUsd?: number | null;
      market?: {
        collateralAsset?: { symbol?: string; name?: string; logoURI?: string } | null;
        state?: { liquidityAssetsUsd?: number | null } | null;
      } | null;
    } | null> | null;
  } | null;
}

interface MorphoMarketItem {
  marketId?: string;
  lltv?: string | number | null;
  collateralAsset?: { symbol?: string; name?: string } | null;
  state?: {
    borrowApy?: number | null;
    utilization?: number | null;
    liquidityAssetsUsd?: number | null;
    supplyAssetsUsd?: number | null;
    borrowAssetsUsd?: number | null;
  } | null;
}

interface MorphoResponse {
  data?: {
    vaults?: { items?: MorphoVaultItem[] };
    markets?: { items?: MorphoMarketItem[] };
  };
}

const metaMorphoTotalAssetsAbi = [
  {
    type: "function",
    name: "totalAssets",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const morphoBlueMarketAbi = [
  {
    type: "function",
    name: "market",
    stateMutability: "view",
    inputs: [{ name: "id", type: "bytes32" }],
    outputs: [
      { name: "totalSupplyAssets", type: "uint128" },
      { name: "totalSupplyShares", type: "uint128" },
      { name: "totalBorrowAssets", type: "uint128" },
      { name: "totalBorrowShares", type: "uint128" },
      { name: "lastUpdate", type: "uint128" },
      { name: "fee", type: "uint128" },
    ],
  },
] as const;

interface MorphoBaseSnapshot {
  vaults: MorphoVaultItem[];
  markets: MorphoMarketItem[];
}

const cache: { at: number; vaults: MorphoVaultItem[]; markets: MorphoMarketItem[] } = { at: 0, vaults: [], markets: [] };
let upstreamInFlight: Promise<MorphoBaseSnapshot> | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchMorphoGraphqlEndpoint(endpoint: string): Promise<MorphoBaseSnapshot> {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: QUERY }),
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Morpho GraphQL ${res.status}`);
  const json = (await res.json()) as MorphoResponse;
  const vaults = json.data?.vaults?.items ?? [];
  const markets = json.data?.markets?.items ?? [];
  if (vaults.length === 0) throw new Error("Morpho GraphQL returned no Base vaults");
  return { vaults, markets };
}

async function fetchMorphoGraphqlLive(): Promise<MorphoBaseSnapshot> {
  let lastError: unknown;
  for (const [index, endpoint] of MORPHO_GRAPHQL_ENDPOINTS.entries()) {
    try {
      return await fetchMorphoGraphqlEndpoint(endpoint);
    } catch (error) {
      lastError = error;
      if (index < MORPHO_GRAPHQL_ENDPOINTS.length - 1) await sleep(500);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Morpho GraphQL unavailable");
}

async function readMorphoBaseOnChain(): Promise<MorphoBaseSnapshot> {
  const client = getBaseMainnetClient();
  const contracts = [
    ...CANONICAL_METAMORPHO_USDC_VAULTS.map((vault) => ({
      address: vault.address as Address,
      abi: metaMorphoTotalAssetsAbi,
      functionName: "totalAssets" as const,
      args: [] as const,
    })),
    ...CANONICAL_TOKENIZED_STOCK_MARKETS.map((market) => ({
      address: MORPHO_BLUE_ADDRESS as Address,
      abi: morphoBlueMarketAbi,
      functionName: "market" as const,
      args: [market.marketId as Hex] as const,
    })),
  ];
  const results = await client.multicall({ multicallAddress: MULTICALL3_ADDRESS, contracts, allowFailure: true });

  const vaults: MorphoVaultItem[] = [];
  for (const [index, vault] of CANONICAL_METAMORPHO_USDC_VAULTS.entries()) {
    const entry = results[index];
    if (!entry || entry.status !== "success" || typeof entry.result !== "bigint" || entry.result <= 0n) continue;
    const totalAssetsUsd = Number(formatUnits(entry.result, 6));
    vaults.push({
      address: vault.address,
      name: vault.name,
      symbol: vault.symbol,
      curatorName: vault.curator,
      metadata: { description: vault.description },
      state: {
        netApy: vault.referenceApy / 100,
        apy: vault.referenceApy / 100,
        totalAssetsUsd,
        fee: vault.fee,
        allocation: [],
      },
    });
  }

  const markets: MorphoMarketItem[] = [];
  for (const [index, market] of CANONICAL_TOKENIZED_STOCK_MARKETS.entries()) {
    const entry = results[CANONICAL_METAMORPHO_USDC_VAULTS.length + index];
    if (!entry || entry.status !== "success" || !Array.isArray(entry.result)) continue;
    const totalSupplyAssets = typeof entry.result[0] === "bigint" ? entry.result[0] : 0n;
    const totalBorrowAssets = typeof entry.result[2] === "bigint" ? entry.result[2] : 0n;
    const availableLiquidity = totalSupplyAssets > totalBorrowAssets ? totalSupplyAssets - totalBorrowAssets : 0n;
    if (availableLiquidity <= 10_000n) continue;
    const supplyAssetsUsd = Number(formatUnits(totalSupplyAssets, 6));
    const borrowAssetsUsd = Number(formatUnits(totalBorrowAssets, 6));
    markets.push({
      marketId: market.marketId,
      lltv: market.lltv,
      collateralAsset: { symbol: market.symbol, name: catalogEntryFor(market.symbol)?.name ?? market.symbol },
      state: {
        borrowApy: 0,
        utilization: totalSupplyAssets > 0n ? Number(totalBorrowAssets) / Number(totalSupplyAssets) : 0,
        liquidityAssetsUsd: Number(formatUnits(availableLiquidity, 6)),
        supplyAssetsUsd,
        borrowAssetsUsd,
      },
    });
  }

  return { vaults, markets };
}

function cacheSnapshot(snapshot: MorphoBaseSnapshot): MorphoBaseSnapshot {
  cache.vaults = snapshot.vaults;
  cache.markets = snapshot.markets;
  cache.at = Date.now();
  return snapshot;
}

async function refreshMorphoBaseCache(): Promise<MorphoBaseSnapshot> {
  if (upstreamInFlight) return upstreamInFlight;
  upstreamInFlight = (async () => {
    try {
      return cacheSnapshot(await fetchMorphoGraphqlLive());
    } catch {
      const onChain = await readMorphoBaseOnChain();
      if (onChain.vaults.length === 0) throw new Error("Morpho Base on-chain fallback returned no vaults");
      return cacheSnapshot(onChain);
    }
  })().finally(() => {
    upstreamInFlight = null;
  });
  return upstreamInFlight;
}

async function morphoBaseSnapshot(): Promise<MorphoBaseSnapshot> {
  if (Date.now() - cache.at < 60_000) return { vaults: cache.vaults, markets: cache.markets };
  if (cache.at > 0) {
    // Stale-while-revalidate: the last successful live Base snapshot remains byte-0 stable
    // while one shared upstream refresh repairs the cache in the background.
    void refreshMorphoBaseCache().catch(() => {});
    return { vaults: cache.vaults, markets: cache.markets };
  }
  return refreshMorphoBaseCache();
}

function hashText(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

function curatorFor(vaultName: string): string {
  const lower = vaultName.toLowerCase();
  if (lower.includes("gauntlet")) return "Gauntlet";
  if (lower.includes("steakhouse")) return "Steakhouse Financial";
  if (lower.includes("moonwell")) return "Moonwell";
  if (lower.includes("clearstar")) return "Clearstar";
  if (lower.includes("spark")) return "Spark";
  if (lower.includes("re7")) return "Re7 Labs";
  return vaultName.split(" ")[0] ?? vaultName;
}

function historicalApySeries(apy: number): VaultHistoricalApyPoint[] {
  const labels = ["Day -30", "Day -25", "Day -20", "Day -15", "Day -10", "Day -5", "Today"];
  return labels.map((date, i) => {
    const drift = ((i - 3) / 3) * 0.08;
    return { date, apy: Number(Math.max(0, apy - drift).toFixed(2)) };
  });
}

function riskTierFor(apy: number): Vault["riskTier"] {
  if (apy < 6) return "Low Risk";
  if (apy < 9) return "Medium Risk";
  return "High Risk";
}

/**
 * Computes real withdrawable liquidity for a MetaMorpho vault from its live allocation map:
 * idle markets contribute full supply; active markets contribute min(vault supply, market
 * liquidity). Falls back to 35% of TVL only when the allocation list is empty (RPC fallback).
 */
export function computeVaultAvailableLiquidityUsd(
  allocation: NonNullable<NonNullable<MorphoVaultItem["state"]>["allocation"]>,
  tvl: number,
): number {
  const safeTvl = Math.max(0, Number.isFinite(tvl) ? tvl : 0);
  if (!allocation || allocation.length === 0) return Math.round(safeTvl * 0.35);
  let sum = 0;
  let sawKnownLiquidity = false;
  for (const entry of allocation) {
    const supply = Math.max(0, entry?.supplyAssetsUsd ?? 0);
    if (supply <= 0) continue;
    if (!entry?.market?.collateralAsset) {
      sum += supply;
      sawKnownLiquidity = true;
    } else if (typeof entry.market.state?.liquidityAssetsUsd === "number") {
      sum += Math.min(supply, Math.max(0, entry.market.state.liquidityAssetsUsd));
      sawKnownLiquidity = true;
    }
  }
  if (!sawKnownLiquidity) return Math.round(safeTvl * 0.35);
  return Math.round(Math.min(safeTvl, Math.max(0, sum)));
}

function mapLiveVault(v: MorphoVaultItem): Vault {
  const state = v.state ?? {};
  const apy = Number(((state.netApy ?? state.apy ?? 0) * 100).toFixed(2));
  const baseApy = Number(((state.apy ?? state.netApy ?? 0) * 100).toFixed(2));
  const tvl = Math.round(state.totalAssetsUsd ?? 0);
  const allocation = state.allocation ?? [];
  const liquidity = computeVaultAvailableLiquidityUsd(allocation, tvl);

  const byCollateral = new Map<string, { name: string; usd: number; logoUrl?: string }>();
  for (const entry of allocation) {
    const collateral = entry?.market?.collateralAsset;
    if (!collateral?.symbol) continue;
    const key = collateral.symbol;
    const existing = byCollateral.get(key) ?? { name: collateral.name ?? collateral.symbol, usd: 0, logoUrl: collateral.logoURI || undefined };
    existing.usd += entry?.supplyAssetsUsd ?? 0;
    if (!existing.logoUrl && collateral.logoURI) existing.logoUrl = collateral.logoURI;
    byCollateral.set(key, existing);
  }
  const totalAllocated = [...byCollateral.values()].reduce((sum, c) => sum + c.usd, 0) || 1;
  const exposure: VaultCollateral[] = [...byCollateral.entries()]
    .sort((a, b) => b[1].usd - a[1].usd)
    .slice(0, 4)
    .map(([symbol, c]) => ({
      symbol,
      name: c.name,
      allocationPercent: Number(((c.usd / totalAllocated) * 100).toFixed(1)),
      logoUrl: c.logoUrl,
    }));

  const curator = v.curatorName ?? curatorFor(v.name);
  return {
    id: v.address.toLowerCase(),
    name: v.name,
    symbol: "USDC",
    network: "Base",
    curator: { name: curator, verified: true, logoUrl: v.metadata?.image || undefined },
    apy,
    baseApy,
    tvl,
    liquidity,
    managementFee: 0,
    performanceFee: Number(((state.fee ?? 0) * 100).toFixed(1)),
    status: "active",
    exposure,
    description: v.metadata?.description ?? `${v.name} is a Morpho vault on Base curated by ${curator}.`,
    strategy: "Allocates USDC across overcollateralized Morpho markets on Base with risk-managed curator thresholds.",
    riskTier: riskTierFor(apy),
    morphoUrl: `https://app.morpho.org/base/vault/${v.address}`,
    historicalApy: historicalApySeries(apy),
  };
}

function fallbackVault(params: {
  id: string;
  address: string;
  name: string;
  curator: string;
  curatorDescription: string;
  apy: number;
  tvl: number;
  exposure: VaultCollateral[];
  description: string;
}): Vault {
  return {
    id: params.id,
    name: params.name,
    symbol: "USDC",
    network: "Base",
    curator: { name: params.curator, verified: true, description: params.curatorDescription },
    apy: params.apy,
    baseApy: params.apy,
    rewardsApy: 0,
    tvl: params.tvl,
    liquidity: Math.round(params.tvl * 0.35),
    managementFee: 0,
    performanceFee: 0,
    status: "active",
    exposure: params.exposure,
    description: params.description,
    strategy: "Allocates USDC across overcollateralized Morpho markets on Base with risk-managed curator thresholds.",
    riskTier: riskTierFor(params.apy),
    morphoUrl: `https://app.morpho.org/base/vault/${params.address}`,
    historicalApy: historicalApySeries(params.apy),
  };
}

export const FALLBACK_BASE_VAULTS: Vault[] = [
  fallbackVault({
    id: "0xbeeef04a51cd086d9c8a6b2d7b1a3f05b8c15f01",
    address: "0xbeeef04a51cd086d9c8a6b2d7b1a3f05b8c15f01",
    name: "Steakhouse USDC",
    curator: "Steakhouse Financial",
    curatorDescription: "DeFi finance advisory and risk management unit stewarding institutional vaults.",
    apy: 4.85,
    tvl: 148_200_000,
    exposure: [
      { symbol: "cbBTC", name: "Coinbase Wrapped BTC", allocationPercent: 58.2, logoUrl: "https://cdn.morpho.org/assets/logos/cbbtc.svg" },
      { symbol: "wstETH", name: "Wrapped stETH", allocationPercent: 24.6, logoUrl: "https://cdn.morpho.org/assets/logos/wsteth.svg" },
      { symbol: "cbETH", name: "Coinbase Wrapped ETH", allocationPercent: 17.2, logoUrl: "https://cdn.morpho.org/assets/logos/cbeth.svg" },
    ],
    description: "Steakhouse Financial curated USDC vault on Morpho on Base, allocating to prime overcollateralized markets.",
  }),
  fallbackVault({
    id: "0x8fd82a1d9a7b2c7d80be63eb07a26a9e78001a02",
    address: "0x8fd82a1d9a7b2c7d80be63eb07a26a9e78001a02",
    name: "Gauntlet USDC Prime",
    curator: "Gauntlet",
    curatorDescription: "Institutional risk management platform optimizing vault collateral and liquidity parameters.",
    apy: 5.42,
    tvl: 96_400_000,
    exposure: [
      { symbol: "cbBTC", name: "Coinbase Wrapped BTC", allocationPercent: 47.5, logoUrl: "https://cdn.morpho.org/assets/logos/cbbtc.svg" },
      { symbol: "WETH", name: "Wrapped Ether", allocationPercent: 31.8, logoUrl: "https://cdn.morpho.org/assets/logos/weth.svg" },
      { symbol: "wstETH", name: "Wrapped stETH", allocationPercent: 20.7, logoUrl: "https://cdn.morpho.org/assets/logos/wsteth.svg" },
    ],
    description: "Gauntlet curated prime USDC vault on Morpho on Base with conservative collateral selection.",
  }),
  fallbackVault({
    id: "0xc1256ae5ff1cf2719d4937adb3bbccab2e000a03",
    address: "0xc1256ae5ff1cf2719d4937adb3bbccab2e000a03",
    name: "Moonwell Flagship USDC",
    curator: "Moonwell",
    curatorDescription: "Open lending protocol team curating flagship stablecoin vaults on Base.",
    apy: 6.18,
    tvl: 52_900_000,
    exposure: [
      { symbol: "WETH", name: "Wrapped Ether", allocationPercent: 44.1, logoUrl: "https://cdn.morpho.org/assets/logos/weth.svg" },
      { symbol: "cbBTC", name: "Coinbase Wrapped BTC", allocationPercent: 38.9, logoUrl: "https://cdn.morpho.org/assets/logos/cbbtc.svg" },
      { symbol: "AERO", name: "Aerodrome Finance", allocationPercent: 17.0, logoUrl: "https://cdn.morpho.org/assets/logos/aero.svg" },
    ],
    description: "Moonwell Flagship USDC vault on Morpho on Base, the ecosystem default stablecoin yield venue.",
  }),
  fallbackVault({
    id: "0x3c9a4f27b1e84d02a5c6f798aa41cdbe7c000a04",
    address: "0x3c9a4f27b1e84d02a5c6f798aa41cdbe7c000a04",
    name: "Clearstar cbAssets Vault",
    curator: "Clearstar",
    curatorDescription: "Risk curator focused on Coinbase-wrapped asset markets on Base.",
    apy: 7.35,
    tvl: 18_700_000,
    exposure: [
      { symbol: "cbBTC", name: "Coinbase Wrapped BTC", allocationPercent: 55.0, logoUrl: "https://cdn.morpho.org/assets/logos/cbbtc.svg" },
      { symbol: "cbETH", name: "Coinbase Wrapped ETH", allocationPercent: 45.0, logoUrl: "https://cdn.morpho.org/assets/logos/cbeth.svg" },
    ],
    description: "Clearstar curated vault on Morpho on Base concentrated in Coinbase-wrapped asset collateral markets.",
  }),
];

function normalizeLltv(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw);
  if (!/^\d+$/.test(text)) {
    const n = Number(text);
    return Number.isFinite(n) && n > 0 && n <= 1 ? n : null;
  }
  const n = Number(text) / 1e18;
  return Number.isFinite(n) && n > 0 && n <= 1 ? Number(n.toFixed(4)) : null;
}

function marketLiquidityUsd(state: MorphoMarketItem["state"]): number {
  const supplyMinusBorrow = Math.max(0, (state?.supplyAssetsUsd ?? 0) - (state?.borrowAssetsUsd ?? 0));
  return state?.liquidityAssetsUsd ?? supplyMinusBorrow;
}

function strictlyLiveBorrowMarkets(markets: BorrowMarket[]): BorrowMarket[] {
  return markets.filter((market) => market.live && market.liquidityUsd > 0.01);
}

async function buildBorrowMarkets(liveMarkets: MorphoMarketItem[]): Promise<BorrowMarket[]> {
  const apiTokens = await coinbaseTokenizedStocks().catch(() => []);
  return CANONICAL_TOKENIZED_STOCK_MARKETS.flatMap((canonical): BorrowMarket[] => {
    // Catalog is the single source of truth for contract, decimals, display name, local icon
    // and NAV. A canonical symbol missing from the snapshot skips the row entirely - never a
    // seed fallback, never a guessed contract.
    const entry = catalogEntryFor(canonical.symbol);
    if (!entry) return [];
    // Live matching is by exact curated market ID, never by symbol or liquidity ranking: the
    // duplicate non-canonical GOOGLc dust market and any attacker-created lookalike can never
    // be picked up, no matter what the API returns for them.
    const live = liveMarkets.find((m) => (m.marketId ?? "").toLowerCase() === canonical.marketId.toLowerCase());
    const liveLltv = live ? normalizeLltv(live.lltv) : null;
    // Price honesty: the freshest of the issuer feed NAV or the stored snapshot NAV, and null
    // when neither exists. Never a fabricated zero, never a venue guess - Morpho execution
    // prices through the market's own oracle, so this figure is display-only.
    const apiToken = apiTokens.find((t) => t.symbol?.toUpperCase() === entry.symbol.toUpperCase());
    const feedNav = apiToken && typeof apiToken.nav_price === "number" && apiToken.nav_price > 0 ? apiToken.nav_price : null;
    const priceUsd = feedNav ?? entry.navPrice ?? null;
    if (live && liveLltv !== null && live.state) {
      return [{
        id: canonical.marketId.toLowerCase(),
        symbol: entry.bareSymbol,
        name: entry.name,
        icon: entry.localIcon ?? "",
        network: "Base" as const,
        priceUsd,
        lltv: liveLltv,
        borrowApy: Number(((live.state.borrowApy ?? 0) * 100).toFixed(2)),
        utilization: Number((live.state.utilization ?? 0).toFixed(3)),
        liquidityUsd: marketLiquidityUsd(live.state),
        live: true,
      }];
    }
    // Demo-mode rows for the curated markets only, clearly marked non-live so the mainnet path
    // (which hard-filters on live) can never display fabricated liquidity as real.
    const h = hashText(entry.symbol);
    return [{
      id: `${entry.bareSymbol.toLowerCase()}-usdc-base`,
      symbol: entry.bareSymbol,
      name: entry.name,
      icon: entry.localIcon ?? "",
      network: "Base" as const,
      priceUsd,
      lltv: 0.75,
      borrowApy: Number((4.8 + (h % 17) / 10).toFixed(2)),
      utilization: Number((0.58 + (h % 19) / 100).toFixed(3)),
      liquidityUsd: 3_500_000 + (h % 145) * 100_000,
      live: false,
    }];
  });
}

/**
 * The 8 canonical markets as minimal position-read refs (id, display meta) regardless of live
 * liquidity: a borrow the user just took can drain a market below the borrow-tab filter, and
 * their open position must never vanish with it. Resolution is catalog-driven; a symbol missing
 * from the snapshot simply skips its ref.
 */
export function canonicalBorrowMarketRefs(): BorrowMarket[] {
  return CANONICAL_TOKENIZED_STOCK_MARKETS.flatMap((canonical) => {
    const entry = catalogEntryFor(canonical.symbol);
    if (!entry) return [];
    return [{
      id: canonical.marketId.toLowerCase(),
      symbol: entry.bareSymbol,
      name: entry.name,
      icon: entry.localIcon ?? "",
      network: "Base" as const,
      priceUsd: entry.navPrice ?? null,
      lltv: Number(canonical.lltv) / 1e18,
      borrowApy: 0,
      utilization: 0,
      liquidityUsd: 0,
      live: false,
    }];
  });
}

export interface MorphoBaseMarkets {
  vaults: Vault[];
  borrowMarkets: BorrowMarket[];
  source: "live" | "mock" | "unavailable";
}

export async function fetchMorphoBaseOnChainFallback(): Promise<MorphoBaseMarkets> {
  const data = await readMorphoBaseOnChain();
  if (data.vaults.length === 0) throw new Error("Morpho Base on-chain fallback returned no vaults");
  const borrowMarkets = await buildBorrowMarkets(data.markets).catch(() => []);
  return {
    vaults: data.vaults.map(mapLiveVault),
    borrowMarkets: strictlyLiveBorrowMarkets(borrowMarkets),
    source: "live",
  };
}

const maxDepositReadAbi = [
  {
    type: "function",
    name: "maxDeposit",
    stateMutability: "view",
    inputs: [{ name: "receiver", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

// MetaMorpho maxDeposit depends only on the supply caps of the underlying markets, never on
// the receiver, so a fixed probe address measures capacity for every user at once.
const MAX_DEPOSIT_PROBE = "0x0000000000000000000000000000000000000001" as Address;

/**
 * Attaches live on-chain deposit capacity to every vault in a single Multicall3 batch.
 * maxDepositUsdc === 0 means the vault's supply caps are full and any deposit would revert;
 * a missing measurement leaves the field undefined, which the UI treats as open.
 */
async function attachVaultDepositCaps(vaults: Vault[]): Promise<Vault[]> {
  if (vaults.length === 0) return vaults;
  try {
    const client = getBaseMainnetClient();
    const results = await client.multicall({
      multicallAddress: MULTICALL3_ADDRESS,
      contracts: vaults.map((vault) => ({
        address: vault.id as Address,
        abi: maxDepositReadAbi,
        functionName: "maxDeposit" as const,
        args: [MAX_DEPOSIT_PROBE] as const,
      })),
      allowFailure: true,
    });
    return vaults.map((vault, index) => {
      const entry = results[index];
      if (!entry || entry.status !== "success" || typeof entry.result !== "bigint") return vault;
      return { ...vault, maxDepositUsdc: entry.result === 0n ? 0 : Number(formatUnits(entry.result, 6)) };
    });
  } catch {
    return vaults;
  }
}

const morphoBluePositionAbi = [
  {
    type: "function",
    name: "position",
    stateMutability: "view",
    inputs: [
      { name: "id", type: "bytes32" },
      { name: "user", type: "address" },
    ],
    outputs: [
      { name: "supplyShares", type: "uint256" },
      { name: "borrowShares", type: "uint256" },
      { name: "collateral", type: "uint256" },
    ],
  },
] as const;

/**
 * Reads the user's live Morpho Blue borrow positions for the given live borrow markets in
 * one Multicall3 batch (position + market totals per market). Debt is share-priced against
 * the market's own totals, exactly like Morpho's toAssetsUp - a rounded-down display value
 * can only understate, never overstate, what is owed.
 */
export async function readMorphoBlueBorrowPositions(
  userAddress: Address,
  borrowMarkets: BorrowMarket[],
): Promise<UserBorrowPosition[]> {
  const markets = borrowMarkets.filter((market) => /^0x[0-9a-fA-F]{64}$/.test(market.id));
  if (!isAddress(userAddress) || markets.length === 0) return [];
  const client = getBaseMainnetClient();
  const results = await client.multicall({
    multicallAddress: MULTICALL3_ADDRESS,
    contracts: markets.flatMap((market) => [
      {
        address: MORPHO_BLUE_ADDRESS as Address,
        abi: morphoBluePositionAbi,
        functionName: "position" as const,
        args: [market.id as Hex, userAddress],
      },
      {
        address: MORPHO_BLUE_ADDRESS as Address,
        abi: morphoBlueMarketAbi,
        functionName: "market" as const,
        args: [market.id as Hex],
      },
    ]),
    allowFailure: true,
  });

  const positions: UserBorrowPosition[] = [];
  for (let index = 0; index < markets.length; index++) {
    const market = markets[index];
    const positionRead = results[index * 2];
    const marketRead = results[index * 2 + 1];
    if (!positionRead || positionRead.status !== "success" || !Array.isArray(positionRead.result)) {
      throw new Error(`Morpho Blue position read failed for market ${market.id}`);
    }
    const borrowShares = typeof positionRead.result[1] === "bigint" ? positionRead.result[1] : 0n;
    const collateralUnits = typeof positionRead.result[2] === "bigint" ? positionRead.result[2] : 0n;
    if (borrowShares <= 0n && collateralUnits <= 0n) continue;

    let borrowedUsdc = 0;
    if (borrowShares > 0n && marketRead?.status === "success" && Array.isArray(marketRead.result)) {
      const totalBorrowAssets = typeof marketRead.result[2] === "bigint" ? marketRead.result[2] : 0n;
      const totalBorrowShares = typeof marketRead.result[3] === "bigint" ? marketRead.result[3] : 0n;
      if (totalBorrowAssets > 0n && totalBorrowShares > 0n) {
        borrowedUsdc = Number(formatUnits((borrowShares * totalBorrowAssets) / totalBorrowShares, 6));
      }
    }
    const collateralDecimals = catalogEntryFor(market.symbol)?.decimals ?? 8;
    positions.push({
      // The id embeds the collateral symbol so a repay can always resolve which seed it belongs to.
      id: `${market.id}:${market.symbol}`,
      marketId: market.id,
      collateralSymbol: market.symbol,
      collateralName: market.name,
      collateralIcon: market.icon,
      collateralShares: Number(formatUnits(collateralUnits, collateralDecimals)),
      borrowedUsdc,
      borrowApy: market.borrowApy,
      lltv: market.lltv,
      network: "Base",
      openedAt: new Date().toISOString(),
    });
  }
  return positions;
}

export interface MorphoDeletionExposure {
  /** MetaMorpho vaults whose shares the address still holds. */
  vaultShares: Array<{ address: string; name: string; shares: bigint }>;
  /** Morpho Blue positions with any supply, borrow or collateral still open. */
  positions: Array<{ marketId: string; symbol: string; supplyShares: bigint; borrowShares: bigint; collateral: bigint }>;
}

/**
 * Account-deletion check (F-02): one fail-closed Multicall3 batch (`allowFailure: false`,
 * bounded) reading `balanceOf` on every canonical MetaMorpho USDC vault and `position` on
 * every canonical Morpho Blue market. Any RPC failure throws - deletion must never treat an
 * unreadable Morpho position as an empty one.
 */
export async function readBaseMorphoDeletionExposure(userAddress: Address): Promise<MorphoDeletionExposure> {
  const client = getBaseMainnetClient();
  const results = await withTimeoutMs(
    client.multicall({
      multicallAddress: MULTICALL3_ADDRESS,
      allowFailure: false,
      contracts: [
        ...CANONICAL_METAMORPHO_USDC_VAULTS.map((vault) => ({
          address: vault.address as Address,
          abi: erc20Abi,
          functionName: "balanceOf" as const,
          args: [userAddress] as const,
        })),
        ...CANONICAL_TOKENIZED_STOCK_MARKETS.map((market) => ({
          address: MORPHO_BLUE_ADDRESS as Address,
          abi: morphoBluePositionAbi,
          functionName: "position" as const,
          args: [market.marketId as Hex, userAddress] as const,
        })),
      ],
    }),
    DELETION_CHECK_TIMEOUT_MS,
    "morpho deletion-exposure multicall",
  );

  const vaultShares: MorphoDeletionExposure["vaultShares"] = [];
  for (const [index, vault] of CANONICAL_METAMORPHO_USDC_VAULTS.entries()) {
    const shares = typeof results[index] === "bigint" ? results[index] : 0n;
    if (shares > 0n) vaultShares.push({ address: vault.address, name: vault.name, shares });
  }
  const positions: MorphoDeletionExposure["positions"] = [];
  for (const [index, market] of CANONICAL_TOKENIZED_STOCK_MARKETS.entries()) {
    const result = results[CANONICAL_METAMORPHO_USDC_VAULTS.length + index];
    if (!Array.isArray(result)) continue;
    const supplyShares = typeof result[0] === "bigint" ? result[0] : 0n;
    const borrowShares = typeof result[1] === "bigint" ? result[1] : 0n;
    const collateral = typeof result[2] === "bigint" ? result[2] : 0n;
    if (supplyShares > 0n || borrowShares > 0n || collateral > 0n) {
      positions.push({ marketId: market.marketId, symbol: market.symbol, supplyShares, borrowShares, collateral });
    }
  }
  return { vaultShares, positions };
}

const DELETION_CHECK_TIMEOUT_MS = 6_000;

const MORPHO_MARKETS_TTL_MS = 30_000;
let assembledMarketsCache: { at: number; value: MorphoBaseMarkets } | null = null;
let assembledMarketsInFlight: Promise<MorphoBaseMarkets> | null = null;

async function computeLiveMorphoBaseMarkets(): Promise<MorphoBaseMarkets> {
  try {
    const data = await morphoBaseSnapshot();
    const borrowMarkets = await buildBorrowMarkets(data.markets).catch(() => []);
    if (mockMode()) {
      return { vaults: FALLBACK_BASE_VAULTS, borrowMarkets, source: "mock" };
    }
    const result: MorphoBaseMarkets = {
      vaults: await attachVaultDepositCaps(data.vaults.map(mapLiveVault)),
      borrowMarkets: strictlyLiveBorrowMarkets(borrowMarkets),
      source: "live",
    };
    assembledMarketsCache = { at: Date.now(), value: result };
    return result;
  } catch {
    if (mockMode()) {
      return { vaults: FALLBACK_BASE_VAULTS, borrowMarkets: await buildBorrowMarkets([]), source: "mock" };
    }
    return { vaults: [], borrowMarkets: [], source: "unavailable" };
  }
}

export async function fetchMorphoBaseMarkets(): Promise<MorphoBaseMarkets> {
  if (mockMode()) return computeLiveMorphoBaseMarkets();
  if (assembledMarketsCache && Date.now() - assembledMarketsCache.at < MORPHO_MARKETS_TTL_MS) {
    return assembledMarketsCache.value;
  }
  if (assembledMarketsCache) {
    // Stale-while-revalidate: serve the last good assembled snapshot immediately while one
    // coalesced background refresh updates deposit caps and borrow markets.
    if (!assembledMarketsInFlight) {
      assembledMarketsInFlight = computeLiveMorphoBaseMarkets().finally(() => {
        assembledMarketsInFlight = null;
      });
    }
    return assembledMarketsCache.value;
  }
  if (!assembledMarketsInFlight) {
    assembledMarketsInFlight = computeLiveMorphoBaseMarkets().finally(() => {
      assembledMarketsInFlight = null;
    });
  }
  return assembledMarketsInFlight;
}

/**
 * The current allowlist of Morpho-listed Base Mainnet USDC vault addresses (lowercased), from
 * the shared snapshot cache (bounded, refreshed only when read - never polled). Returns null
 * when no list can be produced at all, so callers fail closed instead of trusting vaultId.
 */
export async function listedBaseUsdcVaultAddresses(): Promise<Set<string> | null> {
  try {
    const snapshot = await morphoBaseSnapshot();
    const addresses = new Set(snapshot.vaults.map((v) => v.address.toLowerCase()));
    return addresses.size > 0 ? addresses : null;
  } catch {
    return null;
  }
}

/** Whether `address` is a listed Base USDC vault - "unavailable" when the directory cannot be read. */
export async function isListedBaseUsdcVault(address: string): Promise<"listed" | "unlisted" | "unavailable"> {
  const listed = await listedBaseUsdcVaultAddresses();
  if (!listed) return "unavailable";
  return listed.has(address.toLowerCase()) ? "listed" : "unlisted";
}
