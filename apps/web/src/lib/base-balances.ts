import { and, eq } from "drizzle-orm";
import { erc20Abi, formatUnits, type Address } from "viem";
import { db } from "@/db/client";
import { wallets } from "@/db/schema";
import { BASE_MAINNET_USDC_ADDRESS } from "@/lib/chain";
import { getBaseMainnetClient, getOrCreateCdpSmartAccount, isCdpConfigured } from "@/lib/cdp";
import { TOKENIZED_STOCK_SEEDS } from "@/lib/tokenized-stocks";

export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;

/** Hard bound on the batched Base RPC read so a hung node can never stall API routes. */
const BASE_MULTICALL_TIMEOUT_MS = 6_000;

/** Bounded race so a hung RPC can never consume the whole serverless invocation budget. */
export function withTimeoutMs<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

export interface BasePortfolioBalances {
  usdc: string;
  usdcNumber: number;
  eth: string;
  ethNumber: number;
  stocks: Record<string, number>;
  fetchedAt: number;
}

/**
 * 100K-user scale invariant: one cold Home load costs exactly ONE Base RPC call for USDC plus
 * all 11 live B20 tokenized stocks, batched through Multicall3. Every consumer (/api/wallet,
 * /api/tokenized-stocks, /api/wallet/stream) shares the same 15-second per-wallet TTL cache and
 * in-flight promise dedupe, so a tab switch or a burst of concurrent requests for the same
 * wallet costs zero additional RPC calls. A failed batch never overwrites a confirmed balance
 * with zero - the last cached answer is served instead.
 */
const PORTFOLIO_TTL_MS = 15_000;

const multicall3EthAbi = [
  {
    type: 'function',
    name: 'getEthBalance',
    stateMutability: 'view',
    inputs: [{ name: 'addr', type: 'address' }],
    outputs: [{ name: 'balance', type: 'uint256' }],
  },
] as const;
const portfolioCache = new Map<string, { at: number; data: BasePortfolioBalances }>();
const portfolioInFlight = new Map<string, Promise<BasePortfolioBalances>>();

async function fetchBasePortfolio(walletAddress: Address): Promise<BasePortfolioBalances> {
  const client = getBaseMainnetClient();
  const liveSeeds = TOKENIZED_STOCK_SEEDS.filter((seed) => seed.contractAddress !== null);
  const contracts = [
    {
      address: BASE_MAINNET_USDC_ADDRESS as Address,
      abi: erc20Abi,
      functionName: "balanceOf" as const,
      args: [walletAddress] as const,
    },
    ...liveSeeds.map((seed) => ({
      address: seed.contractAddress as Address,
      abi: erc20Abi,
      functionName: "balanceOf" as const,
      args: [walletAddress] as const,
    })),
    {
      address: MULTICALL3_ADDRESS as Address,
      abi: multicall3EthAbi,
      functionName: "getEthBalance" as const,
      args: [walletAddress] as const,
    },
  ];
  const results = await withTimeoutMs(
    client.multicall({ multicallAddress: MULTICALL3_ADDRESS, contracts, allowFailure: true }),
    BASE_MULTICALL_TIMEOUT_MS,
    "base portfolio multicall",
  );

  const usdcEntry = results[0];
  if (!usdcEntry || usdcEntry.status !== "success") {
    // A lying zero USDC balance is how the zero-flash regression started: treat a failed USDC
    // leg as a failed batch so the cached answer (or the caller's snapshot/DB fallback) wins.
    throw new Error("multicall usdc balanceOf failed");
  }
  const usdcRaw = usdcEntry.result as bigint;

  const stocks: Record<string, number> = {};
  for (const seed of TOKENIZED_STOCK_SEEDS) {
    if (!seed.contractAddress) {
      stocks[seed.symbol] = 0;
      continue;
    }
    const index = liveSeeds.findIndex((live) => live.symbol === seed.symbol) + 1;
    const entry = results[index];
    if (!entry || entry.status !== "success") {
      stocks[seed.symbol] = 0;
      continue;
    }
    stocks[seed.symbol] = Number(formatUnits(entry.result as bigint, seed.decimals));
  }

  const ethEntry = results[liveSeeds.length + 1];
  // Native ETH only ever funds gas - a failed leg degrades to 0 rather than failing the batch,
  // since hiding a real USDC balance over a gas-token read would be the worse regression.
  const ethRaw = ethEntry && ethEntry.status === "success" ? (ethEntry.result as bigint) : 0n;

  return {
    usdc: formatUnits(usdcRaw, 6),
    usdcNumber: Number(formatUnits(usdcRaw, 6)),
    eth: formatUnits(ethRaw, 18),
    ethNumber: Number(formatUnits(ethRaw, 18)),
    stocks,
    fetchedAt: Date.now(),
  };
}

export async function readBasePortfolioBalances(
  walletAddress: Address,
  opts: { fresh?: boolean } = {},
): Promise<BasePortfolioBalances> {
  const key = walletAddress.toLowerCase();
  if (!opts.fresh) {
    const hit = portfolioCache.get(key);
    if (hit && Date.now() - hit.at < PORTFOLIO_TTL_MS) return hit.data;
  }
  const pending = portfolioInFlight.get(key);
  if (pending) return pending;
  const promise = fetchBasePortfolio(walletAddress)
    .then((data) => {
      portfolioCache.set(key, { at: Date.now(), data });
      return data;
    })
    .catch((error) => {
      const hit = portfolioCache.get(key);
      if (hit) return hit.data;
      throw error;
    })
    .finally(() => {
      portfolioInFlight.delete(key);
    });
  portfolioInFlight.set(key, promise);
  return promise;
}

/** Reads every live tokenized-stock balance for a Base Mainnet wallet (shares the portfolio batch). */
export async function readBaseTokenizedStockBalances(walletAddress: Address): Promise<Record<string, number>> {
  return (await readBasePortfolioBalances(walletAddress)).stocks;
}

export interface CatalogBalanceTarget {
  contractAddress: string;
  symbol: string;
  decimals: number;
}

/** Hard ceiling per multicall batch - the enabled-only set is normally a dozen or two, but a
 *  user who enables half the catalog must still never fan out into per-token RPC calls. */
const CATALOG_BATCH_CHUNK = 100;
const catalogBalanceCache = new Map<string, { at: number; data: Record<string, number> }>();
const catalogBalanceInFlight = new Map<string, Promise<Record<string, number>>>();

/**
 * Drops cached portfolio and catalog balanceOf reads after money moved (swap execution,
 * sends, refunds) so the next read hits the chain instead of a stale TTL snapshot. Scoped to
 * one wallet when an address is given; clears everything when omitted.
 */
export function invalidateBaseBalanceCache(walletAddress?: string): void {
  if (walletAddress) {
    const prefix = walletAddress.toLowerCase();
    portfolioCache.delete(prefix);
    for (const key of catalogBalanceCache.keys()) {
      if (key.startsWith(`${prefix}:`)) catalogBalanceCache.delete(key);
    }
    return;
  }
  portfolioCache.clear();
  catalogBalanceCache.clear();
}

/**
 * One batched Multicall3 balanceOf read for EXACTLY the requested catalog assets - the
 * enabled-only invariant: the portfolio passes strictly the visible set, so hidden assets cost
 * zero RPC and zero node exposure. Raw balanceOf bigint is converted once with the token's own
 * decimals for display; the result is keyed by canonical symbol. Failed legs degrade to 0 for
 * that token only - a single broken precompile read must never blank the whole portfolio.
 */
async function fetchCatalogStockBalances(walletAddress: Address, assets: CatalogBalanceTarget[]): Promise<Record<string, number>> {
  const client = getBaseMainnetClient();
  const out: Record<string, number> = {};
  for (let start = 0; start < assets.length; start += CATALOG_BATCH_CHUNK) {
    const chunk = assets.slice(start, start + CATALOG_BATCH_CHUNK);
    const contracts = chunk.map((asset) => ({
      address: asset.contractAddress as Address,
      abi: erc20Abi,
      functionName: "balanceOf" as const,
      args: [walletAddress] as const,
    }));
    const results = await withTimeoutMs(
      client.multicall({ multicallAddress: MULTICALL3_ADDRESS, contracts, allowFailure: true }),
      BASE_MULTICALL_TIMEOUT_MS,
      "catalog stock balance multicall",
    );
    chunk.forEach((asset, index) => {
      const entry = results[index];
      out[asset.symbol] = entry && entry.status === "success" ? Number(formatUnits(entry.result as bigint, asset.decimals)) : 0;
    });
  }
  return out;
}

/**
 * Cached batched catalog balance read: same 15-second TTL + in-flight dedupe as the core
 * portfolio batch, keyed by wallet AND the exact contract set so different enabled sets never
 * serve each other stale answers. A failed batch falls back to the last cached answer for the
 * same key rather than reporting everything as zero.
 */
export async function readBaseCatalogStockBalances(
  walletAddress: Address,
  assets: CatalogBalanceTarget[],
): Promise<Record<string, number>> {
  if (assets.length === 0) return {};
  const key = `${walletAddress.toLowerCase()}:${assets.map((a) => a.contractAddress.toLowerCase()).sort().join(",")}`;
  const hit = catalogBalanceCache.get(key);
  if (hit && Date.now() - hit.at < PORTFOLIO_TTL_MS) return hit.data;
  const pending = catalogBalanceInFlight.get(key);
  if (pending) return pending;
  const promise = fetchCatalogStockBalances(walletAddress, assets)
    .then((data) => {
      catalogBalanceCache.set(key, { at: Date.now(), data });
      return data;
    })
    .catch((error) => {
      const cached = catalogBalanceCache.get(key);
      if (cached) return cached.data;
      throw error;
    })
    .finally(() => {
      catalogBalanceInFlight.delete(key);
    });
  catalogBalanceInFlight.set(key, promise);
  return promise;
}

/** Reads the wallet's Base Mainnet USDC balance as a decimal number (shares the portfolio batch). */
export async function readBaseUsdcBalance(walletAddress: Address): Promise<number> {
  return (await readBasePortfolioBalances(walletAddress)).usdcNumber;
}

/** Reads the wallet's native ETH balance as a decimal number (shares the portfolio batch - zero extra RPC). */
export async function readBaseEthBalance(walletAddress: Address): Promise<number> {
  return (await readBasePortfolioBalances(walletAddress)).ethNumber;
}

/**
 * Incoming-token discovery for the future explicit "Detect tokens" action: batches balanceOf
 * across the supplied catalog set (typically every positive-supply B20 asset) in chunked
 * Multicall3 calls and returns ONLY the contracts with a non-zero balance. Deliberately not
 * wired into Home or Manage Assets - discovery is a heavyweight scan the user triggers
 * explicitly, never a silent cost on every page load.
 */
export async function detectBaseTokenHoldings(
  walletAddress: Address,
  assets: CatalogBalanceTarget[],
): Promise<CatalogBalanceTarget[]> {
  const balances = await readBaseCatalogStockBalances(walletAddress, assets);
  return assets.filter((asset) => (balances[asset.symbol] ?? 0) > 0);
}

/**
 * The address the user's Base Mainnet assets live at: the stored wallet row when one exists,
 * otherwise (when CDP is configured) their deterministic CDP Smart Account.
 */
export async function resolveUserBaseAddress(userId: string): Promise<Address | null> {
  const database = db();
  if (database) {
    const rows = await database
      .select({ address: wallets.address })
      .from(wallets)
      .where(and(eq(wallets.userId, userId), eq(wallets.networkMode, "mainnet")))
      .limit(1)
      .catch(() => []);
    const stored = rows[0]?.address;
    if (stored) return stored as Address;
  }
  if (isCdpConfigured()) {
    const { smartAccountAddress } = await getOrCreateCdpSmartAccount(userId);
    return smartAccountAddress;
  }
  return null;
}
