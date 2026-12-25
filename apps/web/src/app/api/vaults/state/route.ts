import { connection } from "next/server";
import { formatUnits, type Address } from "viem";
import { readBaseCatalogStockBalances, readBaseUsdcBalance, resolveUserBaseAddress } from "@/lib/base-balances";
import { getBaseMainnetClient } from "@/lib/cdp";
import { apiError, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { canonicalBorrowMarketRefs, fetchMorphoBaseMarkets, readMorphoBlueBorrowPositions } from "@/lib/morpho-base";
import { catalogEntryFor } from "@/lib/tokenized-stock-catalog-server";
import { cachedVaultState } from "@/lib/vault-state-cache";
import { db } from "@/db/client";
import { notifications } from "@/db/schema";
import { and, desc, eq, like } from "drizzle-orm";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { mockMode } from "@/lib/api/mocks";
import { getMockVaultState } from "@/mocks/vaults";
import type { Vault } from "@/features/vaults/types";

export const maxDuration = 15;

const erc4626ReadAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
] as const;

const EMPTY_STATE = {
  positions: [] as never[],
  borrowPositions: [] as never[],
  claimableRewards: [] as never[],
  transactions: [] as never[],
  walletUsdcBalance: 0,
  stockBalances: {} as Record<string, number>,
};

async function loadLiveVaultState(userId: string) {
  const address = await resolveUserBaseAddress(userId);
  if (!address) return EMPTY_STATE;

  // The market catalog leads because the collateral balance batch scopes itself to exactly the
  // curated borrow markets - never the full 246-asset catalog. A catalog failure throws so the
  // route answers 503 and the client keeps its last-known-good snapshot instead of zeros.
  const markets = await fetchMorphoBaseMarkets();
  const collateralTargets = markets.borrowMarkets.flatMap((market) => {
    const entry = catalogEntryFor(market.symbol);
    return entry?.contractAddress
      ? [{ contractAddress: entry.contractAddress, symbol: market.symbol, decimals: entry.decimals }]
      : [];
  });
  const [walletUsdcBalance, stockBalances, vaultRows] = await Promise.all([
    readBaseUsdcBalance(address).catch(() => 0),
    readBaseCatalogStockBalances(address, collateralTargets).catch(() => ({} as Record<string, number>)),
    (db()
      ? db()
          .select({
            id: notifications.id,
            dedupeKey: notifications.dedupeKey,
            body: notifications.body,
            metadata: notifications.metadata,
            createdAt: notifications.createdAt,
          })
          .from(notifications)
          .where(
            and(
              eq(notifications.userId, userId),
              eq(notifications.networkMode, "mainnet"),
              like(notifications.dedupeKey, "vault:%"),
            ),
          )
          .orderBy(desc(notifications.createdAt))
          .limit(50)
          .catch(() => [] as Array<{ id: string; dedupeKey: string; body: string | null; metadata: unknown; createdAt: Date | null }>)
      : Promise.resolve([])),
  ]);
  const { vaults, borrowMarkets } = markets;
  if (vaults.length === 0 && borrowMarkets.length === 0) {
    throw new Error("Morpho Base market catalog unavailable");
  }

  const client = getBaseMainnetClient();
  // One batch each: ERC-4626 share balances and Morpho Blue borrow positions, run in parallel.
  const [shareReads, borrowPositions] = await Promise.all([
    client.multicall({
      contracts: vaults.map((vault) => ({
        address: vault.id as Address,
        abi: erc4626ReadAbi,
        functionName: "balanceOf",
        args: [address],
      })),
      allowFailure: true,
    }),
    // Positions read across every canonical market, not just the borrow tab's liquidity-filtered
    // list: a fully-utilized market (perhaps drained by this very user) must never hide their open
    // position. Live rows win for accurate APY; canonical refs cover whatever the filter dropped.
    readMorphoBlueBorrowPositions(
      address,
      canonicalBorrowMarketRefs().map((ref) => borrowMarkets.find((m) => m.id === ref.id) ?? ref),
    ),
  ]);
  type MulticallEntry = { status: string; result?: unknown };
  const shareEntries = shareReads as MulticallEntry[];

  const shareBalances = shareEntries.map((read, index) => {
    if (!read || read.status !== "success" || typeof read.result !== "bigint") {
      throw new Error(`Vault balance read failed for ${vaults[index]?.id ?? index}`);
    }
    return read.result;
  });
  const positiveIndexes = shareBalances
    .map((shares, index) => (shares > 0n ? index : -1))
    .filter((index) => index >= 0);
  // convertToAssets and decimals in a single batched multicall (MetaMorpho ERC-4626 shares
  // use 18 decimals, not USDC's 6).
  const assetAndDecimalReads = await client.multicall({
    contracts: [
      ...positiveIndexes.map((index) => ({
        address: vaults[index].id as Address,
        abi: erc4626ReadAbi,
        functionName: "convertToAssets" as const,
        args: [shareBalances[index]] as const,
      })),
      ...positiveIndexes.map((index) => ({
        address: vaults[index].id as Address,
        abi: erc4626ReadAbi,
        functionName: "decimals" as const,
        args: [] as const,
      })),
    ],
    allowFailure: true,
  }) as MulticallEntry[];
  const assetReads = assetAndDecimalReads.slice(0, positiveIndexes.length);
  const decimalReads = assetAndDecimalReads.slice(positiveIndexes.length);

  const positions = [];
  for (let i = 0; i < positiveIndexes.length; i++) {
    const vaultIndex = positiveIndexes[i];
    const vault: Vault = vaults[vaultIndex];
    const read = assetReads[i];
    const decRead = decimalReads[i];
    if (!read || read.status !== "success" || typeof read.result !== "bigint") {
      throw new Error(`Vault convertToAssets read failed for ${vault.id}`);
    }
    const assets = read.result;
    if (assets <= 0n) continue;
    const shareDecimals =
      decRead && decRead.status === "success" && (typeof decRead.result === "number" || typeof decRead.result === "bigint")
        ? Number(decRead.result)
        : 18;
    const valueUsdc = Number(formatUnits(assets, 6));
    positions.push({
      vaultId: vault.id,
      vaultName: vault.name,
      network: "Base",
      protocol: "Morpho",
      walletAddress: address,
      depositedUsdc: valueUsdc,
      currentValueUsdc: valueUsdc,
      shares: Number(formatUnits(shareBalances[vaultIndex], shareDecimals)),
      unrealizedProfitUsdc: 0,
      depositDate: new Date().toISOString(),
      apy: vault.apy,
    });
  }

  // Live vault history comes from the same notification rows every confirmed action
  // writes - dedupe-keyed by tx hash, so each on-chain transaction appears exactly once
  // and survives page reloads, unlike the old always-empty live transactions array.
  // Rows written before the metadata enrichment carry only the tx hash in their dedupe
  // key. Resolve those few legacy rows truthfully instead of guessing: the amount parses
  // from the notification body, and the vault comes from the on-chain receipt, whose logs
  // always include the ERC-4626 vault contract the user operation interacted with.
  const legacyRows = vaultRows.filter((row) => {
    const meta = (row.metadata ?? {}) as { vaultId?: string };
    return !meta.vaultId && row.dedupeKey.split(":").slice(2).join(":").startsWith("0x");
  }).slice(0, 5);
  const legacyVaultByTx = new Map<string, string>();
  await Promise.all(legacyRows.map(async (row) => {
    const txHash = row.dedupeKey.split(":").slice(2).join(":") as `0x${string}`;
    try {
      const receipt = await client.getTransactionReceipt({ hash: txHash });
      const hit = receipt.logs.find((entry) => vaults.some((v) => v.id === entry.address.toLowerCase()));
      if (hit) legacyVaultByTx.set(txHash, hit.address.toLowerCase());
    } catch {
      // Unresolvable legacy rows simply fall back to the generic label.
    }
  }));

  const transactions = vaultRows.flatMap((row) => {
    const parts = row.dedupeKey.split(":");
    const action = parts[1] ?? "";
    const txHash = parts.slice(2).join(":");
    if (!["deposit", "withdraw", "borrow", "repay"].includes(action)) return [];
    const meta = (row.metadata ?? {}) as { vaultId?: string; vaultName?: string; amount?: number; body?: string };
    const resolvedVaultId = meta.vaultId ?? legacyVaultByTx.get(txHash) ?? "";
    const matchedVault = resolvedVaultId ? vaults.find((v) => v.id === resolvedVaultId.toLowerCase()) : undefined;
    // Legacy rows carry no amount either, but the notification body always reads like
    // "0.1 USDC deposited on Base" - parsing it is exact, never a guess.
    const parsedBodyAmount = row.body ? Number((/^(\d+(?:\.\d+)?)\s+USDC/.exec(row.body) ?? [])[1]) : NaN;
    const bodyAmount = typeof meta.amount === "number" ? meta.amount : Number.isFinite(parsedBodyAmount) ? parsedBodyAmount : undefined;
    return [{
      id: row.id,
      type: action as "deposit" | "withdraw" | "borrow" | "repay",
      vaultId: resolvedVaultId,
      vaultName: meta.vaultName ?? matchedVault?.name ?? "Morpho Vault",
      amount: bodyAmount ?? 0,
      asset: "USDC",
      date: (row.createdAt ?? new Date()).toISOString(),
      status: "completed" as const,
      demoRef: txHash,
      txHash: /^0x[0-9a-fA-F]{8,}$/.test(txHash) ? txHash : undefined,
    }];
  });

  // Position deposit dates and cost basis come from matching recorded vault transactions
  // rather than fetch time, so dates and accrued yield survive reloads accurately.
  for (const position of positions) {
    const matching = transactions.filter((tx) => tx.vaultId === position.vaultId);
    const firstDeposit = [...matching]
      .filter((tx) => tx.type === "deposit")
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    if (firstDeposit) position.depositDate = firstDeposit.date;
    const totalDeposited = matching
      .filter((tx) => tx.type === "deposit" && tx.amount > 0)
      .reduce((sum, tx) => sum + tx.amount, 0);
    const totalWithdrawn = matching
      .filter((tx) => tx.type === "withdraw" && tx.amount > 0)
      .reduce((sum, tx) => sum + tx.amount, 0);
    if (totalDeposited > 0) {
      const netCostBasis = Math.max(0, totalDeposited - totalWithdrawn);
      if (netCostBasis > 0) {
        position.depositedUsdc = Number(netCostBasis.toFixed(6));
        position.unrealizedProfitUsdc = Number(Math.max(0, position.currentValueUsdc - netCostBasis).toFixed(6));
      }
    }
  }
  // Same for borrow positions: the notification metadata names the collateral
  // ("GOOGL Collateral"), so the earliest matching borrow row is the open date.
  for (const position of borrowPositions) {
    const firstBorrow = [...transactions]
      .filter((tx) => tx.type === "borrow" && tx.vaultName.startsWith(`${position.collateralSymbol} `))
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    if (firstBorrow) position.openedAt = firstBorrow.date;
  }

  return {
    positions,
    borrowPositions,
    claimableRewards: [] as never[],
    transactions,
    walletUsdcBalance,
    stockBalances,
  };
}

export async function GET(request: Request) {
  return guarded("vaults/state", async () => {
    await connection();
    if (mockMode()) {
      return Response.json(getMockVaultState());
    }
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`vault-state:${user.id}`, 60);
    if (limited) return limited;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    try {
      return Response.json(await cachedVaultState(user.id, () => loadLiveVaultState(user.id)));
    } catch (err) {
      // An RPC/upstream failure must never masquerade as an empty account: the client
      // keeps showing its last-known-good snapshot when the read itself failed.
      log.warn("live vault state failed", {
        userId: user.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return apiError(503, "SERVICE_UNAVAILABLE", "Vault state is temporarily unavailable. Please retry.");
    }
  });
}
