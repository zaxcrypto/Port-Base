import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  http,
  isAddress,
  pad,
  parseAbi,
  type Address,
  type Chain,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import {
  getSolanaBridgeRelayerKeypair,
  readSolanaBalances,
  solanaConnection,
  solanaUsdcMintForMode,
} from "./solana-cctp";
import {
  CCTP_CHAIN_LIST,
  CCTP_MAINNET_CHAINS,
  CCTP_TESTNET_CHAINS,
  cctpChainListForMode,
  cctpChainsForMode,
  explorerTxUrl,
  type CctpChainConfig,
  type CctpChainId,
} from "./cctp-chains";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { alchemySlugFor, evmFallbackTransport, evmRpcEndpoints, publicFallbackRpcsFor } from "./rpc";
import { withUpstreamRetry } from "./upstream";

export {
  CCTP_CHAIN_LIST,
  CCTP_MAINNET_CHAINS,
  CCTP_TESTNET_CHAINS,
  cctpChainListForMode,
  cctpChainsForMode,
  explorerTxUrl,
  type CctpChainConfig,
  type CctpChainId,
};

/** Official Circle CCTP V2 canonical EVM Testnet contracts (developers.circle.com). */
export const CCTP_V2_TOKEN_MESSENGER_TESTNET = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA" as const satisfies Address;
export const CCTP_V2_MESSAGE_TRANSMITTER_TESTNET = "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275" as const satisfies Address;
export const IRIS_SANDBOX_BASE_URL = "https://iris-api-sandbox.circle.com" as const;

/** Official Circle CCTP V2 canonical EVM mainnet contracts. */
export const CCTP_V2_TOKEN_MESSENGER_MAINNET = "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d" as const satisfies Address;
export const CCTP_V2_MESSAGE_TRANSMITTER_MAINNET = "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64" as const satisfies Address;
export const IRIS_MAINNET_BASE_URL = "https://iris-api.circle.com" as const;

export function cctpTokenMessengerForMode(input: unknown = "mainnet"): Address {
  return parseNetworkMode(input) === "testnet" ? CCTP_V2_TOKEN_MESSENGER_TESTNET : CCTP_V2_TOKEN_MESSENGER_MAINNET;
}

export function cctpMessageTransmitterForMode(input: unknown = "mainnet"): Address {
  return parseNetworkMode(input) === "testnet" ? CCTP_V2_MESSAGE_TRANSMITTER_TESTNET : CCTP_V2_MESSAGE_TRANSMITTER_MAINNET;
}

export function irisBaseUrlForMode(input: unknown = "mainnet"): string {
  return parseNetworkMode(input) === "testnet" ? IRIS_SANDBOX_BASE_URL : IRIS_MAINNET_BASE_URL;
}

/** Estimated gas units for `MessageTransmitterV2.receiveMessage`. */
export const RECEIVE_MESSAGE_GAS_LIMIT = 200_000n;
/** Backend sponsorship threshold: force manual claim if estimated mint gas > $0.10 USD. */
export const MAX_SPONSORED_GAS_USD = 0.10;

export const tokenMessengerV2Abi = parseAbi([
  "function depositForBurn(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold)",
]);

export const messageTransmitterV2Abi = parseAbi([
  "function receiveMessage(bytes message, bytes attestation) returns (bool success)",
]);

export const ZERO_BYTES32 = "0x0000000000000000000000000000000000000000000000000000000000000000" as const satisfies Hex;

export function addressToBytes32(address: Address): Hex {
  return pad(address.toLowerCase() as Address, { size: 32 });
}

const TESTNET_RPC_ENV_BY_CHAIN: Record<CctpChainId, () => string | undefined> = {
  arc: () => process.env.ARC_RPC_URL || undefined,
  base: () => process.env.BASE_SEPOLIA_RPC_URL || undefined,
  arbitrum: () => process.env.ARB_SEPOLIA_RPC_URL || undefined,
  optimism: () => process.env.OP_SEPOLIA_RPC_URL || undefined,
  avalanche: () => process.env.AVAX_FUJI_RPC_URL || undefined,
  polygon: () => process.env.POLYGON_AMOY_RPC_URL || undefined,
  unichain: () => process.env.UNICHAIN_SEPOLIA_RPC_URL || undefined,
  monad: () => process.env.MONAD_TESTNET_RPC_URL || undefined,
  solana: () => process.env.SOLANA_DEVNET_RPC_URL || undefined,
};

const MAINNET_RPC_ENV_BY_CHAIN: Record<CctpChainId, () => string | undefined> = {
  arc: () => process.env.ARC_MAINNET_RPC_URL || undefined,
  base: () => process.env.BASE_RPC_URL || undefined,
  arbitrum: () => process.env.ARB_RPC_URL || undefined,
  optimism: () => process.env.OP_RPC_URL || undefined,
  avalanche: () => process.env.AVAX_RPC_URL || undefined,
  polygon: () => process.env.POLYGON_RPC_URL || undefined,
  unichain: () => process.env.UNICHAIN_RPC_URL || undefined,
  monad: () => process.env.MONAD_RPC_URL || undefined,
  solana: () => process.env.SOLANA_RPC_URL || undefined,
};

export function rpcUrlFor(chainId: CctpChainId, inputMode: unknown = "mainnet"): string | undefined {
  return (parseNetworkMode(inputMode) === "testnet" ? TESTNET_RPC_ENV_BY_CHAIN : MAINNET_RPC_ENV_BY_CHAIN)[chainId]();
}

/**
 * Paid endpoints that lead the failover plan when configured, ahead of the free `*_RPC_URL`
 * above. Arc mainnet takes ARC_MAINNET_RPC_URL here when its chain config lands.
 */
const PAID_RPC_ENV_BY_CHAIN: Partial<Record<CctpChainId, (mode: NetworkMode, env?: Record<string, string | undefined>) => string | undefined>> = {
  arc: (mode, env = process.env) =>
    (mode === "testnet" ? env.ARC_PAID_RPC_URL : env.ARC_MAINNET_PAID_RPC_URL ?? env.ARC_MAINNET_RPC_URL)?.trim() || undefined,
};

export function rpcEndpointsFor(chainId: CctpChainId, env?: Record<string, string | undefined>, inputMode: unknown = "mainnet") {
  const mode = parseNetworkMode(inputMode);
  const cfg = cctpChainsForMode(mode)[chainId];
  if (cfg.isSolana || !cfg.chain) {
    throw new Error(`${chainId} does not use an EVM RPC transport`);
  }
  return evmRpcEndpoints({
    chainId: cfg.chain.id,
    alchemySlug: alchemySlugFor(chainId, mode),
    paidUrl: PAID_RPC_ENV_BY_CHAIN[chainId]?.(mode, env),
    primaryUrl: env ? undefined : rpcUrlFor(chainId, mode),
    extraUrls: publicFallbackRpcsFor(chainId, mode),
    officialUrls: cfg.chain.rpcUrls.default.http,
    env,
  });
}

export function rpcTransportFor(chainId: CctpChainId, inputMode: unknown = "mainnet") {
  return evmFallbackTransport(rpcEndpointsFor(chainId, undefined, inputMode));
}

export function cctpChainIdFromViemChain(chain?: Chain, inputMode: unknown = "mainnet"): CctpChainId | null {
  if (!chain) return null;
  const found = cctpChainListForMode(inputMode).find((c) => c.chain?.id === chain.id);
  return found?.id ?? null;
}

export function publicClientForViemChain(chain: Chain, explicitRpcUrl?: string, inputMode: unknown = "mainnet") {
  if (explicitRpcUrl) {
    return createPublicClient({ chain, transport: http(explicitRpcUrl, { timeout: 5_000 }) });
  }
  const mode = parseNetworkMode(inputMode);
  const chainId = cctpChainIdFromViemChain(chain, mode);
  if (chainId) {
    return cctpPublicClient(chainId, mode);
  }
  return createPublicClient({
    chain,
    transport: evmFallbackTransport(
      evmRpcEndpoints({ chainId: chain.id, officialUrls: chain.rpcUrls.default.http }),
    ),
  });
}

export function cctpPublicClient(chainId: CctpChainId, inputMode: unknown = "mainnet") {
  const mode = parseNetworkMode(inputMode);
  const cfg = cctpChainsForMode(mode)[chainId];
  if (cfg.isSolana || !cfg.chain) {
    throw new Error(`${chainId} does not use an EVM public client`);
  }
  return createPublicClient({
    chain: cfg.chain,
    transport: rpcTransportFor(chainId, mode),
  });
}

let cachedPrices: { at: number; prices: Record<string, number> } | null = null;

export async function getGasUsdPrices(): Promise<Record<string, number>> {
  if (cachedPrices && Date.now() - cachedPrices.at < 60_000) {
    return cachedPrices.prices;
  }
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=ethereum,avalanche-2,polygon-ecosystem-token,matic-network,solana,monad&vs_currencies=usd",
      { signal: AbortSignal.timeout(4_000) },
    );
    if (res.ok) {
      const json = (await res.json()) as Record<string, { usd?: number }>;
      const polPrice = json["polygon-ecosystem-token"]?.usd ?? json["matic-network"]?.usd ?? 0.25;
      const prices: Record<string, number> = {
        ethereum: json.ethereum?.usd ?? 2500,
        "avalanche-2": json["avalanche-2"]?.usd ?? 20,
        "polygon-ecosystem-token": polPrice,
        "matic-network": polPrice,
        solana: json.solana?.usd ?? 120,
        monad: json.monad?.usd ?? 0.05,
      };
      cachedPrices = { at: Date.now(), prices };
      return prices;
    }
  } catch {
    // fallback below
  }
  return {
    ethereum: 2500,
    "avalanche-2": 20,
    "polygon-ecosystem-token": 0.25,
    "matic-network": 0.25,
    solana: 120,
    monad: 0.05,
  };
}

export function getBridgeRelayerAccount(inputMode: unknown = "mainnet") {
  const mode = parseNetworkMode(inputMode);
  const pk = mode === "testnet"
    ? process.env.BRIDGE_RELAYER_TESTNET_PRIVATE_KEY ?? process.env.BRIDGE_RELAYER_PRIVATE_KEY
    : process.env.BRIDGE_RELAYER_MAINNET_PRIVATE_KEY ?? process.env.BRIDGE_RELAYER_LIVE_PRIVATE_KEY;
  if (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk)) {
    return null;
  }
  return privateKeyToAccount(pk as Hex);
}

export type BridgeForceReason =
  | "high_gas_fee"
  | "relayer_low_gas"
  | "daily_cap_reached"
  | "user_limit_reached"
  | "min_amount_required"
  | "below_minimum"
  | "policy_disabled"
  | "solana_ata_rent"
  | null;

export interface BridgeFeeBreakdown {
  /** Circle Forwarding Service mints on the destination; the forward fee is deducted by Circle. */
  forwarded?: boolean;
  /** maxFee passed to depositForBurnWithHook = forwardFee.med + protocol fee (serialized units). */
  forwardMaxFeeUnits?: string;
  /** forwardFee.med alone, the Circle network fee shown in the UI (serialized units). */
  forwardFeeMedUnits?: string;
  isArcFree: boolean;
  recoverGasFee: boolean;
  platformFeeBps: number;
  gasBufferPct: number;
  sourceGasFeeUsdc?: number;
  sourceGasFeeUnits?: string;
  destGasFeeUsdc?: number;
  destGasFeeUnits?: string;
  gasFeeUsdc: number;
  gasFeeUnits: string;
  platformFeeUsdc: number;
  platformFeeUnits: string;
  fastTransferSupported: boolean;
  fastTransferEnabled: boolean;
  fastFeeBps: number;
  fastFeeUsdc: number;
  fastFeeUnits: string;
  totalFeeUsdc: number;
  totalFeeUnits: string;
  netReceiveUsdc: number;
  netReceiveUnits: string;
  treasuryAvailable: boolean;
}

const SOURCE_GAS_FALLBACKS = {
  approve: 70_000n,
  feeTransfer: 70_000n,
  depositForBurn: 250_000n,
} as const;

/**
 * The native gas (wei) the burn route will spend on the source chain: USDC approve (only when the
 * current allowance is short), the platform-fee USDC transfer (sent after the burn), and
 * `depositForBurn`, padded by 1.3. Tries `estimateGas` first and falls back to conservative limits.
 * On Arc the same wei figure is paid in USDC gas (divide by 1e12 for 6-dec USDC units).
 */
export async function estimateBridgeSourceGasWei(p: {
  sourceChain: CctpChainId;
  walletAddress: Address;
  amountUnits: bigint;
  feeUnits: bigint;
  destinationDomain: number;
  mintRecipientBytes32: Hex;
  maxFeeUnits: bigint;
  minFinalityThreshold: number;
  /** Router path: approve the router for amount+fee and estimate router.bridge, no fee transfer. */
  useRouter?: boolean;
  networkMode?: NetworkMode;
}): Promise<bigint> {
  const mode = parseNetworkMode(p.networkMode);
  const cfg = cctpChainsForMode(mode)[p.sourceChain];
  if (!cfg.chain) throw new Error(`Missing chain config for ${cfg.name}`);
  const client = cctpPublicClient(p.sourceChain, mode);
  const usdc = cfg.usdcAddress as Address;

  const estimate = async (call: {
    to: Address;
    data: `0x${string}`;
    fallback: bigint;
  }): Promise<bigint> => {
    try {
      return await client.estimateGas({
        account: p.walletAddress,
        to: call.to,
        data: call.data,
      });
    } catch {
      return call.fallback;
    }
  };

  const spender = p.useRouter && cfg.bridgeRouter ? cfg.bridgeRouter : cctpTokenMessengerForMode(mode);
  const approveData = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [spender, p.useRouter ? p.amountUnits + p.feeUnits : p.amountUnits],
  });
  const transferData = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [p.walletAddress, p.feeUnits],
  });
  const routerBurnData =
    p.useRouter && cfg.bridgeRouter
      ? encodeFunctionData({
          abi: bridgeRouterAbi,
          functionName: "bridge",
          args: [
            p.amountUnits,
            p.feeUnits,
            p.destinationDomain,
            p.mintRecipientBytes32,
            p.maxFeeUnits,
            p.minFinalityThreshold,
            "0x",
          ],
        })
      : undefined;
  const burnData = encodeFunctionData({
    abi: tokenMessengerV2Abi,
    functionName: "depositForBurn",
    args: [
      p.amountUnits,
      p.destinationDomain,
      p.mintRecipientBytes32,
      usdc,
      ZERO_BYTES32,
      p.maxFeeUnits,
      p.minFinalityThreshold,
    ],
  });

  const [gasPrice, allowance, approveGas, feeGas, burnGas] = await Promise.all([
    client.getGasPrice(),
    client
      .readContract({
        address: usdc,
        abi: erc20Abi,
        functionName: "allowance",
        args: [p.walletAddress, spender],
      })
      .catch(() => 0n),
    estimate({ to: usdc, data: approveData, fallback: SOURCE_GAS_FALLBACKS.approve }),
    !p.useRouter && p.feeUnits > 0n
      ? estimate({ to: usdc, data: transferData, fallback: SOURCE_GAS_FALLBACKS.feeTransfer })
      : Promise.resolve(0n),
    routerBurnData && cfg.bridgeRouter
      ? estimate({
          to: cfg.bridgeRouter,
          data: routerBurnData,
          fallback: SOURCE_GAS_FALLBACKS.depositForBurn + SOURCE_GAS_FALLBACKS.feeTransfer,
        })
      : estimate({
          to: cctpTokenMessengerForMode(mode),
          data: burnData,
          fallback: SOURCE_GAS_FALLBACKS.depositForBurn,
        }),
  ]);

  // Arc drops transactions priced below 20 gwei; the quote elsewhere floors at 25 gwei.
  const effectiveGasPrice =
    p.sourceChain === "arc" && gasPrice < 25_000_000_000n ? 25_000_000_000n : gasPrice;

  const neededUnits = p.useRouter ? p.amountUnits + p.feeUnits : p.amountUnits;
  const totalGas = (allowance >= neededUnits ? 0n : approveGas) + feeGas + burnGas;
  return (totalGas * effectiveGasPrice * 130n) / 100n;
}

export const bridgeRouterAbi = parseAbi([
  "function bridge(uint256 amount, uint256 fee, uint32 destinationDomain, bytes32 mintRecipient, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)",
  "function paused() view returns (bool)",
  "function feeBps() view returns (uint256)",
  "function flatFeeCap() view returns (uint256)",
]);

/** On-chain router config read for the router-vs-legacy decision; null on any RPC failure. */
export async function readBridgeRouterConfig(
  sourceChain: CctpChainId,
  inputMode: unknown = "mainnet",
): Promise<{ paused: boolean; feeBps: bigint; flatFeeCap: bigint } | null> {
  const mode = parseNetworkMode(inputMode);
  const router = cctpChainsForMode(mode)[sourceChain].bridgeRouter;
  if (!router) return null;
  try {
    const client = cctpPublicClient(sourceChain, mode);
    const [paused, feeBps, flatFeeCap] = await Promise.all([
      client.readContract({ address: router, abi: bridgeRouterAbi, functionName: "paused" }),
      client.readContract({ address: router, abi: bridgeRouterAbi, functionName: "feeBps" }),
      client.readContract({ address: router, abi: bridgeRouterAbi, functionName: "flatFeeCap" }),
    ]);
    return { paused, feeBps, flatFeeCap };
  } catch {
    return null;
  }
}

/** The exact cap the contract enforces: fee <= amount * feeBps / 10_000 + flatFeeCap. */
export function routerFeeWithinCap(
  amountUnits: bigint,
  feeUnits: bigint,
  feeBps: bigint,
  flatFeeCap: bigint,
): boolean {
  return feeUnits <= (amountUnits * feeBps) / 10_000n + flatFeeCap;
}

/**
 * The router path requires the deployment to exist, not be paused, and to accept the fee, any
 * failure or mismatch falls back to the legacy approve+burn+fee-transfer sequence.
 */
export async function resolveBridgeRouter(
  sourceChain: CctpChainId,
  amountUnits: bigint,
  feeUnits: bigint,
  inputMode: unknown = "mainnet",
  readConfig: (
    chain: CctpChainId,
    mode?: NetworkMode,
  ) => Promise<{ paused: boolean; feeBps: bigint; flatFeeCap: bigint } | null> =
    readBridgeRouterConfig,
): Promise<Address | null> {
  const mode = parseNetworkMode(inputMode);
  const router = cctpChainsForMode(mode)[sourceChain].bridgeRouter;
  if (!router) return null;
  const cfg = await readConfig(sourceChain, mode);
  if (!cfg || cfg.paused) return null;
  if (!routerFeeWithinCap(amountUnits, feeUnits, cfg.feeBps, cfg.flatFeeCap)) return null;
  return router;
}

/** Circle `abiParameters` for `bridge(uint256,uint256,uint32,bytes32,uint256,uint32,bytes)`. */
export function bridgeRouterCallArgs(p: {
  amountUnits: bigint;
  feeUnits: bigint;
  destinationDomain: number;
  mintRecipientBytes32: Hex;
  maxFeeUnits: bigint;
  minFinalityThreshold: number;
  hookData?: Hex;
}): string[] {
  return [
    p.amountUnits.toString(),
    p.feeUnits.toString(),
    p.destinationDomain.toString(),
    p.mintRecipientBytes32,
    p.maxFeeUnits.toString(),
    p.minFinalityThreshold.toString(),
    p.hookData ?? "0x",
  ];
}

export interface BridgeGasQuote {
  destChain: CctpChainId;
  /** Circle Forwarding Service handles the destination mint (no relayer or user dest gas). */
  forwarded?: boolean;
  /** Solana destination recipient has no USDC ATA yet (forward hook must request ATA creation). */
  solanaAtaMissing?: boolean;
  gasSymbol: string;
  estimatedGasNative: string;
  /** Estimated mint cost in native base units (wei on EVM, lamports on Solana), serialized. */
  estimatedGasWei?: string;
  /** Estimated source burn cost in native base units (wei on EVM, lamports on Solana), serialized. */
  estimatedSourceGasWei?: string;
  estimatedFeeUsd: number;
  relayerBalanceUsd?: number;
  /** Relayer native balance in base units (wei/lamports), serialized. */
  relayerBalanceWei?: string;
  isHighGasFee: boolean;
  relayerHasGas: boolean;
  sourceRelayerHasGas?: boolean;
  arcQuota?: {
    used: number;
    limit: number;
    remaining: number;
    isFreeAvailable: boolean;
  };
  quoteToken?: string;
  forceManualClaim: boolean;
  forceReason: BridgeForceReason;
  policyMessage?: string;
  bridgeDisabled?: boolean;
  userGasBalanceNative: string;
  /** The checked wallet's native balance in base units (wei/lamports), serialized. */
  userGasBalanceWei?: string;
  userHasEnoughGas: boolean;
  standardFinalityThreshold: number;
  feeBreakdown?: BridgeFeeBreakdown;
}

export async function getBridgeGasQuote(
  destChainId: CctpChainId,
  userAddress?: string | null,
  inputMode: unknown = "mainnet",
): Promise<BridgeGasQuote> {
  const mode = parseNetworkMode(inputMode);
  const cfg = cctpChainsForMode(mode)[destChainId];
  if (cfg.isSolana) {
    const conn = solanaConnection(mode);
    const solRelayer = getSolanaBridgeRelayerKeypair(mode);
    const recipientAta = userAddress
      ? (() => {
        try {
          return getAssociatedTokenAddressSync(
            solanaUsdcMintForMode(mode),
            new PublicKey(userAddress),
            true,
          );
        } catch {
          return null;
        }
      })()
      : null;

    const [prices, relayerLamports, solBal, usedNonceRent, ataRent, ataInfo] = await Promise.all([
      getGasUsdPrices(),
      solRelayer
        ? conn.getBalance(solRelayer.publicKey, "confirmed").catch(() => 0)
        : Promise.resolve(0),
      userAddress
        ? readSolanaBalances(userAddress, mode).catch(() => ({ usdc: 0, usdcUnits: 0n, gas: 0 }))
        : Promise.resolve({ usdc: 0, usdcUnits: 0n, gas: 0 }),
      // CCTP receiveMessage creates a permanent `used_nonce` PDA (~90 bytes) on Solana
      conn.getMinimumBalanceForRentExemption(90).catch(() => 1_517_280),
      // SPL Token Account (165 bytes) rent if recipient does not have a USDC ATA yet
      conn.getMinimumBalanceForRentExemption(165).catch(() => 2_039_280),
      recipientAta
        ? conn.getAccountInfo(recipientAta, "confirmed").catch(() => ({}))
        : Promise.resolve({}),
    ]);

    const baseTxLamports = 10_000; // 2 signatures / priority fee cushion
    const needsAtaRent = recipientAta !== null && ataInfo === null;
    const totalLamports = baseTxLamports + usedNonceRent + (needsAtaRent ? ataRent : 0);
    const estimatedSol = totalLamports / 1_000_000_000;
    const minRelayerSol = Math.max(0.005, estimatedSol * 1.5);
    const solUsd = prices.solana ?? cfg.fallbackUsdPrice;
    const estimatedFeeUsd = estimatedSol * solUsd;
    const MIN_RELAYER_GAS_RESERVE_USD = 10;
    const relayerSol = relayerLamports / 1_000_000_000;
    const relayerBalanceUsd = Number((relayerSol * solUsd).toFixed(2));
    const isHighGasFee = estimatedFeeUsd > MAX_SPONSORED_GAS_USD;
    const relayerHasGas = Boolean(
      solRelayer && relayerSol >= minRelayerSol && relayerBalanceUsd >= MIN_RELAYER_GAS_RESERVE_USD,
    );
    const forceManualClaim = isHighGasFee || !relayerHasGas;
    const forceReason = isHighGasFee ? "high_gas_fee" : !relayerHasGas ? "relayer_low_gas" : null;
    const userHasEnoughGas = userAddress ? solBal.gas >= minRelayerSol : true;
    return {
      destChain: destChainId,
      gasSymbol: cfg.gasSymbol,
      estimatedGasNative: estimatedSol.toFixed(6),
      estimatedGasWei: totalLamports.toString(),
      estimatedFeeUsd,
      relayerBalanceUsd,
      relayerBalanceWei: relayerLamports.toString(),
      isHighGasFee,
      relayerHasGas,
      forceManualClaim,
      forceReason,
      userGasBalanceNative: solBal.gas.toFixed(6),
      userGasBalanceWei: BigInt(Math.round(solBal.gas * 1_000_000_000)).toString(),
      userHasEnoughGas,
      standardFinalityThreshold: 2000,
    };
  }

  const client = cctpPublicClient(destChainId, mode);
  const relayer = getBridgeRelayerAccount(mode);
  const evmUserAddress = userAddress && isAddress(userAddress) ? (userAddress as Address) : null;

  const [gasPrice, prices, relayerBalance, userBalance] = await Promise.all([
    client.getGasPrice(),
    getGasUsdPrices(),
    relayer ? client.getBalance({ address: relayer.address }) : Promise.resolve(0n),
    evmUserAddress ? client.getBalance({ address: evmUserAddress }) : Promise.resolve(0n),
  ]);

  // Arc Testnet drops transactions below 20 gwei silently
  const effectiveGasPrice = destChainId === "arc" && gasPrice < 20_000_000_000n ? 25_000_000_000n : gasPrice;
  const estimatedGasWei = effectiveGasPrice * RECEIVE_MESSAGE_GAS_LIMIT;
  const estimatedGasNativeNum = Number(formatUnits(estimatedGasWei, 18));
  const usdPrice = cfg.coingeckoId ? (prices[cfg.coingeckoId] ?? cfg.fallbackUsdPrice) : cfg.fallbackUsdPrice;
  const estimatedFeeUsd = estimatedGasNativeNum * usdPrice;

  const MIN_RELAYER_GAS_RESERVE_USD = 10;
  const MIN_RELAYER_TX_RUNWAY = 25n;
  const isHighGasFee = estimatedFeeUsd > MAX_SPONSORED_GAS_USD;
  const minRequiredForRelayer = (estimatedGasWei * 120n) / 100n;
  const hasTxRunway = estimatedGasWei > 0n && relayerBalance >= estimatedGasWei * MIN_RELAYER_TX_RUNWAY;
  const relayerBalanceNativeNum = Number(formatUnits(relayerBalance, 18));
  const relayerBalanceUsd = Number((relayerBalanceNativeNum * usdPrice).toFixed(2));
  const relayerHasGas = Boolean(
    relayer &&
      relayerBalance >= minRequiredForRelayer &&
      (relayerBalanceUsd >= MIN_RELAYER_GAS_RESERVE_USD || hasTxRunway),
  );
  const forceManualClaim = isHighGasFee || !relayerHasGas;
  const forceReason = isHighGasFee ? "high_gas_fee" : !relayerHasGas ? "relayer_low_gas" : null;

  const userHasEnoughGas = userAddress ? userBalance >= estimatedGasWei : true;

  return {
    destChain: destChainId,
    gasSymbol: cfg.gasSymbol,
    estimatedGasNative: estimatedGasNativeNum.toFixed(6),
    estimatedGasWei: estimatedGasWei.toString(),
    estimatedFeeUsd,
    relayerBalanceUsd,
    relayerBalanceWei: relayerBalance.toString(),
    isHighGasFee,
    relayerHasGas,
    forceManualClaim,
    forceReason,
    userGasBalanceNative: Number(formatUnits(userBalance, 18)).toFixed(6),
    userGasBalanceWei: userBalance.toString(),
    userHasEnoughGas,
    standardFinalityThreshold: 2000,
  };
}

export const CIRCLE_BLOCKCHAIN_BY_CCTP_TESTNET = {
  arc: "ARC-TESTNET",
  base: "BASE-SEPOLIA",
  arbitrum: "ARB-SEPOLIA",
  optimism: "OP-SEPOLIA",
  avalanche: "AVAX-FUJI",
  polygon: "MATIC-AMOY",
  unichain: "UNI-SEPOLIA",
  monad: "MONAD-TESTNET",
  solana: "SOL-DEVNET",
} as const;

export const CIRCLE_BLOCKCHAIN_BY_CCTP_MAINNET = {
  arc: "ARC",
  base: "BASE",
  arbitrum: "ARB",
  optimism: "OP",
  avalanche: "AVAX",
  polygon: "MATIC",
  unichain: "UNI",
  monad: "MONAD",
  solana: "SOL",
} as const;

/** Testnet mapping kept under the historical export for legacy callers; pass a mode for money paths. */
export const CIRCLE_BLOCKCHAIN_BY_CCTP = CIRCLE_BLOCKCHAIN_BY_CCTP_TESTNET;

export function circleBlockchainForCctp(
  chainId: CctpChainId,
  inputMode: unknown = "mainnet",
): (typeof CIRCLE_BLOCKCHAIN_BY_CCTP_TESTNET)[CctpChainId] | (typeof CIRCLE_BLOCKCHAIN_BY_CCTP_MAINNET)[CctpChainId] {
  return parseNetworkMode(inputMode) === "testnet"
    ? CIRCLE_BLOCKCHAIN_BY_CCTP_TESTNET[chainId]
    : CIRCLE_BLOCKCHAIN_BY_CCTP_MAINNET[chainId];
}

const CHAIN_BALANCE_CACHE_TTL_MS = 15_000;
const CHAIN_BALANCE_CACHE_MAX_ENTRIES = 5_000;
type ChainBalance = { usdc: number; usdcUnits: bigint; gas: number };
const chainBalanceCache = new Map<string, { promise: Promise<ChainBalance>; at: number; settled: boolean }>();

function pruneChainBalanceCache(): void {
  if (chainBalanceCache.size <= CHAIN_BALANCE_CACHE_MAX_ENTRIES) return;
  const now = Date.now();
  for (const [key, entry] of chainBalanceCache) {
    if (entry.settled && now - entry.at >= CHAIN_BALANCE_CACHE_TTL_MS) chainBalanceCache.delete(key);
  }
  while (chainBalanceCache.size > CHAIN_BALANCE_CACHE_MAX_ENTRIES) {
    const oldest = chainBalanceCache.keys().next().value;
    if (!oldest) break;
    chainBalanceCache.delete(oldest);
  }
}

/**
 * Display-only multichain balance read with a short per-user/per-wallet/mode TTL and in-flight
 * dedupe. Money movement quotes and execution paths keep calling readChainBalances directly;
 * this cache exists only for wallet display fan-out where a 15 second view is intentional.
 */
export async function readChainBalancesCached(
  chainId: CctpChainId,
  address: string,
  inputMode: unknown = "mainnet",
  opts: { userId?: string; fresh?: boolean } = {},
): Promise<ChainBalance> {
  const mode = parseNetworkMode(inputMode);
  const key = [opts.userId ?? "anonymous", chainId, address.toLowerCase(), mode].join(":");
  const hit = chainBalanceCache.get(key);
  if (hit && (!hit.settled || (!opts.fresh && Date.now() - hit.at < CHAIN_BALANCE_CACHE_TTL_MS))) {
    return hit.promise;
  }
  const at = Date.now();
  const entry = { promise: null as unknown as Promise<ChainBalance>, at, settled: false };
  entry.promise = readChainBalances(chainId, address, mode).then(
    (value) => {
      entry.settled = true;
      return value;
    },
    (error) => {
      entry.settled = true;
      if (chainBalanceCache.get(key)?.promise === entry.promise) chainBalanceCache.delete(key);
      throw error;
    },
  );
  chainBalanceCache.set(key, entry);
  pruneChainBalanceCache();
  return entry.promise;
}

export async function readChainBalances(chainId: CctpChainId, address: string, inputMode: unknown = "mainnet") {
  const mode = parseNetworkMode(inputMode);
  const cfg = cctpChainsForMode(mode)[chainId];
  // Public RPCs flake constantly (cold node, rate limits), one retry inside, and any
  // failure leaves as an UpstreamError so guarded() names the chain instead of "Fazer is down".
  return withUpstreamRetry(`the ${cfg.shortName} network`, () =>
    readChainBalancesOnce(chainId, address, mode),
  );
}

async function readChainBalancesOnce(chainId: CctpChainId, address: string, inputMode: unknown = "mainnet") {
  const mode = parseNetworkMode(inputMode);
  const timeoutPromise = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error(`RPC timeout reading ${chainId} balance`)), 6_000),
  );
  if (chainId === "solana") {
    return Promise.race([readSolanaBalances(address, mode), timeoutPromise]);
  }
  const cfg = cctpChainsForMode(mode)[chainId];
  const evmAddress = address as Address;
  const client = cctpPublicClient(chainId, mode);
  const [usdcUnits, gasWei] = await Promise.race([
    Promise.all([
      client.readContract({
        address: cfg.usdcAddress as Address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [evmAddress],
      }),
      client.getBalance({ address: evmAddress }),
    ]),
    timeoutPromise,
  ]);

  return {
    usdc: Number(formatUnits(usdcUnits, 6)),
    usdcUnits,
    gas: Number(formatUnits(gasWei, 18)),
  };
}

export interface IrisV2Message {
  attestation: string;
  message: string;
  status: string;
  eventNonce?: string;
  delayReason?: string | null;
  /** Circle Forwarding Service state (PENDING/CONFIRMED/COMPLETE/FAILED), informational only;
   *  destinationMintTxHash/forwardTxHash presence is what proves the mint landed. */
  forwardState?: string;
  forwardTxHash?: string;
  destinationMintTxHash?: string;
  decodedMessage?: {
    destinationDomain?: string | number;
    decodedMessageBody?: {
      amount?: string;
      mintRecipient?: string;
    };
  } | null;
}

export async function fetchIrisV2Message(sourceDomain: number, txHash: string, inputMode: unknown = "mainnet"): Promise<IrisV2Message | null> {
  const url = `${irisBaseUrlForMode(inputMode)}/v2/messages/${sourceDomain}?transactionHash=${encodeURIComponent(txHash)}`;
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (!res.ok) return null;
  const data = (await res.json()) as { messages?: IrisV2Message[] };
  return data.messages?.[0] ?? null;
}

/**
 * CCTP V2 attestations carry an ~24h expiration block; an expired one must be re-attested by nonce
 * before the message can be relayed again.
 */
export async function reattestCctpV2Attestation(eventNonce: string, inputMode: unknown = "mainnet"): Promise<boolean> {
  try {
    const res = await fetch(`${irisBaseUrlForMode(inputMode)}/v2/reattest/${encodeURIComponent(eventNonce)}`, {
      method: "POST",
      signal: AbortSignal.timeout(8_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Attestations expire ~24h after the burn; a day-old one needs re-attestation before minting. */
export function attestationLikelyExpired(burnCreatedAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - burnCreatedAt.getTime() > 23 * 60 * 60 * 1000;
}

/** Chain/API errors that mean the attestation is stale and the mint cannot succeed until re-attested. */
export function isAttestationExpiredError(message: string): boolean {
  const m = message.toLowerCase();
  return m.includes("attestation") && (m.includes("expired") || m.includes("invalid") || m.includes("stale"));
}

export interface CctpV2FeeInfo {
  fastTransferSupported: boolean;
  fastFeeBps: number;
}

export interface CctpV2ForwardFeeTier {
  finalityThreshold: number;
  /** Protocol fee in basis points; may be fractional (e.g. 1.3). */
  minimumFeeBps: number;
  /** Circle Forwarding Service fee in USDC minor units (dest gas + service fee). */
  forwardFee: { low: bigint; med: bigint; high: bigint };
}

/**
 * Queries Iris `/v2/burn/USDC/fees/{src}/{dst}?forward=true` for the Forwarding Service quote.
 * Queried immediately before each burn/quote, fees move with destination gas. `includeRecipientSetup`
 * is required when a Solana recipient's USDC ATA does not exist yet.
 */
export async function fetchCctpV2ForwardFees(
  sourceDomain: number,
  destDomain: number,
  opts?: { includeRecipientSetup?: boolean; networkMode?: NetworkMode },
): Promise<CctpV2ForwardFeeTier[] | null> {
  if (sourceDomain === destDomain) return null;
  try {
    const url =
      `${irisBaseUrlForMode(opts?.networkMode)}/v2/burn/USDC/fees/${sourceDomain}/${destDomain}?forward=true` +
      (opts?.includeRecipientSetup ? "&includeRecipientSetup=true" : "");
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null;
    const tiers = (await res.json()) as Array<{
      finalityThreshold?: number;
      minimumFee?: number;
      forwardFee?: { low?: number | string; med?: number | string; high?: number | string };
    }>;
    const parsed = tiers
      .filter((t) => t.forwardFee && t.forwardFee.med !== undefined)
      .map((t) => ({
        finalityThreshold: Number(t.finalityThreshold ?? 2000),
        minimumFeeBps: Number(t.minimumFee ?? 0),
        forwardFee: {
          low: BigInt(t.forwardFee!.low ?? t.forwardFee!.med!),
          med: BigInt(t.forwardFee!.med!),
          high: BigInt(t.forwardFee!.high ?? t.forwardFee!.med!),
        },
      }));
    return parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/** The forward tier for a requested finality threshold, defaulting to standard (2000). */
export function pickForwardFeeTier(
  tiers: CctpV2ForwardFeeTier[],
  fastTransfer: boolean,
): CctpV2ForwardFeeTier | null {
  const wanted = fastTransfer ? 1000 : 2000;
  return (
    tiers.find((t) => t.finalityThreshold === wanted) ??
    tiers.find((t) => t.finalityThreshold === 2000) ??
    tiers[0] ??
    null
  );
}

/**
 * maxFee for `depositForBurnWithHook`: forward fee (Circle recommends `med` or higher) + protocol
 * fee = burnAmount × minimumFee bps, always rounded UP so Circle never rejects for insufficient_fee.
 */
export function forwardMaxFeeUnits(burnAmountUnits: bigint, tier: CctpV2ForwardFeeTier): bigint {
  const feeBps100 = BigInt(Math.round(tier.minimumFeeBps * 100));
  const protocolFee = (burnAmountUnits * feeBps100 + 999_999n) / 1_000_000n;
  return tier.forwardFee.med + protocolFee;
}

/** The forward-hook tag "cctp-forward" left-aligned in a 24-byte field. */
const FORWARD_HOOK_TAG = "636374702d666f7277617264000000000000000000000000" as const;

/**
 * Static hook data for EVM destinations (and Solana destinations whose USDC ATA already exists):
 * tag (24B) + uint32 version 0 + uint32 length 0.
 */
export function cctpForwardHookData(): Hex {
  return `0x${FORWARD_HOOK_TAG}0000000000000000` as Hex;
}

/**
 * Hook data for a Solana destination whose USDC ATA does not exist yet:
 * tag (24B) + uint32 version 0 + uint32 length 33 + 0x01 (create ATA) + recipient wallet pubkey (32B).
 */
export function cctpForwardSolanaAtaHookData(recipientOwnerAddress: string): Hex {
  const pubkey = new PublicKey(recipientOwnerAddress).toBytes();
  const flagAndKey = `01${Array.from(pubkey, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  return `0x${FORWARD_HOOK_TAG}0000000000000021${flagAndKey}` as Hex;
}

/**
 * CCTP Forwarding Service routes: EVM sources (including Arc) to any destination except Arc.
 * Arc destinations keep the sponsored relayer auto-mint; Solana sources stay on the relayer path
 * this phase (the Solana TokenMessenger needs a different with-hook instruction).
 */
export function bridgeUsesForwarding(sourceChainId: CctpChainId, destChainId: CctpChainId, inputMode: unknown = "mainnet"): boolean {
  return !cctpChainsForMode(parseNetworkMode(inputMode))[sourceChainId].isSolana && destChainId !== "arc";
}

/**
 * Queries Circle Iris V2 `/v2/burn/USDC/fees/{sourceDomain}/{destDomain}` to check
 * whether Fast Transfer (`finalityThreshold: 1000`) is supported and its `minimumFee` in bps.
 */
export async function fetchCctpV2Fees(
  sourceDomain: number,
  destDomain: number,
  inputMode: unknown = "mainnet",
): Promise<CctpV2FeeInfo> {
  if (sourceDomain === destDomain) {
    return { fastTransferSupported: false, fastFeeBps: 0 };
  }
  try {
    const url = `${irisBaseUrlForMode(inputMode)}/v2/burn/USDC/fees/${sourceDomain}/${destDomain}`;
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return { fastTransferSupported: false, fastFeeBps: 0 };
    const tiers = (await res.json()) as Array<{
      finalityThreshold?: number;
      minimumFee?: number;
    }>;
    const fastTier = Array.isArray(tiers)
      ? tiers.find((t) => t.finalityThreshold === 1000)
      : undefined;
    if (!fastTier) {
      return { fastTransferSupported: false, fastFeeBps: 0 };
    }
    return {
      fastTransferSupported: true,
      fastFeeBps: Math.max(0, Number(fastTier.minimumFee ?? 0)),
    };
  } catch {
    return { fastTransferSupported: false, fastFeeBps: 0 };
  }
}

/** Converts a native gas cost (wei on EVM, lamports on Solana) to USD cents via the cached prices. */
export async function nativeGasToUsdCents(destChainId: CctpChainId, baseUnits: bigint, inputMode: unknown = "mainnet"): Promise<number> {
  const cfg = cctpChainsForMode(parseNetworkMode(inputMode))[destChainId];
  const prices = await getGasUsdPrices();
  const usdPrice = cfg.coingeckoId ? (prices[cfg.coingeckoId] ?? cfg.fallbackUsdPrice) : cfg.fallbackUsdPrice;
  const decimals = cfg.isSolana ? 9 : 18;
  const usd = (Number(baseUnits) / 10 ** decimals) * usdPrice;
  return Math.max(1, Math.round(usd * 100));
}
