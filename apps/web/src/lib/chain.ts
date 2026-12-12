import { createPublicClient, formatUnits, parseUnits, type Address, type Chain } from "viem";
import { arcTestnet, base } from "viem/chains";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { ALCHEMY_SLUG_BY_CHAIN, MAINNET_ALCHEMY_SLUG_BY_CHAIN, evmFallbackTransport, evmRpcEndpoints } from "./rpc";

/** The only chain at launch. */
export const chain = arcTestnet;

/** Circle's name for the same chain. */
export const CIRCLE_BLOCKCHAIN = "ARC-TESTNET" as const;

/** USDC on Arc: the ERC-20 view (6 decimals) of the native gas token, which reads 18 decimals natively. */
export const USDC_ADDRESS = "0x3600000000000000000000000000000000000000" as const;
/** Base mainnet USDC: the native Circle-issued ERC-20, not the bridged DbC variant. */
export const BASE_MAINNET_USDC_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
export const USDC_DECIMALS = 6;

/** Arc mainnet. This chain definition is local because the installed viem version predates it. */
export const arcMainnet = {
  id: 5042,
  name: "Arc",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.arc.io"] } },
} satisfies Chain;

export function chainForMode(input: unknown = "mainnet"): Chain {
  return parseNetworkMode(input) === "testnet" ? arcTestnet : base;
}

/** The USDC contract for a mode: Arc's native-gas USDC on testnet, Base mainnet USDC on mainnet. */
export function usdcAddressForMode(input: unknown = "mainnet"): Address {
  return parseNetworkMode(input) === "testnet" ? USDC_ADDRESS : BASE_MAINNET_USDC_ADDRESS;
}

/** The primary (home) chain for a mode: Arc on testnet, Base on mainnet. */
export function primaryChainIdForMode(input: unknown = "mainnet"): "arc" | "base" {
  return parseNetworkMode(input) === "testnet" ? "arc" : "base";
}

export function circleBlockchainForMode(input: unknown = "mainnet"): "BASE" | "ARC-TESTNET" {
  return parseNetworkMode(input) === "testnet" ? "ARC-TESTNET" : "BASE";
}

/**
 * Arc testnet's endpoint plan in failover order: the paid Alchemy URL (ARC_PAID_RPC_URL) leads
 * when configured, the free ARC_RPC_URL demotes to the first fallback, then the shared backup
 * tiers and the official public RPC.
 */
export function arcRpcEndpoints(opts: { rpcUrl?: string; env?: Record<string, string | undefined> } = {}) {
  const env = opts.env ?? process.env;
  return evmRpcEndpoints({
    chainId: chain.id,
    alchemySlug: ALCHEMY_SLUG_BY_CHAIN.arc,
    paidUrl: env.ARC_PAID_RPC_URL?.trim() || undefined,
    primaryUrl: opts.rpcUrl ?? env.ARC_RPC_URL,
    officialUrls: chain.rpcUrls.default.http,
    env,
  });
}

/**
 * Arc mainnet's paid Alchemy endpoint. No mainnet chain config ships yet; when it does this
 * env is already provisioned as that chain's tier 1.
 */
export function arcMainnetRpcUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.ARC_MAINNET_RPC_URL?.trim() || undefined;
}

/** Mainnet Arc endpoints never inherit ARC_RPC_URL or ARC_PAID_RPC_URL, which are testnet settings. */
export function arcMainnetRpcEndpoints(opts: { rpcUrl?: string; env?: Record<string, string | undefined> } = {}) {
  const env = opts.env ?? process.env;
  return evmRpcEndpoints({
    chainId: arcMainnet.id,
    alchemySlug: "arc-mainnet",
    paidUrl: (opts.rpcUrl ?? env.ARC_MAINNET_RPC_URL?.trim()) || undefined,
    primaryUrl: env.ARC_MAINNET_PUBLIC_RPC_URL?.trim() || undefined,
    officialUrls: arcMainnet.rpcUrls.default.http,
    env,
  });
}

export function arcRpcEndpointsForMode(input: unknown = "mainnet", opts: { rpcUrl?: string; env?: Record<string, string | undefined> } = {}) {
  return parseNetworkMode(input) === "testnet" ? arcRpcEndpoints(opts) : arcMainnetRpcEndpoints(opts);
}

/** Base mainnet endpoints: the paid URL (BASE_MAINNET_RPC_URL or legacy BASE_RPC_URL) leads when set. */
export function baseMainnetRpcEndpoints(opts: { rpcUrl?: string; env?: Record<string, string | undefined> } = {}) {
  const env = opts.env ?? process.env;
  return evmRpcEndpoints({
    chainId: base.id,
    alchemySlug: MAINNET_ALCHEMY_SLUG_BY_CHAIN.base,
    paidUrl: (opts.rpcUrl?.trim() || env.BASE_MAINNET_RPC_URL?.trim() || env.BASE_PAID_RPC_URL?.trim() || env.BASE_RPC_URL?.trim()) || undefined,
    officialUrls: base.rpcUrls.default.http,
    env,
  });
}

export function publicClient(rpcUrl?: string) {
  const transport = evmFallbackTransport(arcRpcEndpoints({ rpcUrl }));
  return createPublicClient({ chain, transport });
}

export function publicClientForMode(input: unknown = "mainnet", rpcUrl?: string) {
  const mode: NetworkMode = parseNetworkMode(input);
  const selectedChain = chainForMode(mode);
  const transport = evmFallbackTransport(
    mode === "mainnet" ? baseMainnetRpcEndpoints({ rpcUrl }) : arcRpcEndpoints({ rpcUrl }),
  );
  return createPublicClient({ chain: selectedChain, transport });
}

/** "12.5" -> 12500000n. Money stays in integer base units everywhere. */
export function parseUsdc(amount: string): bigint {
  return parseUnits(amount, USDC_DECIMALS);
}

export function formatUsdc(units: bigint): string {
  return formatUnits(units, USDC_DECIMALS);
}

/**
 * `44.826206` -> "44.82", `10000` -> "10,000", floored 2-decimal display for
 * limit copy (never scientific, never a 6-decimal tail). Sub-cent dust shows its
 * real digits so "0.0034 left" doesn't read as "0".
 */
export function formatUsdcFloor(units: bigint): string {
  if (units > 0n && units < 10_000n) return formatUsdc(units);
  const cents = units / 10_000n;
  const whole = cents / 100n;
  const frac = cents % 100n;
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac === 0n ? grouped : `${grouped}.${frac.toString().padStart(2, "0")}`;
}

/** "1009.50" -> "1,009.5", thousand separators on an already-formatted decimal string. */
export function commaDecimal(amount: string): string {
  const [int, frac] = amount.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const trimmed = frac?.replace(/0+$/, "");
  return trimmed ? `${grouped}.${trimmed}` : grouped;
}

/** `1,009.5`, USDC units rendered with thousand separators for bot copy. */
export function formatUsdcCommas(units: bigint): string {
  return commaDecimal(formatUsdc(units));
}
