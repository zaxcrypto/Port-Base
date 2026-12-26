import { freshEthUsdPriceUsd, freshTokenizedStockMarketPriceUsd } from "./tokenized-stock-feed";
import { formatUnits, parseUnits, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getBaseMainnetClient, isRelayerGasTopUpEligible, RELAYER_TOP_UP_MIN_BALANCE_ETH } from "@/lib/cdp";
import { parseHexPrivateKey } from "./hot-keys";
import { readBasePortfolioBalances } from "@/lib/base-balances";
import { log } from "@/lib/log";
import { swapAssetMeta } from "@/lib/swap-asset-server";
import { mainnetTreasuryAddress } from "@/lib/treasury";

export type GasRoute = "PAYMASTER_TOKEN_DEDUCT" | "USER_NATIVE_ETH" | "INSUFFICIENT_GAS";

export interface GasPreflightResult {
  route: GasRoute;
  canExecute: boolean;
  estimatedGasEth: string;
  estimatedGasUsd: string;
  gasFeeTokenAmount: string | null;
  gasFeeTokenUnits: string | null;
  /** Which token the gas deduction is collected in - the spent token itself, or USDC when the user sells 100% of the spent token. */
  gasFeeTokenSymbol?: string | null;
  displayFee: string;
  message: string | null;
  treasuryAddress: Address | null;
}

export type GasActionType = "swap" | "send" | "vault";

/**
 * Legacy gas-cost constants, now ONLY the bounded fallback for when live estimation is
 * unreachable. They assume historical Base fee conditions and drift with the market, which is
 * exactly the mis-pricing this module is built to eliminate: live estimation = bundler user-op
 * gas units when the bundler answers, otherwise conservative per-action gas units, multiplied
 * by the chain's live fee rate with a 25% safety margin. The fallback is bounded in both
 * directions - live estimates are clamped to a sane envelope around these constants so a
 * misbehaving estimator can never zero or explode the treasury reimbursement.
 */
const FALLBACK_GAS_ETH: Record<GasActionType, number> = {
  swap: 0.000025,
  vault: 0.000012,
  send: 0.000008,
};

/** Conservative per-action gas units for when the bundler estimation endpoint is unavailable.
 *  A send is one ERC-20 transfer inside the account abstraction envelope, a swap is approve +
 *  swap leg + treasury reimbursement, a vault action sits between the two. */
const FALLBACK_GAS_UNITS: Record<GasActionType, number> = {
  swap: 520_000,
  vault: 280_000,
  send: 190_000,
};

/** The envelope around the legacy constants a live estimate may never leave. */
const ESTIMATE_MIN_FACTOR = 0.25;
const ESTIMATE_MAX_FACTOR = 4;
// 30-second cache: Base fee conditions move slowly, and the preflight runs on every review render.
const GAS_ESTIMATE_TTL_MS = 30_000;
const gasEstimateCache = new Map<GasActionType, { at: number; ethCost: number }>();

/**
 * Live gas-cost estimation for one action type, in ETH. Order of truth:
 * 1. `eth_estimateUserOperationGas` on the bundler endpoint with a representative user operation
 *    (real units for this exact action shape), times the chain's live max fee.
 * 2. Conservative per-action units times the live fee, when the bundler never answers.
 * 3. The bounded legacy constants when even the fee oracle is unreachable.
 * Everything is clamped into [0.25x, 4x] the legacy constant and carries a 25% safety margin.
 */
export async function estimateActionGasCostEth(actionType: GasActionType): Promise<number> {
  const cached = gasEstimateCache.get(actionType);
  if (cached && Date.now() - cached.at < GAS_ESTIMATE_TTL_MS) return cached.ethCost;

  const fallback = FALLBACK_GAS_ETH[actionType];
  let estimated: number | null = null;
  try {
    const publicClient = getBaseMainnetClient();
    const feePerGas = await publicClient.estimateFeesPerGas();
    const maxFee = feePerGas.maxFeePerGas;
    if (maxFee && maxFee > 0n) {
      let gasUnits: bigint | null = null;
      const bundlerUnits = await bundlerEstimateUserOpGasUnits(actionType).catch(() => null);
      if (bundlerUnits !== null && bundlerUnits > 0n) gasUnits = bundlerUnits;
      const units = gasUnits ?? BigInt(FALLBACK_GAS_UNITS[actionType]);
      const costWei = (units * maxFee * 125n) / 100n; // live cost plus the 25% safety margin.
      estimated = Number(costWei) / 1e18;
    }
  } catch {
    estimated = null;
  }

  const bounded = estimated === null
    ? fallback
    : Math.min(Math.max(estimated, fallback * ESTIMATE_MIN_FACTOR), fallback * ESTIMATE_MAX_FACTOR);
  gasEstimateCache.set(actionType, { at: Date.now(), ethCost: bounded });
  return bounded;
}

/**
 * Best-effort `eth_estimateUserOperationGas` against the bundler endpoint with a representative
 * operation for the action shape. Null when the endpoint is unconfigured, unaware of the method,
 * or answers nonsense - callers then fall back to conservative static units.
 */
async function bundlerEstimateUserOpGasUnits(actionType: GasActionType): Promise<bigint | null> {
  const url = process.env.CDP_PAYMASTER_URL?.trim();
  if (!url) return null;
  // Representative shapes: what matters is the call count and rough calldata mass of the batch,
  // not the exact amounts - transfer-sized calldata per leg inside the account execute encoding.
  const callDataByAction: Record<GasActionType, string> = {
    send: "0xa9059cbb" + "00".repeat(64),
    swap: "0x18cbafe5" + "00".repeat(512),
    vault: "0x6e553f65" + "00".repeat(128),
  };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_estimateUserOperationGas",
        params: [
          {
            sender: "0x0000000000000000000000000000000000000001",
            nonce: "0x0",
            callData: callDataByAction[actionType],
            callGasLimit: "0x0",
            verificationGasLimit: "0x10000",
            preVerificationGas: "0x10000",
            maxFeePerGas: "0x3b9aca00",
            maxPriorityFeePerGas: "0x3b9aca00",
          },
          "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
        ],
      }),
      signal: AbortSignal.timeout(4_000),
      cache: "no-store",
    });
    const body = (await res.json().catch(() => null)) as {
      result?: { callGasLimit?: string; verificationGasLimit?: string; preVerificationGas?: string };
    } | null;
    const r = body?.result;
    if (!r?.callGasLimit) return null;
    const total = BigInt(r.callGasLimit) + BigInt(r.verificationGasLimit ?? "0x0") + BigInt(r.preVerificationGas ?? "0x0");
    return total > 0n ? total : null;
  } catch {
    return null;
  }
}

/** Test hook: estimation caching is process-global. */
export function resetGasEstimateCacheForTests(): void {
  gasEstimateCache.clear();
}

function compactTokenAmount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1) return value.toFixed(4).replace(/\.?0+$/, "");
  return value.toFixed(6).replace(/\.?0+$/, "");
}

/**
 * Pure deterministic gas routing. Three tiers, evaluated in order:
 * 1. PAYMASTER_TOKEN_DEDUCT - sponsorship is live and the user can cover the action plus a
 *    small gas-denominated top-up in the spent token itself (collected by the treasury in the
 *    same user operation, so the user never needs ETH at all).
 * 2. USER_NATIVE_ETH - the account's own ETH covers the estimated gas with a 15% safety margin
 *    (plus the action amount itself when spending ETH).
 * 3. INSUFFICIENT_GAS - neither tier can execute; the UI must block with a Receive ETH path
 *    instead of failing onchain.
 */
export function resolveGasPreflight(input: {
  actionType: GasActionType;
  spentTokenSymbol: string;
  spentTokenDecimals: number;
  spentTokenPriceUsd: number;
  actionAmount: number;
  spentTokenBalance: number;
  userEthBalance: number;
  usdcBalance?: number;
  ethPriceUsd: number;
  paymasterAvailable: boolean;
  paymasterEthBalance: number;
  treasuryAddress: Address | null;
  /** Live gas-cost estimate from estimateActionGasCostEth. Required - never silently the constant. */
  estimatedGasEth: number;
}): GasPreflightResult {
  const estimatedGasEth = input.estimatedGasEth;
  const usdNumber = Math.max(0.01, estimatedGasEth * input.ethPriceUsd);
  const usd = usdNumber.toFixed(2);
  const base = {
    estimatedGasEth: String(estimatedGasEth),
    estimatedGasUsd: usd,
    treasuryAddress: input.treasuryAddress,
  };

  // A spend of native ETH itself is never eligible for sponsorship: the relayer top-up would land
  // as sweepable ETH in the same account the action drains, so sponsoring it is a gift, not gas.
  const ethSpentNatively = input.spentTokenSymbol === "ETH";
  if (!ethSpentNatively && input.paymasterAvailable && input.paymasterEthBalance >= estimatedGasEth * 2 && input.treasuryAddress) {
    if (input.spentTokenPriceUsd > 0) {
      const gasFeeInToken = (usdNumber * 1.03) / input.spentTokenPriceUsd;
      const fitsOnTop = input.spentTokenBalance >= input.actionAmount + gasFeeInToken;
      // Direct sends support `deducted_from_amount`, so a 100% Max USDC withdrawal with 0 ETH
      // deducts gas from the transfer amount instead of blocking the user with INSUFFICIENT_GAS.
      const fitsDeductedSend =
        input.actionType === "send" &&
        input.spentTokenBalance >= input.actionAmount &&
        input.actionAmount > gasFeeInToken;
      if (fitsOnTop || fitsDeductedSend) {
        const compact = compactTokenAmount(gasFeeInToken);
        let gasFeeTokenUnits: string;
        try {
          gasFeeTokenUnits = parseUnits(gasFeeInToken.toFixed(input.spentTokenDecimals), input.spentTokenDecimals).toString();
        } catch {
          gasFeeTokenUnits = "0";
        }
        return {
          ...base,
          route: "PAYMASTER_TOKEN_DEDUCT",
          canExecute: true,
          gasFeeTokenAmount: compact,
          gasFeeTokenUnits,
          gasFeeTokenSymbol: input.spentTokenSymbol,
          displayFee: `~$${usd} (${compact} ${input.spentTokenSymbol})`,
          message: null,
        };
      }
    }
    // Selling 100% of a stock leaves nothing in the spent token for the gas deduction - but the
    // deduction can land in USDC instead whenever the account holds enough, since the treasury
    // reimbursement is just one more ERC-20 transfer in the same batch.
    if (input.spentTokenSymbol !== "USDC" && (input.usdcBalance ?? 0) >= usdNumber * 1.03) {
      const gasFeeInUsdc = usdNumber * 1.03;
      const compact = compactTokenAmount(gasFeeInUsdc);
      let gasFeeTokenUnits: string;
      try {
        gasFeeTokenUnits = parseUnits(gasFeeInUsdc.toFixed(6), 6).toString();
      } catch {
        gasFeeTokenUnits = "0";
      }
      return {
        ...base,
        route: "PAYMASTER_TOKEN_DEDUCT",
        canExecute: true,
        gasFeeTokenAmount: compact,
        gasFeeTokenUnits,
        gasFeeTokenSymbol: "USDC",
        displayFee: `~$${usd} (${compact} USDC)`,
        message: null,
      };
    }
  }

  const ethNeeded = (input.spentTokenSymbol === "ETH" ? input.actionAmount : 0) + estimatedGasEth * 1.15;
  if (input.userEthBalance >= ethNeeded) {
    return {
      ...base,
      route: "USER_NATIVE_ETH",
      canExecute: true,
      gasFeeTokenAmount: null,
      gasFeeTokenUnits: null,
      gasFeeTokenSymbol: null,
      displayFee: `~$${usd} ETH`,
      message: null,
    };
  }

  return {
    ...base,
    route: "INSUFFICIENT_GAS",
    canExecute: false,
    gasFeeTokenAmount: null,
    gasFeeTokenUnits: null,
    gasFeeTokenSymbol: null,
    displayFee: `~$${usd} ETH`,
    message: `Not enough ETH on Base for network gas (~$${usd}). Add ETH on Base to continue.`,
  };
}

// 60-second cached paymaster probe: an org-disabled paymaster answers -32002 on every call, so
// probing once a minute keeps Tier 1 honest without adding latency to the hot path.
const PAYMASTER_PROBE_TTL_MS = 60_000;
const paymasterProbeCache: { at: number; available: boolean } = { at: 0, available: false };

export async function probePaymasterAvailability(): Promise<boolean> {
  const url = process.env.CDP_PAYMASTER_URL?.trim();
  if (!url) {
    paymasterProbeCache.at = Date.now();
    paymasterProbeCache.available = false;
    return false;
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "pm_getPaymasterStubData",
        params: [
          {
            sender: "0x0000000000000000000000000000000000000001",
            nonce: "0x0",
            callData: "0x",
            callGasLimit: "0x10000",
            verificationGasLimit: "0x10000",
            preVerificationGas: "0x10000",
            maxFeePerGas: "0x3b9aca00",
            maxPriorityFeePerGas: "0x3b9aca00",
          },
          "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
          "0x2105",
          {},
        ],
      }),
      signal: AbortSignal.timeout(4_000),
      cache: "no-store",
    });
    const body = (await res.json().catch(() => null)) as { error?: { code?: number }; result?: unknown } | null;
    // Strictly fail closed: only a clean JSON-RPC result proves sponsorship is live. An org-disabled
    // paymaster (-32002), a rejected stub shape (-32602), or any other error answer must never
    // select Tier 1.
    paymasterProbeCache.available = res.ok && !body?.error && Boolean(body?.result);
  } catch {
    paymasterProbeCache.available = false;
  }
  paymasterProbeCache.at = Date.now();
  return paymasterProbeCache.available;
}

export async function isPaymasterSponsorshipLive(): Promise<boolean> {
  if (Date.now() - paymasterProbeCache.at < PAYMASTER_PROBE_TTL_MS) return paymasterProbeCache.available;
  return probePaymasterAvailability();
}

// 30-second cached backend relayer balance: when the managed CDP paymaster is org-disabled,
// the relayer EOA is the sponsorship path (it tops up smart accounts whose batch atomically
// reimburses gas in the spent token), so its live ETH balance is the Tier 1 availability signal.
const RELAYER_PROBE_TTL_MS = 30_000;
const relayerProbeCache: { at: number; balance: number } = { at: 0, balance: 0 };

function relayerAddressFromEnv(): Address | null {
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  if (!raw) return null;
  try {
    const key = (raw.startsWith("0x") ? raw : `0x${raw}`) as `0x${string}`;
    return privateKeyToAccount(parseHexPrivateKey(key, "RELAYER_PRIVATE_KEY")).address;
  } catch {
    return null;
  }
}

export async function readBackendRelayerEthBalance(): Promise<number> {
  if (Date.now() - relayerProbeCache.at < RELAYER_PROBE_TTL_MS) return relayerProbeCache.balance;
  const address = relayerAddressFromEnv();
  if (!address) {
    relayerProbeCache.at = Date.now();
    relayerProbeCache.balance = 0;
    return 0;
  }
  try {
    const wei = await getBaseMainnetClient().getBalance({ address });
    relayerProbeCache.balance = Number(formatUnits(wei, 18));
  } catch {
    // Transient RPC failure: keep the last known balance rather than falsely disabling Tier 1,
    // except on the very first read where zero is the only honest answer.
    if (relayerProbeCache.at === 0) relayerProbeCache.balance = 0;
  }
  relayerProbeCache.at = Date.now();
  return relayerProbeCache.balance;
}

function treasuryAddressFromEnv(): Address | null {
  // Fails closed: a missing or conflicting treasury throws EnvironmentConfigError, which the
  // guarded route layer answers with 503 - sponsored mainnet gas can never silently skip the
  // reimbursement transfer to an unset treasury.
  return mainnetTreasuryAddress();
}

/**
 * Live pre-flight: one parallel batch reads the shared 15s Multicall3 portfolio cache (zero
 * extra RPC on a warm Home load), the shared 45s ETH-USD cache, and the 60s paymaster probe,
 * then runs the pure deterministic tier resolution.
 */
export async function computeLiveGasPreflight(input: {
  actionType: GasActionType;
  spentTokenSymbol: string;
  amount: string;
  walletAddress: Address;
  userId?: string;
}): Promise<GasPreflightResult> {
  const symbol = input.spentTokenSymbol.trim().toUpperCase();
  const meta = swapAssetMeta(symbol);
  const isEth = symbol === "ETH";
  const decimals = isEth ? 18 : (meta?.decimals ?? 6);

  // Stock reimbursement pricing comes from the live DEX market price or nothing: the static seed
  // fallback in swapAssetMeta exists for offline dev rendering, and using it to size a real money
  // transfer would drift with the market in whichever direction favors the spender. No fresh
  // price means no sponsored deduction in that token - the user can still pay their own gas.
  const stockContract = !isEth && symbol !== "USDC" ? (meta?.address ?? null) : null;

  const [portfolio, ethPriceUsd, managedPaymasterLive, relayerEthBalance, relayerCapOk, estimatedGasEth, stockPriceUsd] = await Promise.all([
    readBasePortfolioBalances(input.walletAddress).catch((error) => {
      log.warn("gas preflight portfolio read failed", { error: error instanceof Error ? error.message.slice(0, 160) : String(error) });
      return null;
    }),
    // Treasury reimbursement math may only ever use a price observed within the freshness bound -
    // a stale or fallback ETH price mis-sizes real money movement in whichever direction favors
    // the spender. Null here degrades Tier 1 to unavailable rather than pricing gas wrong.
    freshEthUsdPriceUsd().catch(() => null),
    isPaymasterSponsorshipLive().catch(() => false),
    readBackendRelayerEthBalance().catch(() => 0),
    isRelayerGasTopUpEligible({ userId: input.userId, smartAccountAddress: input.walletAddress }).catch(() => false),
    estimateActionGasCostEth(input.actionType).catch(() => FALLBACK_GAS_ETH[input.actionType]),
    stockContract ? freshTokenizedStockMarketPriceUsd(stockContract).catch(() => null) : Promise.resolve(null),
  ]);

  const spentTokenBalance = (() => {
    if (!portfolio) throw new Error("Base portfolio unavailable");
    if (symbol === "USDC") return portfolio.usdcNumber;
    if (isEth) return portfolio.ethNumber;
    return portfolio.stocks[symbol] ?? 0;
  })();
  const freshEth = typeof ethPriceUsd === "number" ? ethPriceUsd : null;
  const spentTokenPriceUsd = isEth ? (freshEth ?? 0) : (symbol === "USDC" ? 1 : (stockPriceUsd ?? 0));
  const actionAmount = Number(input.amount);
  // Without a fresh ETH price the gas deduction cannot be denominated in any token at all, so
  // sponsorship is unavailable regardless of what the paymaster or relayer could do.
  const pricingLive = freshEth !== null && freshEth > 0 && (symbol === "USDC" || isEth || stockPriceUsd !== null);

  return resolveGasPreflight({
    actionType: input.actionType,
    spentTokenSymbol: symbol,
    spentTokenDecimals: decimals,
    spentTokenPriceUsd,
    actionAmount: Number.isFinite(actionAmount) ? actionAmount : 0,
    spentTokenBalance,
    userEthBalance: portfolio?.ethNumber ?? 0,
    usdcBalance: portfolio?.usdcNumber ?? 0,
    ethPriceUsd: freshEth ?? 0,
    // Sponsorship is live when either the managed CDP paymaster answers cleanly or the backend
    // relayer EOA holds enough ETH above its 0.00506 ETH reserve floor AND the user/account is
    // still under the 3/day and 10 lifetime top-up caps enforced in cdp.ts.
    paymasterAvailable: pricingLive && (managedPaymasterLive || (relayerEthBalance >= RELAYER_TOP_UP_MIN_BALANCE_ETH && relayerCapOk)),
    paymasterEthBalance: managedPaymasterLive ? 1 : relayerEthBalance,
    treasuryAddress: treasuryAddressFromEnv(),
    estimatedGasEth,
  });
}

/** Human-readable formatter shared with the API layer for exact decimal-string balances. */
export function formatTokenUnits(units: bigint, decimals: number): string {
  return formatUnits(units, decimals);
}

/** Actual-vs-estimated divergence beyond which the drift alert fires (either direction). */
export const GAS_DRIFT_ALERT_THRESHOLD = 0.3;

/**
 * Post-execution gas drift check, fire-and-forget. The reimbursement was sized from the estimate;
 * when the chain actually charges far more the treasury systematically under-collects, and far
 * less means users overpay - both are operational drift worth paging on. Deduped per action type
 * through the shared alert lease.
 */
export function reportGasEstimateDrift(input: {
  actionType: GasActionType;
  estimatedGasEth: number;
  txHash: `0x${string}`;
}): void {
  void (async () => {
    try {
      const receipt = await getBaseMainnetClient().getTransactionReceipt({ hash: input.txHash });
      if (!receipt) return;
      const actualWei = receipt.gasUsed * receipt.effectiveGasPrice;
      const actualEth = Number(actualWei) / 1e18;
      const estimated = input.estimatedGasEth;
      if (!Number.isFinite(estimated) || estimated <= 0 || actualEth <= 0) return;
      const drift = Math.abs(actualEth - estimated) / estimated;
      if (drift <= GAS_DRIFT_ALERT_THRESHOLD) return;
      const { sendAlerts } = await import("./alerts");
      const { db } = await import("@/db/client");
      void sendAlerts(
        db(),
        [
          {
            key: `fazer-gas-drift:${input.actionType}`,
            text: `Gas estimate drift on ${input.actionType}: estimated ${estimated.toFixed(8)} ETH, actual ${actualEth.toFixed(8)} ETH (${(drift * 100).toFixed(0)}% divergence, tx ${input.txHash})`,
          },
        ],
        { webhookUrl: process.env.ALERT_WEBHOOK_URL },
      ).catch((err) => log.error("gas drift alert failed", { error: String(err) }));
    } catch (error) {
      log.warn("gas drift check skipped", { error: error instanceof Error ? error.message.slice(0, 120) : String(error) });
    }
  })();
}
