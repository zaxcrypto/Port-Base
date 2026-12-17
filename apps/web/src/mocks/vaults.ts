import type { BorrowMarket, ClaimableReward, UserBorrowPosition, UserVaultPosition, Vault, VaultTransaction } from "@/features/vaults/types";
import { matchesVaultTxAsset, type AssetFilter } from "@/lib/asset-activity";
import { formatUsdc } from "@/lib/chain";
import { catalogEntryFor } from "@/lib/tokenized-stock-catalog-server";
import {
  creditMockBalance,
  creditMockTokenizedStock,
  debitMockBalance,
  debitMockTokenizedStock,
  mockBalanceUnits,
  mockTokenizedStockBalances,
  mockTxHash,
} from "@/mocks/ledger";

interface MockVaultStore {
  positions: UserVaultPosition[];
  borrowPositions: UserBorrowPosition[];
  claimableRewards: ClaimableReward[];
  transactions: VaultTransaction[];
  nonce: number;
}

function initialMockVaultStore(): MockVaultStore {
  return {
    positions: [],
    borrowPositions: [],
    claimableRewards: [
      {
        id: "reward-morpho-base-1",
        vaultId: "steakhouse-usdc-base",
        vaultName: "Steakhouse USDC",
        token: "MORPHO",
        amount: 18.4,
        usdValue: 12.5,
        source: "Morpho vault rewards on Base",
        status: "claimable",
      },
    ],
    transactions: seedMockVaultHistory(),
    nonce: 0,
  };
}

/** Localhost-only dummy history: one row per vault action type so the drawer is inspectable immediately. */
function seedMockVaultHistory(): VaultTransaction[] {
  const now = Date.now();
  const hour = 3_600_000;
  const seed = (
    type: VaultTransaction["type"],
    vaultId: string,
    vaultName: string,
    amount: number,
    ageHours: number,
    asset = "USDC",
  ): VaultTransaction => {
    const hash = mockTxHash();
    return {
      id: `vaulttx-seed-${type}-${ageHours}`,
      type,
      vaultId,
      vaultName,
      amount,
      asset,
      date: new Date(now - ageHours * hour).toISOString(),
      status: "completed",
      demoRef: hash,
      txHash: hash,
    };
  };
  return [
    seed("repay", "market-meta-usdc", "META Collateral", 0.07, 2),
    seed("borrow", "market-meta-usdc", "META Collateral", 0.07, 5),
    seed("withdraw", "steakhouse-usdc-base", "Steakhouse USDC", 0.1, 8),
    seed("deposit", "gauntlet-usdc-prime-base", "Gauntlet USDC Prime", 0.1, 12),
    seed("repay", "market-googl-usdc", "GOOGL Collateral", 0.04, 30),
    seed("borrow", "market-googl-usdc", "GOOGL Collateral", 0.1, 33),
    seed("claim", "steakhouse-usdc-base", "Steakhouse USDC", 18.4, 40, "MORPHO"),
    seed("deposit", "steakhouse-usdc-base", "Steakhouse USDC", 25, 50),
  ];
}

const store: MockVaultStore = ((globalThis as { __fazerMockVaults?: MockVaultStore }).__fazerMockVaults ??= initialMockVaultStore());

function nextId(prefix: string): string {
  store.nonce += 1;
  return `${prefix}-${store.nonce}-${Date.now().toString(36)}`;
}

function recordTx(type: VaultTransaction["type"], vaultId: string, vaultName: string, amount: number, asset: string): void {
  store.transactions.unshift({
    id: nextId("vaulttx"),
    type,
    vaultId,
    vaultName,
    amount,
    asset,
    date: new Date().toISOString(),
    status: "completed",
    demoRef: mockTxHash(),
  });
  store.transactions[0]!.txHash = store.transactions[0]!.demoRef;
}


/**
 * The 8 verified canonical Base mainnet markets with their real ids, LLTVs and roughly their
 * real dust-level liquidity, so local UI iteration shows exactly what production shows:
 * liquidity caps, dust warnings and collateral-only copy included. Meta resolves through the
 * stored catalog - never a seed, never a fabricated contract.
 */
const MOCK_CANONICAL_MARKETS: Array<{ symbol: string; marketId: string; lltv: number; borrowApy: number; utilization: number; liquidityUsd: number }> = [
  { symbol: "SPCXc", marketId: "0xce983b9ee6344e16ebbcc66812f23caafc63ae83fcc14fa29b66c7e69e9cecf6", lltv: 0.625, borrowApy: 6.0, utilization: 0.9, liquidityUsd: 1_435 },
  { symbol: "AAPLc", marketId: "0xae1a30486234bf7e7ac166c7c03d9bc5f2cd8a39be2c48e73c665ac7148c3c28", lltv: 0.625, borrowApy: 2.9, utilization: 0.42, liquidityUsd: 4_293 },
  { symbol: "GOOGLc", marketId: "0xa3913d896b7e9c0e0a84f1be27d376cf2065616101cb7c44674af8a154e684cc", lltv: 0.77, borrowApy: 6.0, utilization: 0.91, liquidityUsd: 517 },
  { symbol: "NVDAc", marketId: "0xb4b42dd66cef25614b94510a910d54b2c148e7621d22b4271566724beda63d13", lltv: 0.625, borrowApy: 6.0, utilization: 0.9, liquidityUsd: 71 },
  { symbol: "METAc", marketId: "0x44b343b5087c0bd34207cb5c199f12030777bf6b8c0a128438246f1212f37ca5", lltv: 0.625, borrowApy: 6.0, utilization: 0.9, liquidityUsd: 36 },
  { symbol: "MSFTc", marketId: "0x4f9329a87a70e722cdab07b3647ef705671b25079d4f3bae559be5cfe12a7318", lltv: 0.625, borrowApy: 1.6, utilization: 0.7, liquidityUsd: 10 },
  { symbol: "AMZNc", marketId: "0xcca091ada0a486dd74743ab5f1b1b972adefaad357e2634fd7362a0d798dcd42", lltv: 0.625, borrowApy: 6.5, utilization: 0.93, liquidityUsd: 2.9 },
  { symbol: "TSLAc", marketId: "0xc819df1685193012fc1d189e4ae22f6658442805f121303aebb04c81bd6d55d5", lltv: 0.625, borrowApy: 0.03, utilization: 0.05, liquidityUsd: 10 },
];

function mockBorrowMarkets(): BorrowMarket[] {
  return MOCK_CANONICAL_MARKETS.flatMap((market) => {
    const entry = catalogEntryFor(market.symbol);
    if (!entry) return [];
    return [{
      id: market.marketId,
      symbol: entry.bareSymbol,
      name: entry.name,
      icon: entry.localIcon ?? "",
      network: "Base" as const,
      priceUsd: entry.navPrice ?? null,
      lltv: market.lltv,
      borrowApy: market.borrowApy,
      utilization: market.utilization,
      liquidityUsd: market.liquidityUsd,
      live: true,
    }];
  });
}

function mockEarnVaults(): Vault[] {
  const hist = (apy: number) => [
    { date: "Day -5", apy: Number((apy - 0.06).toFixed(2)) },
    { date: "Today", apy },
  ];
  return [
    {
      id: "steakhouse-usdc-base",
      name: "Steakhouse USDC",
      symbol: "USDC",
      network: "Base",
      curator: { name: "Steakhouse Financial", avatarText: "SF", verified: true, description: "Steakhouse Financial curated USDC vault on Morpho on Base." },
      apy: 3.18,
      baseApy: 3.18,
      rewardsApy: 0,
      tvl: 148_200_000,
      liquidity: 21_400_000,
      managementFee: 0,
      performanceFee: 0.25,
      status: "active",
      exposure: [{ symbol: "cbBTC", name: "Coinbase Wrapped BTC", allocationPercent: 100 }],
      description: "Steakhouse Financial curated USDC vault on Morpho on Base, allocating to prime overcollateralized markets.",
      strategy: "Allocates USDC across prime overcollateralized markets with conservative risk selection.",
      riskTier: "Low Risk",
      morphoUrl: "https://app.morpho.org/base/vault/0xbeeF010f9cb27031ad51e3333f9aF9C6B1228183/steakhouse-usdc",
      historicalApy: hist(3.18),
    },
    {
      id: "gauntlet-usdc-prime-base",
      name: "Gauntlet USDC Prime",
      symbol: "USDC",
      network: "Base",
      curator: { name: "Gauntlet", avatarText: "GT", verified: true, description: "Gauntlet curated prime USDC vault on Morpho on Base." },
      apy: 4.27,
      baseApy: 4.27,
      rewardsApy: 0,
      tvl: 96_800_000,
      liquidity: 12_300_000,
      managementFee: 0,
      performanceFee: 0,
      status: "active",
      exposure: [{ symbol: "WETH", name: "Wrapped Ether", allocationPercent: 100 }],
      description: "Gauntlet curated prime USDC vault on Morpho on Base with conservative collateral selection.",
      strategy: "Prime USDC lending against blue-chip collateral with dynamic risk management.",
      riskTier: "Low Risk",
      morphoUrl: "https://app.morpho.org/base/vault/0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61/gauntlet-usdc-prime",
      historicalApy: hist(4.27),
    },
  ];
}

/** The `/api/vaults/markets` answer in mock mode: realistic canonical markets, zero RPC or upstream calls. */
export function mockVaultMarkets(): { vaults: Vault[]; borrowMarkets: BorrowMarket[]; source: "mock" } {
  return { vaults: mockEarnVaults(), borrowMarkets: mockBorrowMarkets(), source: "mock" };
}

export function getMockVaultState() {
  return {
    positions: store.positions,
    borrowPositions: store.borrowPositions,
    claimableRewards: store.claimableRewards,
    transactions: store.transactions,
    walletUsdcBalance: Number(formatUsdc(mockBalanceUnits())),
    stockBalances: mockTokenizedStockBalances(),
  };
}

type ActionResult = { ok: true } | { ok: false; error: string };

export function mockVaultDeposit(params: { vaultId: string; vaultName: string; apy: number; amount: number }): ActionResult {
  const { vaultId, vaultName, apy, amount } = params;
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "Enter an amount above zero" };
  const debit = debitMockBalance(amount.toFixed(6));
  if (!debit.ok) return { ok: false, error: "Insufficient USDC balance" };
  const existing = store.positions.find((p) => p.vaultId === vaultId);
  if (existing) {
    existing.depositedUsdc = Number((existing.depositedUsdc + amount).toFixed(6));
    existing.currentValueUsdc = Number((existing.currentValueUsdc + amount).toFixed(6));
    existing.shares = Number((existing.shares + amount).toFixed(6));
  } else {
    store.positions.push({
      vaultId,
      vaultName,
      network: "Base",
      protocol: "Morpho",
      protocolIcon: "/brand/tokens/morpho.svg",
      depositedUsdc: amount,
      currentValueUsdc: amount,
      shares: amount,
      unrealizedProfitUsdc: 0,
      depositDate: new Date().toISOString(),
      apy,
    });
  }
  recordTx("deposit", vaultId, vaultName, amount, "USDC");
  return { ok: true };
}

export function mockVaultWithdraw(params: { vaultId: string; amount?: number; isFull?: boolean }): ActionResult {
  const position = store.positions.find((p) => p.vaultId === params.vaultId);
  if (!position) return { ok: false, error: "Position not found" };
  const withdrawAmount = params.isFull
    ? position.currentValueUsdc
    : Math.min(params.amount ?? 0, position.currentValueUsdc);
  if (!Number.isFinite(withdrawAmount) || withdrawAmount <= 0) return { ok: false, error: "Enter an amount above zero" };
  creditMockBalance(withdrawAmount.toFixed(6));
  const remaining = Number((position.currentValueUsdc - withdrawAmount).toFixed(6));
  if (params.isFull || remaining < 0.005) {
    store.positions = store.positions.filter((p) => p.vaultId !== params.vaultId);
  } else {
    const ratio = withdrawAmount / position.currentValueUsdc;
    position.currentValueUsdc = remaining;
    position.depositedUsdc = Number(Math.max(0, position.depositedUsdc - withdrawAmount).toFixed(6));
    position.shares = Number((position.shares * (1 - ratio)).toFixed(6));
  }
  recordTx("withdraw", position.vaultId, position.vaultName, withdrawAmount, "USDC");
  return { ok: true };
}

export function mockVaultBorrow(params: { market: BorrowMarket; collateralShares: number; borrowUsdc: number }): ActionResult {
  const { market, collateralShares, borrowUsdc } = params;
  if (!Number.isFinite(collateralShares) || collateralShares <= 0) return { ok: false, error: "Collateral must be above zero" };
  if (!Number.isFinite(borrowUsdc) || borrowUsdc <= 0) return { ok: false, error: "Borrow amount must be above zero" };
  if (market.priceUsd === null) return { ok: false, error: `${market.symbol} has no live issuer price right now` };
  const maxBorrow = collateralShares * market.priceUsd * market.lltv;
  if (borrowUsdc > maxBorrow + 1e-9) return { ok: false, error: "Borrow amount exceeds the LLTV limit for this collateral" };
  if (!debitMockTokenizedStock(market.symbol, collateralShares.toFixed(6))) {
    return { ok: false, error: `Insufficient ${market.symbol} balance` };
  }
  creditMockBalance(borrowUsdc.toFixed(6));
  const existing = store.borrowPositions.find((p) => p.marketId === market.id);
  if (existing) {
    existing.collateralShares = Number((existing.collateralShares + collateralShares).toFixed(6));
    existing.borrowedUsdc = Number((existing.borrowedUsdc + borrowUsdc).toFixed(6));
    existing.borrowApy = market.borrowApy;
    existing.lltv = market.lltv;
  } else {
    store.borrowPositions.push({
      id: nextId("borrow"),
      marketId: market.id,
      collateralSymbol: market.symbol,
      collateralName: market.name,
      collateralIcon: market.icon,
      collateralShares,
      borrowedUsdc: borrowUsdc,
      borrowApy: market.borrowApy,
      lltv: market.lltv,
      network: "Base",
      openedAt: new Date().toISOString(),
    });
  }
  recordTx("borrow", market.id, `${market.symbol} Collateral`, borrowUsdc, "USDC");
  return { ok: true };
}

export function mockVaultRepay(params: { positionId: string; repayUsdc?: number; isFull?: boolean }): ActionResult {
  const position = store.borrowPositions.find((p) => p.id === params.positionId);
  if (!position) return { ok: false, error: "Borrow position not found" };
  const actualRepay = params.isFull
    ? position.borrowedUsdc
    : Math.min(params.repayUsdc ?? 0, position.borrowedUsdc);
  if (!Number.isFinite(actualRepay) || actualRepay <= 0) return { ok: false, error: "Enter an amount above zero" };
  const debit = debitMockBalance(actualRepay.toFixed(6));
  if (!debit.ok) return { ok: false, error: "Insufficient USDC balance" };
  const fullyRepaid = actualRepay >= position.borrowedUsdc - 0.005;
  const ratio = actualRepay / position.borrowedUsdc;
  const unlockedShares = fullyRepaid
    ? position.collateralShares
    : Number((position.collateralShares * ratio).toFixed(6));
  creditMockTokenizedStock(position.collateralSymbol, unlockedShares.toFixed(6));
  if (fullyRepaid) {
    store.borrowPositions = store.borrowPositions.filter((p) => p.id !== position.id);
  } else {
    position.borrowedUsdc = Number((position.borrowedUsdc - actualRepay).toFixed(6));
    position.collateralShares = Number((position.collateralShares - unlockedShares).toFixed(6));
  }
  recordTx("repay", position.marketId, `${position.collateralSymbol} Collateral`, actualRepay, "USDC");
  return { ok: true };
}

export function mockVaultClaimReward(rewardId: string): ActionResult {
  const reward = store.claimableRewards.find((r) => r.id === rewardId);
  if (!reward) return { ok: false, error: "Reward not found" };
  if (reward.status !== "claimable") return { ok: false, error: "Reward already claimed" };
  reward.status = "claimed";
  creditMockBalance(reward.usdValue.toFixed(6));
  recordTx("claim", reward.vaultId, reward.vaultName, reward.amount, reward.token);
  return { ok: true };
}

export function mockVaultClaimAllRewards(): ActionResult {
  const claimable = store.claimableRewards.filter((r) => r.status === "claimable");
  if (claimable.length === 0) return { ok: false, error: "No rewards to claim" };
  for (const reward of claimable) {
    reward.status = "claimed";
    creditMockBalance(reward.usdValue.toFixed(6));
    recordTx("claim", reward.vaultId, reward.vaultName, reward.amount, reward.token);
  }
  return { ok: true };
}

export function resetMockVaultState(): void {
  const fresh = initialMockVaultStore();
  store.positions = fresh.positions;
  store.borrowPositions = fresh.borrowPositions;
  store.claimableRewards = fresh.claimableRewards;
  store.transactions = fresh.transactions;
  store.nonce = fresh.nonce;
}

export type VaultHistoryFilter = "all" | "earn" | "borrow" | "rewards";

export function getMockVaultHistory(params: { page?: number; limit?: number; filter?: VaultHistoryFilter; asset?: AssetFilter }) {
  const filter: VaultHistoryFilter = params.filter ?? "all";
  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(50, Math.max(1, params.limit ?? 10));

  const filtered = store.transactions.filter((tx) => {
    if (params.asset && !matchesVaultTxAsset(tx, params.asset)) return false;
    if (filter === "earn") return tx.type === "deposit" || tx.type === "withdraw";
    if (filter === "borrow") return tx.type === "borrow" || tx.type === "repay";
    if (filter === "rewards") return tx.type === "claim";
    return true;
  });

  const total = filtered.length;
  const start = (page - 1) * limit;
  const items = filtered.slice(start, start + limit);
  return { items, page, limit, total, hasMore: start + items.length < total };
}
