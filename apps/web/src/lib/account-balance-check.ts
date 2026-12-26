import { and, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { erc20Abi, formatUnits, isAddress, type Address } from "viem";
import { db } from "@/db/client";
import { payments, wallets } from "@/db/schema";
import { MULTICALL3_ADDRESS, withTimeoutMs } from "@/lib/base-balances";
import {
  cctpChainsForMode,
  circleBlockchainForCctp,
  readChainBalances,
} from "@/lib/cctp";
import { getBaseMainnetClient } from "@/lib/cdp";
import { BASE_MAINNET_USDC_ADDRESS } from "@/lib/chain";
import { listUserCircleWallets } from "@/lib/circle";
import {
  buildUserGatewayBalanceSources,
  fetchGatewayBalances,
} from "@/lib/gateway";
import { readBaseMorphoDeletionExposure } from "@/lib/morpho-base";
import { NETWORK_MODES, type NetworkMode } from "@/lib/network-mode";
import { envelopeUnitPriceUsd } from "@/lib/spend-pricing";
import { getTokenizedStockCatalog } from "@/lib/tokenized-stock-catalog-server";

export const MAX_ACCOUNT_DELETE_BALANCE_USDC = 1;

export interface AccountBalanceItem {
  id: string;
  label: string;
  icon: string;
  usdc: number;
}

export interface AccountDeleteBalanceCheck {
  totalUsdc: number;
  maxAllowedUsdc: number;
  canDelete: boolean;
  hasActiveEscrow: boolean;
  /** MetaMorpho vault shares or open Morpho Blue positions still held on Base. */
  hasActiveMorpho: boolean;
  /** Held assets whose value could not be priced at all - blocks deletion on its own. */
  hasUnpricedAssets: boolean;
  items: AccountBalanceItem[];
}

export class BalanceVerificationUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BalanceVerificationUnavailableError";
  }
}

/**
 * Checks live on-chain USDC balances across all supported Fazer chains, Circle Gateway,
 * and active/pending/held social escrow payments before allowing permanent account deletion.
 * Fails closed whenever any balance RPC or Gateway check is unavailable.
 */
interface ModeBalanceCheck {
  items: AccountBalanceItem[];
  activePayments: Array<{ amountUnits: bigint }>;
  /** Lowercased Base addresses whose USDC the Circle chain scan already counted. */
  checkedBaseAddresses: string[];
}

async function checkAccountBalanceMode(
  database: ReturnType<typeof db>,
  userId: string,
  mode: NetworkMode,
): Promise<ModeBalanceCheck> {
  let chainWallets: Record<string, { id: string; address: `0x${string}` }>;
  try {
    chainWallets = await listUserCircleWallets(userId, undefined, {
      allowLegacySca: true,
      networkMode: mode,
    });
  } catch (err) {
    throw new BalanceVerificationUnavailableError(
      `Failed to list Circle wallets: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const chains = cctpChainsForMode(mode);
  const arcBlockchain = circleBlockchainForCctp("arc", mode);
  const solanaBlockchain = circleBlockchainForCctp("solana", mode);
  const depositor =
    chainWallets[arcBlockchain]?.address ??
    Object.entries(chainWallets).find(([blockchain]) => blockchain !== solanaBlockchain)?.[1]?.address;

  const checkedBaseAddresses: string[] = [];
  const chainResults = await Promise.all(
    Object.values(chains).map(async (cfg) => {
      const blockchain = circleBlockchainForCctp(cfg.id, mode);
      const addr = cfg.isSolana
        ? chainWallets[blockchain]?.address
        : chainWallets[blockchain]?.address || depositor;
      if (!addr) {
        return { id: `${mode}:${cfg.id}`, label: cfg.name, icon: cfg.icon, usdc: 0 };
      }
      if (cfg.id === "base") checkedBaseAddresses.push(addr.toLowerCase());
      let bal: { usdc: number; gas: number };
      try {
        bal = await readChainBalances(cfg.id, addr, mode);
      } catch (err) {
        throw new BalanceVerificationUnavailableError(
          `Failed to read ${cfg.name} balance: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return {
        id: `${mode}:${cfg.id}`,
        label: cfg.name,
        icon: cfg.icon,
        usdc: Number.isFinite(bal.usdc) ? bal.usdc : 0,
      };
    }),
  );

  const gatewayResult = await (async () => {
    if (!depositor) {
      return { totalAvailableUsdc: 0 };
    }
    try {
      return await fetchGatewayBalances({
        depositor,
        sources: buildUserGatewayBalanceSources(depositor, chainWallets, mode),
        token: "USDC",
        networkMode: mode,
      });
    } catch (err) {
      throw new BalanceVerificationUnavailableError(
        `Failed to check Circle Gateway balance: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  })();

  const activePayments = await database
    .select({ amountUnits: payments.amountUnits })
    .from(payments)
    .where(
      and(
        eq(payments.senderUserId, userId),
        eq(payments.networkMode, mode),
        or(
          inArray(payments.status, ["pending", "held"]),
          and(
            eq(payments.status, "claimed"),
            isNotNull(payments.claimChain),
            ne(payments.claimChain, "arc"),
            isNull(payments.claimBridgeTxHash),
          ),
        ),
      ),
    );

  const items: AccountBalanceItem[] = chainResults
    .filter((item) => item.usdc > 0.000001)
    .sort((a, b) => b.usdc - a.usdc);

  if (gatewayResult.totalAvailableUsdc > 0.000001) {
    items.push({
      id: `${mode}:gateway`,
      label: "Circle Gateway Unified Balance",
      icon: "/brand/usdc-token.svg",
      usdc: gatewayResult.totalAvailableUsdc,
    });
  }

  return { items, activePayments, checkedBaseAddresses };
}

const multicall3EthAbi = [
  {
    type: "function",
    name: "getEthBalance",
    stateMutability: "view",
    inputs: [{ name: "addr", type: "address" }],
    outputs: [{ name: "balance", type: "uint256" }],
  },
] as const;

const BASE_DELETION_CHECK_TIMEOUT_MS = 6_000;
/** balanceOf batches are capped at 100 calls per Multicall3 like the portfolio catalog reader. */
const STOCK_BALANCE_CHUNK = 100;

function unavailable(label: string, err: unknown): BalanceVerificationUnavailableError {
  return new BalanceVerificationUnavailableError(
    `${label}: ${err instanceof Error ? err.message : String(err)}`,
  );
}

interface BaseExposureCheck {
  items: AccountBalanceItem[];
  hasActiveMorpho: boolean;
  hasUnpricedAssets: boolean;
}

/**
 * F-02 fail-closed Base Mainnet sweep for the CDP smart account recorded on the user's mainnet
 * wallet row: native ETH, Base USDC, every live B20 tokenized stock, and all canonical Morpho
 * positions. Every read is all-or-nothing (`allowFailure: false`, bounded timeout) and any
 * unpriceable held asset blocks deletion outright - a $0 guess is never written.
 */
async function checkBaseMainnetExposure(
  database: ReturnType<typeof db>,
  userId: string,
  checkedBaseAddresses: Set<string>,
): Promise<BaseExposureCheck> {
  const out: BaseExposureCheck = { items: [], hasActiveMorpho: false, hasUnpricedAssets: false };
  let walletRow: { address: string } | undefined;
  try {
    [walletRow] = await database
      .select({ address: wallets.address })
      .from(wallets)
      .where(and(eq(wallets.userId, userId), eq(wallets.networkMode, "mainnet")))
      .limit(1);
  } catch (err) {
    throw unavailable("Failed to read mainnet wallet record", err);
  }
  const fallbackChecked = checkedBaseAddresses.values().next().value as string | undefined;
  const address = walletRow?.address ?? fallbackChecked;
  if (!address || !isAddress(address)) return out;
  const userAddress = address as Address;
  const client = getBaseMainnetClient();

  // 1. Base USDC + native ETH in a single fail-closed multicall.
  let usdcEth: readonly unknown[];
  try {
    usdcEth = await withTimeoutMs(
      client.multicall({
        multicallAddress: MULTICALL3_ADDRESS,
        allowFailure: false,
        contracts: [
          {
            address: BASE_MAINNET_USDC_ADDRESS as Address,
            abi: erc20Abi,
            functionName: "balanceOf" as const,
            args: [userAddress] as const,
          },
          {
            address: MULTICALL3_ADDRESS as Address,
            abi: multicall3EthAbi,
            functionName: "getEthBalance" as const,
            args: [userAddress] as const,
          },
        ],
      }),
      BASE_DELETION_CHECK_TIMEOUT_MS,
      "base usdc/eth deletion-check multicall",
    );
  } catch (err) {
    throw unavailable("Failed to read Base USDC/ETH balances", err);
  }
  const usdcUnits = typeof usdcEth[0] === "bigint" ? usdcEth[0] : 0n;
  const ethUnits = typeof usdcEth[1] === "bigint" ? usdcEth[1] : 0n;
  // The Circle chain scan may already have counted USDC on this exact address; the read still
  // ran (the check is unconditional), only the ledger line is deduplicated.
  if (usdcUnits > 0n && !checkedBaseAddresses.has(userAddress.toLowerCase())) {
    out.items.push({
      id: "mainnet:base:cdp-usdc",
      label: "Base USDC",
      icon: "/brand/usdc-token.svg",
      usdc: Number(formatUnits(usdcUnits, 6)),
    });
  }
  if (ethUnits > 0n) {
    let ethPriceUsd: number;
    try {
      ethPriceUsd = await envelopeUnitPriceUsd("ETH");
    } catch (err) {
      throw unavailable("Failed to price native ETH", err);
    }
    out.items.push({
      id: "mainnet:base:eth",
      label: "Base ETH",
      icon: "/brand/eth-token.svg",
      usdc: Number(formatUnits(ethUnits, 18)) * ethPriceUsd,
    });
  }

  // 2. Every live canonical B20 tokenized stock, batched 100 calls per multicall.
  let catalog;
  try {
    catalog = await getTokenizedStockCatalog();
  } catch (err) {
    throw unavailable("Failed to load the tokenized-stock catalog", err);
  }
  const liveStocks = catalog.filter((entry) => Boolean(entry.contractAddress));
  for (let start = 0; start < liveStocks.length; start += STOCK_BALANCE_CHUNK) {
    const chunk = liveStocks.slice(start, start + STOCK_BALANCE_CHUNK);
    let results: readonly unknown[];
    try {
      results = await withTimeoutMs(
        client.multicall({
          multicallAddress: MULTICALL3_ADDRESS,
          allowFailure: false,
          contracts: chunk.map((entry) => ({
            address: entry.contractAddress as Address,
            abi: erc20Abi,
            functionName: "balanceOf" as const,
            args: [userAddress] as const,
          })),
        }),
        BASE_DELETION_CHECK_TIMEOUT_MS,
        "b20 stock balance multicall",
      );
    } catch (err) {
      throw unavailable("Failed to read tokenized-stock balances", err);
    }
    chunk.forEach((entry, index) => {
      const balance = typeof results[index] === "bigint" ? results[index] : 0n;
      if (balance <= 0n) return;
      const navPriceUsd = entry.navPrice;
      if (navPriceUsd === null || navPriceUsd === undefined || !(navPriceUsd > 0)) {
        out.hasUnpricedAssets = true;
        out.items.push({
          id: `mainnet:base:stock:${entry.symbol}`,
          label: `${entry.symbol} (unpriced)`,
          icon: "/brand/usdc-token.svg",
          usdc: 0,
        });
        return;
      }
      out.items.push({
        id: `mainnet:base:stock:${entry.symbol}`,
        label: entry.name || entry.symbol,
        icon: "/brand/usdc-token.svg",
        usdc: Number(formatUnits(balance, entry.decimals)) * navPriceUsd,
      });
    });
  }

  // 3. Morpho Earn vault shares + Morpho Blue borrow positions, one fail-closed multicall.
  let exposure;
  try {
    exposure = await readBaseMorphoDeletionExposure(userAddress);
  } catch (err) {
    throw unavailable("Failed to read Morpho positions", err);
  }
  for (const vault of exposure.vaultShares) {
    out.hasActiveMorpho = true;
    out.items.push({
      id: `mainnet:base:morpho-vault:${vault.address}`,
      label: `Morpho vault ${vault.name}`,
      icon: "/brand/usdc-token.svg",
      usdc: 0,
    });
  }
  for (const position of exposure.positions) {
    out.hasActiveMorpho = true;
    out.items.push({
      id: `mainnet:base:morpho-market:${position.marketId}`,
      label: `Morpho market ${position.symbol}`,
      icon: "/brand/usdc-token.svg",
      usdc: 0,
    });
  }

  return out;
}

/**
 * Checks live on-chain USDC balances across both isolated network modes, Circle Gateway,
 * and active/pending/held social escrow payments before allowing permanent account deletion.
 * Account deletion erases both modes at once, so a balance in either one must block it.
 * Fails closed whenever any balance RPC or Gateway check is unavailable.
 */
export async function checkAccountBalanceForDeletion(
  userId: string,
): Promise<AccountDeleteBalanceCheck> {
  const database = db();
  const modeChecks = await Promise.all(
    NETWORK_MODES.map((mode) => checkAccountBalanceMode(database, userId, mode)),
  );

  const items = modeChecks.flatMap((check) => check.items);
  const activePayments = modeChecks.flatMap((check) => check.activePayments);

  const hasActiveEscrow = activePayments.length > 0;
  if (hasActiveEscrow) {
    const escrowUnits = activePayments.reduce((sum, p) => sum + p.amountUnits, 0n);
    const escrowUsdc = Number(escrowUnits) / 1_000_000;
    items.push({
      id: "escrow",
      label: "Unclaimed Payments",
      icon: "/brand/usdc-token.svg",
      usdc: escrowUsdc,
    });
  }

  // F-02: the CDP smart account can also hold Base ETH, B20 stocks and Morpho positions -
  // fail closed on all of them so deletion never strands recoverable funds.
  const checkedBase = new Set(modeChecks.flatMap((check) => check.checkedBaseAddresses));
  const baseExposure = await checkBaseMainnetExposure(database, userId, checkedBase);
  items.push(...baseExposure.items);

  const totalUsdc = Number(
    items.reduce((sum, item) => sum + item.usdc, 0).toFixed(6),
  );

  return {
    totalUsdc,
    maxAllowedUsdc: MAX_ACCOUNT_DELETE_BALANCE_USDC,
    canDelete:
      !hasActiveEscrow &&
      !baseExposure.hasActiveMorpho &&
      !baseExposure.hasUnpricedAssets &&
      totalUsdc <= MAX_ACCOUNT_DELETE_BALANCE_USDC,
    hasActiveEscrow,
    hasActiveMorpho: baseExposure.hasActiveMorpho,
    hasUnpricedAssets: baseExposure.hasUnpricedAssets,
    items,
  };
}
