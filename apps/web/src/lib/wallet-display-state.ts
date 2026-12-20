import type { NetworkMode } from "./network-mode";

/**
 * Pure decision logic for wallet balance rendering, extracted so the rules are unit-testable
 * without rendering React. The hero invariant under test: a transient load or failure must NEVER
 * render `$0.00` - zero only appears when the server explicitly verified it with a 200.
 */

/**
 * Allowed multichain balance keys per network mode. Mainnet is Base-only (CDP Smart Account);
 * testnet spans Arc Testnet + the 8 CCTP testnet rails. Any key outside the active mode's
 * allowlist is cross-mode contamination and must be stripped before caching, merging, or summing.
 */
export const MAINNET_ALLOWED_MULTICHAIN_IDS: ReadonlySet<string> = new Set(["base"]);
export const TESTNET_ALLOWED_MULTICHAIN_IDS: ReadonlySet<string> = new Set([
  "arc",
  "base",
  "arbitrum",
  "optimism",
  "avalanche",
  "polygon",
  "unichain",
  "monad",
  "solana",
]);

export function allowedMultichainIdsForMode(mode: NetworkMode): ReadonlySet<string> {
  return mode === "mainnet" ? MAINNET_ALLOWED_MULTICHAIN_IDS : TESTNET_ALLOWED_MULTICHAIN_IDS;
}

export function sanitizeMultichainForMode<T>(
  mode: NetworkMode,
  balances: Readonly<Record<string, T>> | null | undefined,
): Record<string, T> {
  const out: Record<string, T> = {};
  if (!balances) return out;
  const allowed = allowedMultichainIdsForMode(mode);
  for (const [chainId, entry] of Object.entries(balances)) {
    if (allowed.has(chainId)) out[chainId] = entry;
  }
  return out;
}

export type WalletDisplayKind = "live" | "snapshot" | "skeleton";

export interface WalletDisplayDecision {
  kind: WalletDisplayKind;
  /** The total to render for "live" and "snapshot"; null while skeleton. */
  totalUsdc: number | null;
  /** True when the calm "Syncing balance..." pill should replace any error banner. */
  syncing: boolean;
}

/**
 * Picks what the balance header shows.
 * - `liveTotal` is non-null only when a verified server response (or live SSE push) is on hand.
 * - `snapshotTotal` is the persisted last-known good total from previous sessions.
 * - `failed` marks a terminal bounded-retry-exhausted failure vs. in-flight loading.
 */
export function resolveWalletDisplay(input: {
  liveTotal: number | null;
  snapshotTotal: number | null;
  failed: boolean;
}): WalletDisplayDecision {
  if (input.liveTotal !== null) {
    return { kind: "live", totalUsdc: input.liveTotal, syncing: false };
  }
  if (input.snapshotTotal !== null) {
    return { kind: "snapshot", totalUsdc: input.snapshotTotal, syncing: true };
  }
  return { kind: "skeleton", totalUsdc: null, syncing: !input.failed };
}

export type WalletRequestStatus = "loading" | "ready" | "failed";

/**
 * Verified live portfolio total for the hero. A ready response is definitive even when the
 * wallet itself is null (for example an unconfigured network), so the display settles at zero
 * plus any resolved multichain values. When the wallet balance exists it owns the Arc portion,
 * so the Arc multichain entry is skipped to avoid counting the same funds twice.
 */
export function resolveWalletLiveTotal(input: {
  remoteStatus: WalletRequestStatus;
  walletBalance: number | null;
  multiChainBalances: Readonly<Record<string, { usdc: number } | undefined>>;
  multiChainLoading?: boolean;
  /** The mode's primary chain id, whose USDC row is already covered by walletBalance. */
  primaryChainId?: string;
  /** Optional allowlist of chain IDs belonging to the active mode (drops cross-mode keys). */
  allowedChainIds?: ReadonlySet<string>;
}): number | null {
  if (input.remoteStatus !== "ready") return null;
  // The Arc row alone is not a final total: while the first multichain payload is still in
  // flight the sum would silently drop every other chain, so the display keeps the persisted
  // last-known total (or skeletons) instead of flashing a low partial sum.
  if (input.multiChainLoading === true) return null;
  const walletBalance =
    typeof input.walletBalance === "number" && Number.isFinite(input.walletBalance)
      ? input.walletBalance
      : null;
  const primaryChainId = input.primaryChainId ?? "arc";
  const multiChainTotal = Object.entries(input.multiChainBalances).reduce((sum, [chainId, entry]) => {
    if (input.allowedChainIds && !input.allowedChainIds.has(chainId)) return sum;
    if (walletBalance !== null && chainId === primaryChainId) return sum;
    const usdc = entry?.usdc;
    return sum + (typeof usdc === "number" && Number.isFinite(usdc) ? usdc : 0);
  }, 0);
  return (walletBalance ?? 0) + multiChainTotal;
}

/**
 * The hero portfolio total every surface must agree on (Rabby Wallet / DeBank formula):
 * liquid stablecoins + tokenized stocks + gas ETH + DeFi net worth
 * (Earn Deposits + Pledged Collateral - Borrowed Debt).
 * Double-count-free: pledging collateral moves value out of liquid stocks into DeFi collateral,
 * and borrowing USDC moves value into liquid USDC while increasing DeFi debt by the same amount.
 * Testnet stays pure USDC across Arc + CCTP chains.
 */
export function portfolioHeroTotal(input: {
  stablecoinTotal: number;
  tokenizedStockTotal: number;
  ethUsdValue: number;
  defiNetWorthUsd?: number;
  mainnet: boolean;
}): number {
  if (!input.mainnet) return input.stablecoinTotal;
  const defi =
    typeof input.defiNetWorthUsd === "number" && Number.isFinite(input.defiNetWorthUsd)
      ? input.defiNetWorthUsd
      : 0;
  return Math.max(0, input.stablecoinTotal + input.tokenizedStockTotal + input.ethUsdValue + defi);
}

export type ChainBalanceDisplay = { kind: "loading" } | { kind: "value"; usdc: number };

function finiteNumericCandidate(value: number | string | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }
  return null;
}

/**
 * Resolves one chain row in strict freshness order: caller prop, `/api/wallet` Arc balance,
 * multichain stream, then the persisted last-known snapshot. Once the wallet request has
 * settled, a missing value is a terminal zero so a definitive empty or failed response can
 * never leave a permanent skeleton row.
 */
export function resolveChainBalanceDisplay(input: {
  remoteStatus: WalletRequestStatus;
  propBalance?: number | null;
  walletBalance?: number | string | null;
  multiChainBalance?: number | null;
  snapshotBalance?: number | string | null;
}): ChainBalanceDisplay {
  for (const candidate of [
    input.propBalance,
    input.walletBalance,
    input.multiChainBalance,
    input.snapshotBalance,
  ]) {
    const numeric = finiteNumericCandidate(candidate);
    if (numeric !== null) return { kind: "value", usdc: numeric };
  }
  if (input.remoteStatus === "ready" || input.remoteStatus === "failed") {
    return { kind: "value", usdc: 0 };
  }
  return { kind: "loading" };
}

/** Bounded exponential-backoff silent auto-retry ladder for transient wallet load failures. */
export const WALLET_AUTO_RETRY_DELAYS_MS = [1_500, 3_000, 6_000] as const;

/** True while at least one silent auto-retry remains before surfacing the manual Retry banner. */
export function hasPendingWalletAutoRetry(attemptIndex: number): boolean {
  return walletAutoRetryDelay(attemptIndex) !== null;
}

/**
 * The delay before the next silent retry, or null once the ladder is exhausted - at which
 * point the manual Retry control appears and no further automatic attempts run. Attempts
 * re-arm only on explicit user action, `online`, or a visible `visibilitychange`.
 */
export function walletAutoRetryDelay(attemptIndex: number): number | null {
  return WALLET_AUTO_RETRY_DELAYS_MS[attemptIndex] ?? null;
}

/** Transient statuses worth a silent retry; auth/lock/client errors fail straight to manual. */
export function isTransientWalletFailure(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
}
