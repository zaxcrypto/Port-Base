export type VaultNetwork = "Arc" | "Base";

export interface VaultCurator {
  name: string;
  avatarText?: string;
  verified: boolean;
  description?: string;
  logoUrl?: string;
}

export interface VaultCollateral {
  symbol: string;
  name: string;
  allocationPercent: number;
  logoUrl?: string;
}

export interface VaultHistoricalApyPoint {
  date: string;
  apy: number;
}

export interface Vault {
  id: string;
  name: string;
  symbol: string; // "USDC"
  network: VaultNetwork;
  curator: VaultCurator;
  apy: number; // e.g. 5.24%
  baseApy: number; // e.g. 4.80%
  rewardsApy?: number; // e.g. 0.44%
  tvl: number; // e.g. 92,510,000
  // Live on-chain ERC-4626 maxDeposit in USDC. 0 means the supply caps are full.
  maxDepositUsdc?: number;
  liquidity: number; // e.g. 30,460,000
  managementFee: number; // e.g. 0.15%
  performanceFee: number; // e.g. 5.0%
  status: "active" | "deprecated" | "paused";
  exposure: VaultCollateral[];
  description: string;
  strategy: string;
  riskTier: "Low Risk" | "Medium Risk" | "High Risk";
  morphoUrl?: string;
  historicalApy: VaultHistoricalApyPoint[];
}

export interface UserVaultPosition {
  vaultId: string;
  vaultName: string;
  network: VaultNetwork;
  protocol?: string; // e.g. "Morpho" (defaults to "Morpho")
  protocolIcon?: string; // e.g. "/brand/tokens/morpho.svg"
  walletProvider?: "circle" | "rabby" | "okx";
  walletAddress?: string;
  depositedUsdc: number;
  currentValueUsdc: number;
  shares: number;
  unrealizedProfitUsdc: number;
  depositDate: string;
  apy: number;
}

export interface ClaimableReward {
  id: string;
  vaultId: string;
  vaultName: string;
  token: string; // e.g. "MORPHO" or "ARC"
  amount: number;
  usdValue: number;
  source: string;
  status: "claimable" | "claimed";
}

export interface VaultTransaction {
  id: string;
  type: "deposit" | "withdraw" | "claim" | "borrow" | "repay";
  vaultId: string;
  vaultName: string;
  amount: number;
  asset: string;
  date: string;
  status: "completed" | "pending" | "failed";
  demoRef: string;
  /** On-chain transaction hash when the entry is a real Base transaction. */
  txHash?: string;
}


export interface BorrowMarket {
  id: string;
  symbol: string; // e.g. "NVDA"
  name: string;
  icon: string;
  network: VaultNetwork;
  // Null when neither the issuer feed nor the snapshot publishes a NAV: display-only anyway,
  // since Morpho execution prices through the market's own oracle. Never coerced to zero.
  priceUsd: number | null;
  lltv: number; // e.g. 0.75 (75%)
  borrowApy: number; // percentage e.g. 5.2
  utilization: number; // 0..1
  liquidityUsd: number;
  live: boolean;
}

export interface UserBorrowPosition {
  id: string;
  marketId: string;
  collateralSymbol: string;
  collateralName: string;
  collateralIcon: string;
  collateralShares: number;
  borrowedUsdc: number;
  borrowApy: number;
  lltv: number;
  network: VaultNetwork;
  openedAt: string;
}
