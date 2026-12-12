import { envelopeUnitPriceUsd } from "./spend-pricing";
import { formatUnits, parseUnits, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getBaseMainnetClient } from "@/lib/cdp";
import { parseHexPrivateKey } from "./hot-keys";
import { readBasePortfolioBalances } from "@/lib/base-balances";
import { log } from "@/lib/log";
import { swapAssetMeta } from "@/lib/swap";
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

const ESTIMATED_GAS_ETH: Record<GasActionType, number> = {
  swap: 0.000025,
  vault: 0.000012,
  send: 0.000008,
};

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
}): GasPreflightResult {
  const estimatedGasEth = ESTIMATED_GAS_ETH[input.actionType];
  const usdNumber = Math.max(0.01, estimatedGasEth * input.ethPriceUsd);
  const usd = usdNumber.toFixed(2);
  const base = {
    estimatedGasEth: String(estimatedGasEth),
    estimatedGasUsd: usd,
    treasuryAddress: input.treasuryAddress,
  };

  if (input.paymasterAvailable && input.paymasterEthBalance >= estimatedGasEth * 2 && input.treasuryAddress) {
    if (input.spentTokenPriceUsd > 0) {
      const gasFeeInToken = (usdNumber * 1.03) / input.spentTokenPriceUsd;
      if (input.spentTokenBalance >= input.actionAmount + gasFeeInToken) {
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
}): Promise<GasPreflightResult> {
  const symbol = input.spentTokenSymbol.trim().toUpperCase();
  const meta = swapAssetMeta(symbol);
  const isEth = symbol === "ETH";
  const decimals = isEth ? 18 : (meta?.decimals ?? 6);

  const [portfolio, ethPriceUsd, managedPaymasterLive, relayerEthBalance] = await Promise.all([
    readBasePortfolioBalances(input.walletAddress).catch((error) => {
      log.warn("gas preflight portfolio read failed", { error: error instanceof Error ? error.message.slice(0, 160) : String(error) });
      return null;
    }),
    envelopeUnitPriceUsd("ETH"),
    isPaymasterSponsorshipLive().catch(() => false),
    readBackendRelayerEthBalance().catch(() => 0),
  ]);

  const spentTokenBalance = (() => {
    if (!portfolio) return 0;
    if (symbol === "USDC") return portfolio.usdcNumber;
    if (isEth) return portfolio.ethNumber;
    return portfolio.stocks[symbol] ?? 0;
  })();
  const spentTokenPriceUsd = isEth ? ethPriceUsd : (meta?.price ?? (symbol === "USDC" ? 1 : 0));
  const actionAmount = Number(input.amount);

  return resolveGasPreflight({
    actionType: input.actionType,
    spentTokenSymbol: symbol,
    spentTokenDecimals: decimals,
    spentTokenPriceUsd,
    actionAmount: Number.isFinite(actionAmount) ? actionAmount : 0,
    spentTokenBalance,
    userEthBalance: portfolio?.ethNumber ?? 0,
    usdcBalance: portfolio?.usdcNumber ?? 0,
    ethPriceUsd,
    // Sponsorship is live when either the managed CDP paymaster answers cleanly or the backend
    // relayer EOA holds enough ETH to keep topping up smart accounts (the batch atomically
    // reimburses gas in the spent token, so the user experience is identical either way).
    paymasterAvailable: managedPaymasterLive || relayerEthBalance >= 0.00005,
    paymasterEthBalance: managedPaymasterLive ? 1 : relayerEthBalance,
    treasuryAddress: treasuryAddressFromEnv(),
  });
}

/** Human-readable formatter shared with the API layer for exact decimal-string balances. */
export function formatTokenUnits(units: bigint, decimals: number): string {
  return formatUnits(units, decimals);
}
