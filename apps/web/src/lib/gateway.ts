import { randomBytes } from "node:crypto";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  encodeFunctionData,
  formatUnits,
  hexToBytes,
  maxUint256,
  pad,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { db } from "@/db/client";
import { getArcDailyQuota } from "@/lib/arc-quota";
import {
  cctpChainsForMode,
  circleBlockchainForCctp,
  getBridgeGasQuote,
  getBridgeRelayerAccount,
  type CctpChainId,
} from "@/lib/cctp";
import { getBridgePolicySnapshot } from "@/lib/bridge-policy";
import {
  estimateEvmActionGas,
  estimateSolanaActionGas,
  formatFeeUsdcDisplay,
} from "@/lib/gas-oracle";
import { checkRelayerHealth, executeEvmRelayerTx } from "@/lib/relayer-engine";
import { buildDummyGaslessGatewayDepositCalldata } from "@/lib/usdc-auth";
import {
  getSolanaBridgeRelayerKeypair,
  solanaUsdcMintForMode,
  solanaConnection,
} from "@/lib/solana-cctp";
import { parseNetworkMode, type NetworkMode } from "@/lib/network-mode";

/**
 * Every chain config here is testnet, so pointing the Gateway API or contracts at mainnet would send
 * real funds at testnet assumptions. Fail closed until the mainnet migration.
 */
export function assertGatewayTestnet(env: Record<string, string | undefined> = process.env): void {
  if (env.GATEWAY_ENV === undefined || env.GATEWAY_ENV === "testnet") return;
  // Mainnet Gateway stays opt-in only: every other value fails closed.
  if (env.GATEWAY_ENV === "mainnet" && env.GATEWAY_MAINNET_ENABLED === "true") return;
  throw new Error("Circle Gateway mainnet is disabled until the mainnet migration (set GATEWAY_MAINNET_ENABLED=true to opt in)");
}

export function gatewayApiBaseUrlForMode(input: unknown = "mainnet"): string {
  return parseNetworkMode(input) === "mainnet"
    ? "https://gateway-api.circle.com/v1"
    : "https://gateway-api-testnet.circle.com/v1";
}

/** Legacy testnet API constant. Money paths must call gatewayApiBaseUrlForMode(mode). */
export const GATEWAY_API_BASE_URL = gatewayApiBaseUrlForMode("testnet");

/**
 * Conservative per-domain Circle Gateway protocol fee reserve (0.08% + chain-specific gas base):
 * - Solana (`solana`): $0.20 base (Circle charges ~$0.15)
 * - L2s / Arc: $0.035 base (Circle charges ~$0.0015 - $0.02)
 */
export function estimateCircleGatewayFeeReserveUnits(
  amountUnits: bigint,
  sourceChain?: CctpChainId | null,
): bigint {
  if (amountUnits <= 0n) return 0n;
  const baseUnits = sourceChain === "solana" ? 200_000n : 35_000n;
  return (amountUnits * 8n) / 10_000n + baseUnits;
}

/** Maximum USDC units burnable from a single Gateway domain after Circle's protocol fee reserve. */
export function maxBurnableFromDomainUnits(
  availUnits: bigint,
  sourceChain?: CctpChainId | null,
): bigint {
  const reserve = estimateCircleGatewayFeeReserveUnits(availUnits, sourceChain);
  return availUnits > reserve ? availUnits - reserve : 0n;
}

/** Canonical Circle Gateway EVM contracts (shared across all supported EVM chains). */
export function gatewayWalletAddressForMode(input: unknown = "mainnet"): Address {
  return (parseNetworkMode(input) === "mainnet"
    ? "0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE"
    : "0x0077777d7EBA4688BDeF3E311b846F25870A19B9") as Address;
}

/** Legacy testnet contract constant. Money paths must call gatewayWalletAddressForMode(mode). */
export const GATEWAY_WALLET_ADDRESS = gatewayWalletAddressForMode("testnet");

export function gatewayMinterAddressForMode(input: unknown = "mainnet"): Address {
  return (parseNetworkMode(input) === "mainnet"
    ? "0x2222222d7164433c4C09B0b0D809a9b52C04C205"
    : "0x0022222ABE238Cc2C7Bb1f21003F0a260052475B") as Address;
}

/** Legacy testnet contract constant. Money paths must call gatewayMinterAddressForMode(mode). */
export const GATEWAY_MINTER_ADDRESS = gatewayMinterAddressForMode("testnet");

export function solanaGatewayMinterProgramIdForMode(input: unknown = "mainnet"): PublicKey {
  return new PublicKey(
    parseNetworkMode(input) === "mainnet"
      ? "GATEm5SoBJiSw1v2Pz1iPBgUYkXzCUJ27XSXhDfSyzVZ"
      : "GATEmKK2ECL1brEngQZWCgMWPbvrEYqsV6u29dAaHavr",
  );
}

/** Legacy testnet program constant. Money paths must call solanaGatewayMinterProgramIdForMode(mode). */
export const SOLANA_GATEWAY_MINTER_PROGRAM_ID = solanaGatewayMinterProgramIdForMode("testnet");

/** Chains supported by Circle Gateway on Testnet (mapped to CCTP domain IDs). */
export const GATEWAY_SUPPORTED_CHAIN_IDS: readonly CctpChainId[] = [
  "arc",
  "base",
  "arbitrum",
  "optimism",
  "polygon",
  "avalanche",
  "unichain",
  "solana",
] as const;

export const GATEWAY_WALLET_ABI = parseAbi([
  "function deposit(address token, uint256 value) external",
  "function depositFor(address token, address depositor, uint256 value) external",
  "function availableBalance(address token, address depositor) external view returns (uint256)",
  "function totalBalance(address token, address depositor) external view returns (uint256)",
  "function withdrawingBalance(address token, address depositor) external view returns (uint256)",
]);

export const GATEWAY_MINTER_ABI = parseAbi([
  "function gatewayMint(bytes calldata attestationPayload, bytes calldata signature) external",
]);

/** EIP-712 domain & types for Circle Gateway `BurnIntent`. */
export const GATEWAY_EIP712_DOMAIN = {
  name: "GatewayWallet",
  version: "1",
} as const;

export const GATEWAY_EIP712_TYPES = {
  EIP712Domain: [
    { name: "name", type: "string" },
    { name: "version", type: "string" },
  ],
  TransferSpec: [
    { name: "version", type: "uint32" },
    { name: "sourceDomain", type: "uint32" },
    { name: "destinationDomain", type: "uint32" },
    { name: "sourceContract", type: "bytes32" },
    { name: "destinationContract", type: "bytes32" },
    { name: "sourceToken", type: "bytes32" },
    { name: "destinationToken", type: "bytes32" },
    { name: "sourceDepositor", type: "bytes32" },
    { name: "destinationRecipient", type: "bytes32" },
    { name: "sourceSigner", type: "bytes32" },
    { name: "destinationCaller", type: "bytes32" },
    { name: "value", type: "uint256" },
    { name: "salt", type: "bytes32" },
    { name: "hookData", type: "bytes" },
  ],
  BurnIntent: [
    { name: "maxBlockHeight", type: "uint256" },
    { name: "maxFee", type: "uint256" },
    { name: "spec", type: "TransferSpec" },
  ],
} as const;

export function addressToBytes32(addr: Address): Hex {
  return pad(addr.toLowerCase() as Hex, { size: 32 });
}

export function solanaPubkeyToBytes32(pubkey: PublicKey): Hex {
  return `0x${Buffer.from(pubkey.toBytes()).toString("hex")}` as Hex;
}

export interface GatewayDomainBalance {
  domain: number;
  chainId: CctpChainId | null;
  depositor: string;
  /** Available balance string in decimal USDC (e.g. "100.000000"). */
  balance: string;
  balanceUsdc: number;
}

export interface GatewayBalancesResult {
  token: string;
  totalAvailableUsdc: number;
  balances: GatewayDomainBalance[];
}

function domainToChainId(domain: number, inputMode: unknown = "mainnet"): CctpChainId | null {
  const chains = cctpChainsForMode(inputMode);
  for (const id of GATEWAY_SUPPORTED_CHAIN_IDS) {
    if (chains[id]?.domainId === domain) return id;
  }
  return null;
}

/** Builds per-domain `(depositor, domain)` pairs across the user's unified EVM Circle wallets. */
export function buildUserGatewayBalanceSources(
  defaultDepositor: string,
  chainWallets: Record<string, { id: string; address: Address }>,
  inputMode: unknown = "mainnet",
): Array<{ depositor: string; domain: number }> {
  const mode = parseNetworkMode(inputMode);
  const chains = cctpChainsForMode(mode);
  const sources: Array<{ depositor: string; domain: number }> = [];
  for (const chainId of GATEWAY_SUPPORTED_CHAIN_IDS) {
    const cfg = chains[chainId];
    if (!cfg || cfg.isSolana) continue;
    const blockchain = circleBlockchainForCctp(chainId, mode);
    const addr = (blockchain && chainWallets[blockchain]?.address) || defaultDepositor;
    sources.push({ depositor: addr, domain: cfg.domainId });
  }
  return sources;
}

/** Queries live unified Gateway balances from Circle's Gateway API (`POST /v1/balances`). */
export async function fetchGatewayBalances(params: {
  depositor: string;
  domains?: number[];
  sources?: Array<{ depositor: string; domain: number }>;
  token?: "USDC" | "EURC";
  networkMode?: NetworkMode;
}): Promise<GatewayBalancesResult> {
  const mode = parseNetworkMode(params.networkMode);
  const token = params.token ?? "USDC";
  const sources =
    params.sources && params.sources.length > 0
      ? params.sources
      : params.domains && params.domains.length > 0
        ? params.domains.map((domain) => ({ depositor: params.depositor, domain }))
        : [{ depositor: params.depositor }];

  const res = await fetch(`${gatewayApiBaseUrlForMode(mode)}/balances`, {
    signal: AbortSignal.timeout(10_000),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, sources }),
    cache: "no-store",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Circle Gateway /balances failed (${res.status}): ${text || res.statusText}`);
  }

  const data = (await res.json()) as {
    token?: string;
    balances?: Array<{ domain: number; depositor: string; balance: string }>;
  };

  const rows: GatewayDomainBalance[] = (data.balances ?? []).map((b) => {
    const num = Number.parseFloat(b.balance || "0");
    return {
      domain: b.domain,
      chainId: domainToChainId(b.domain, mode),
      depositor: b.depositor,
      balance: b.balance || "0",
      balanceUsdc: Number.isFinite(num) ? num : 0,
    };
  });

  const totalAvailableUsdc = rows.reduce((sum, r) => sum + r.balanceUsdc, 0);
  return {
    token: data.token ?? token,
    totalAvailableUsdc,
    balances: rows,
  };
}

/** Fetches supported domains & fee metadata from Circle Gateway (`GET /v1/info`). */
export async function fetchGatewayInfo(inputMode: unknown = "mainnet"): Promise<unknown> {
  const mode = parseNetworkMode(inputMode);
  const res = await fetch(`${gatewayApiBaseUrlForMode(mode)}/info`, {
    signal: AbortSignal.timeout(10_000),
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Circle Gateway /info failed (${res.status})`);
  }
  return res.json();
}

export interface GatewayTransferSignedItem {
  burnIntent: Record<string, unknown>;
  signature: Hex;
}

export interface GatewayTransferResponse {
  transferId?: string;
  attestation: Hex;
  signature: Hex;
  fees?: {
    total?: string;
    token?: string;
  };
}

/** Submits signed `BurnIntent`(s) to Circle Gateway (`POST /v1/transfer`) for instant attestation. */
export async function submitGatewayTransfer(
  items: GatewayTransferSignedItem[],
  opts?: { enableForwarder?: boolean; networkMode?: NetworkMode },
): Promise<GatewayTransferResponse> {
  const mode = parseNetworkMode(opts?.networkMode);
  const qs = opts?.enableForwarder ? "?enableForwarder=true" : "";
  const res = await fetch(`${gatewayApiBaseUrlForMode(mode)}/transfer${qs}`, {
    signal: AbortSignal.timeout(10_000),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(items),
    cache: "no-store",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Circle Gateway /transfer failed (${res.status}): ${text || res.statusText}`);
  }

  return (await res.json()) as GatewayTransferResponse;
}

export interface GatewayQuoteResult {
  destChain: CctpChainId;
  amountUnits: string;
  platformFeeBps: number;
  platformFeeUnits: string;
  gasFeeUnits: string;
  totalFazerFeeUnits: string;
  receiveUnits: string;
  platformFeeUsdc: string;
  gasFeeUsdc: string;
  totalFazerFeeUsdc: string;
  receiveUsdc: string;
  gasSponsoredFree: boolean;
}

/**
 * Computes Fazer's Gateway mint fee quote using the exact same rules as Bridge:
 * - Arc (`arc`): 100% gas sponsored, 0% platform fee.
 * - Other chains: 0.05% (5 bps) platform fee + estimated destination native gas recovered in USDC.
 */
export async function getGatewayQuote(params: {
  destChain: CctpChainId;
  amountUnits: bigint;
  networkMode?: NetworkMode;
  /**
   * The mint recipient on Solana destinations. The relayer creates the recipient's USDC ATA
   * when it does not exist yet - real rent the quote must recover - so without this the
   * estimate cannot know whether rent applies and first-time recipients get subsidized.
   */
  recipientAddress?: string | null;
}): Promise<GatewayQuoteResult> {
  const { destChain, amountUnits } = params;
  const mode = parseNetworkMode(params.networkMode);
  const chains = cctpChainsForMode(mode);
  if (amountUnits <= 0n) {
    throw new Error("Amount must be greater than zero");
  }

  if (destChain === "arc") {
    return {
      destChain,
      amountUnits: amountUnits.toString(),
      platformFeeBps: 0,
      platformFeeUnits: "0",
      gasFeeUnits: "0",
      totalFazerFeeUnits: "0",
      receiveUnits: amountUnits.toString(),
      platformFeeUsdc: "0.00",
      gasFeeUsdc: "0.00",
      totalFazerFeeUsdc: "0.00",
      receiveUsdc: formatUnits(amountUnits, 6),
      gasSponsoredFree: true,
    };
  }

  const snapshot = await getBridgePolicySnapshot();
  const rule = snapshot.chainRules[destChain];
  const platformFeeBps = rule?.platformFeeBps ?? 5;
  const platformFeeUnits = (amountUnits * BigInt(platformFeeBps)) / 10_000n;

  let gasFeeUnits = 0n;
  if (rule?.recoverGasFee !== false) {
    if (chains[destChain].isSolana) {
      const solGas = await estimateSolanaActionGas({
        kind: "bridge_mint",
        recipientAddress: params.recipientAddress ?? null,
        bufferPct: snapshot.settings.gasBufferPct,
        networkMode: mode,
      });
      gasFeeUnits = solGas.usdcFeeUnits;
    } else {
      const gasQuote = await getBridgeGasQuote(destChain, null, mode);
      const bufferedUsd = gasQuote.estimatedFeeUsd * (1 + snapshot.settings.gasBufferPct / 100);
      gasFeeUnits = BigInt(Math.max(1_000, Math.ceil(bufferedUsd * 1_000_000)));
    }
  }

  const totalFazerFeeUnits = platformFeeUnits + gasFeeUnits;
  const receiveUnits = amountUnits > totalFazerFeeUnits ? amountUnits - totalFazerFeeUnits : 0n;

  return {
    destChain,
    amountUnits: amountUnits.toString(),
    platformFeeBps,
    platformFeeUnits: platformFeeUnits.toString(),
    gasFeeUnits: gasFeeUnits.toString(),
    totalFazerFeeUnits: totalFazerFeeUnits.toString(),
    receiveUnits: receiveUnits.toString(),
    platformFeeUsdc: formatUnits(platformFeeUnits, 6),
    gasFeeUsdc: formatUnits(gasFeeUnits, 6),
    totalFazerFeeUsdc: formatUnits(totalFazerFeeUnits, 6),
    receiveUsdc: formatUnits(receiveUnits, 6),
    gasSponsoredFree: false,
  };
}

export type GatewayDepositGasMode =
  | "free"
  | "user_gas"
  | "hybrid_sponsored"
  | "insufficient_gas";

export interface GatewayDepositQuoteResult {
  sourceChain: CctpChainId;
  mode: GatewayDepositGasMode;
  canDeposit: boolean;
  reason: string | null;
  gasSymbol: string;
  estimatedGasNative: string;
  estimatedGasWei?: string;
  estimatedFeeUsd: number;
  amountUnits: string;
  gasFeeUnits: string;
  gasFeeUsdc: string;
  netDepositUnits: string;
  netDepositUsdc: string;
  gasSponsoredFree: boolean;
  arcQuota?: {
    used: number;
    limit: number;
    remaining: number;
    isFreeAvailable: boolean;
  };
}

/**
 * Computes Fazer's EIP-3009 gasless Gateway Deposit quote:
 * - 0% Fazer protocol fee on all Gateway deposits (0.05% applies once on non-Arc Gateway mint/withdraw).
 * - Arc (`arc`): 100% sponsored ($0 gas) within 50/day quota; exact Arc gas (~$0.004 USDC) on tx #51+.
 * - Non-Arc EVM chains: Fazer relayer executes `FazerGaslessRouter.depositGatewayWithAuthorization`
 *   and atomically recovers exact buffered native gas in USDC in the same transaction.
 */
export async function getGatewayDepositQuote(params: {
  sourceChain: CctpChainId;
  amountUnits: bigint;
  userAddress?: string | null;
  userId?: string;
  overrideArcFreeAvailable?: boolean;
  networkMode?: NetworkMode;
}): Promise<GatewayDepositQuoteResult> {
  const { sourceChain, amountUnits, userAddress, userId } = params;
  const mode = parseNetworkMode(params.networkMode);
  const chains = cctpChainsForMode(mode);
  if (amountUnits <= 0n) {
    throw new Error("Amount must be greater than zero");
  }

  const cfg = chains[sourceChain];
  if (!cfg || cfg.isSolana || !cfg.gaslessRouter) {
    throw new Error(`Unsupported source chain ${sourceChain} for Gateway deposit`);
  }

  const [snapshot, arcQuota] = await Promise.all([
    getBridgePolicySnapshot(undefined, mode),
    userId
      ? getArcDailyQuota(db(), userId, new Date(), 50, mode)
      : Promise.resolve({
          dayUtc: new Date().toISOString().slice(0, 10),
          used: 0,
          limit: 50,
          remaining: 50,
          isFreeAvailable: true,
        }),
  ]);

  const arcFreeAvailable =
    params.overrideArcFreeAvailable !== undefined
      ? params.overrideArcFreeAvailable
      : arcQuota.isFreeAvailable;

  const depositor = (userAddress && userAddress.startsWith("0x")
    ? userAddress
    : getBridgeRelayerAccount(mode)?.address ?? "0x0000000000000000000000000000000000000001") as Address;
  const dummyData = buildDummyGaslessGatewayDepositCalldata(depositor, amountUnits, 5_000n);
  const evmGas = await estimateEvmActionGas({
    chainId: sourceChain,
    to: cfg.gaslessRouter,
    data: dummyData,
    fallbackGasLimit: 260_000n,
    bufferPct: snapshot.settings.gasBufferPct,
    networkMode: mode,
  });

  const relayerHealth = await checkRelayerHealth(sourceChain, evmGas.totalBufferedWei, db(), mode);
  const estimatedGasNative = Number(formatUnits(evmGas.totalBufferedWei, 18)).toFixed(6);
  const estimatedFeeUsd = Number(formatUnits(evmGas.usdcFeeUnits, 6));

  if (!relayerHealth.healthy) {
    return {
      sourceChain,
      mode: "insufficient_gas",
      canDeposit: false,
      reason: relayerHealth.reason ?? `${cfg.shortName} sponsor relayer is refilling gas, try again shortly`,
      gasSymbol: cfg.gasSymbol,
      estimatedGasNative,
      estimatedGasWei: evmGas.totalBufferedWei.toString(),
      estimatedFeeUsd,
      amountUnits: amountUnits.toString(),
      gasFeeUnits: "0",
      gasFeeUsdc: "0.00",
      netDepositUnits: "0",
      netDepositUsdc: "0.00",
      gasSponsoredFree: false,
      arcQuota: {
        used: arcQuota.used,
        limit: arcQuota.limit,
        remaining: arcQuota.remaining,
        isFreeAvailable: arcFreeAvailable,
      },
    };
  }

  if (sourceChain === "arc" && arcFreeAvailable) {
    return {
      sourceChain,
      mode: "free",
      canDeposit: true,
      reason: null,
      gasSymbol: cfg.gasSymbol,
      estimatedGasNative: "0.0000",
      estimatedGasWei: evmGas.totalBufferedWei.toString(),
      estimatedFeeUsd: 0,
      amountUnits: amountUnits.toString(),
      gasFeeUnits: "0",
      gasFeeUsdc: "0.00",
      netDepositUnits: amountUnits.toString(),
      netDepositUsdc: formatUnits(amountUnits, 6),
      gasSponsoredFree: true,
      arcQuota: {
        used: arcQuota.used,
        limit: arcQuota.limit,
        remaining: arcQuota.remaining,
        isFreeAvailable: true,
      },
    };
  }

  const gasFeeUnits = evmGas.usdcFeeUnits;
  const netDepositUnits = amountUnits > gasFeeUnits ? amountUnits - gasFeeUnits : 0n;
  const canDeposit = netDepositUnits > 0n;
  const feeDisplay = formatFeeUsdcDisplay(gasFeeUnits);

  return {
    sourceChain,
    mode: "hybrid_sponsored",
    canDeposit,
    reason: canDeposit
      ? null
      : `Amount must exceed $${feeDisplay} USDC to cover ${cfg.shortName} network gas`,
    gasSymbol: cfg.gasSymbol,
    estimatedGasNative,
    estimatedGasWei: evmGas.totalBufferedWei.toString(),
    estimatedFeeUsd,
    amountUnits: amountUnits.toString(),
    gasFeeUnits: gasFeeUnits.toString(),
    gasFeeUsdc: feeDisplay,
    netDepositUnits: netDepositUnits.toString(),
    netDepositUsdc: formatUnits(netDepositUnits, 6),
    gasSponsoredFree: false,
    arcQuota: {
      used: arcQuota.used,
      limit: arcQuota.limit,
      remaining: arcQuota.remaining,
      isFreeAvailable: arcFreeAvailable,
    },
  };
}

/**
 * Builds an EIP-712 `BurnIntent` typed-data payload ready for Circle `signTypedData`
 * or browser `eth_signTypedData_v4`.
 */
export function buildGatewayBurnIntentTypedData(params: {
  sourceChain: CctpChainId;
  destChain: CctpChainId;
  depositor: Address;
  sourceSigner?: Address;
  recipient: Address | string;
  amountUnits: bigint;
  maxFeeUnits?: bigint;
  destinationCaller?: Address;
  networkMode?: NetworkMode;
}) {
  const mode = parseNetworkMode(params.networkMode);
  const chains = cctpChainsForMode(mode);
  const srcCfg = chains[params.sourceChain];
  const dstCfg = chains[params.destChain];
  if (!srcCfg || !dstCfg || srcCfg.isSolana) {
    throw new Error("Unsupported source chain for Gateway BurnIntent");
  }

  let destinationContractBytes32: Hex;
  let destinationTokenBytes32: Hex;
  let destinationRecipientBytes32: Hex;

  if (dstCfg.isSolana) {
    const recipientOwner = new PublicKey(params.recipient);
    const recipientAta = getAssociatedTokenAddressSync(
      solanaUsdcMintForMode(mode),
      recipientOwner,
      true,
    );
    destinationContractBytes32 = solanaPubkeyToBytes32(solanaGatewayMinterProgramIdForMode(mode));
    destinationTokenBytes32 = solanaPubkeyToBytes32(solanaUsdcMintForMode(mode));
    destinationRecipientBytes32 = solanaPubkeyToBytes32(recipientAta);
  } else {
    destinationContractBytes32 = addressToBytes32(gatewayMinterAddressForMode(mode));
    destinationTokenBytes32 = addressToBytes32(dstCfg.usdcAddress as Address);
    destinationRecipientBytes32 = addressToBytes32(params.recipient as Address);
  }

  const salt = (`0x${randomBytes(32).toString("hex")}`) as Hex;
  const spec = {
    version: 1,
    sourceDomain: srcCfg.domainId,
    destinationDomain: dstCfg.domainId,
    sourceContract: addressToBytes32(gatewayWalletAddressForMode(mode)),
    destinationContract: destinationContractBytes32,
    sourceToken: addressToBytes32(srcCfg.usdcAddress as Address),
    destinationToken: destinationTokenBytes32,
    sourceDepositor: addressToBytes32(params.depositor),
    destinationRecipient: destinationRecipientBytes32,
    sourceSigner: addressToBytes32(params.sourceSigner ?? params.depositor),
    destinationCaller: addressToBytes32(
      params.destinationCaller ?? "0x0000000000000000000000000000000000000000",
    ),
    value: params.amountUnits.toString(),
    salt,
    hookData: "0x" as Hex,
  };

  const maxUint64 = (1n << 64n) - 1n;
  const message = {
    maxBlockHeight: (dstCfg.isSolana ? maxUint64 : maxUint256).toString(),
    maxFee: (params.maxFeeUnits ?? 2_010_000n).toString(),
    spec,
  };

  return {
    domain: GATEWAY_EIP712_DOMAIN,
    types: GATEWAY_EIP712_TYPES,
    primaryType: "BurnIntent" as const,
    message,
  };
}

/** Signs a Gateway `BurnIntent` using Fazer's authorized delegate EOA (`BRIDGE_RELAYER_PRIVATE_KEY`). */
export async function signGatewayBurnIntentWithDelegate(
  typedData: ReturnType<typeof buildGatewayBurnIntentTypedData>,
  inputMode: unknown = "mainnet",
): Promise<Hex> {
  const mode = parseNetworkMode(inputMode);
  const relayer = getBridgeRelayerAccount(mode);
  if (!relayer) {
    throw new Error("Relayer wallet is not configured for this network mode");
  }
  return relayer.signTypedData({
    domain: typedData.domain,
    types: {
      TransferSpec: typedData.types.TransferSpec,
      BurnIntent: typedData.types.BurnIntent,
    },
    primaryType: "BurnIntent",
    message: {
      maxBlockHeight: BigInt(typedData.message.maxBlockHeight),
      maxFee: BigInt(typedData.message.maxFee),
      spec: {
        ...typedData.message.spec,
        value: BigInt(typedData.message.spec.value),
      },
    },
  });
}

/**
 * Executes `GatewayMinter.gatewayMint(attestation, signature)` on the destination EVM chain
 * using Fazer's backend relayer (`BRIDGE_RELAYER_PRIVATE_KEY`) so users need 0 native gas.
 */
export async function relayGatewayMintOnDestination(params: {
  destChain: CctpChainId;
  attestation: Hex;
  attestationSig: Hex;
  onTxHash?: (txHash: Hex) => void;
  networkMode?: NetworkMode;
}): Promise<{ txHash: Hex; costWei: bigint }> {
  const mode = parseNetworkMode(params.networkMode);
  const cfg = cctpChainsForMode(mode)[params.destChain];
  if (!cfg || cfg.isSolana || !cfg.chain) {
    throw new Error(`Destination chain ${params.destChain} is not supported for EVM Gateway mint`);
  }

  const data = encodeFunctionData({
    abi: GATEWAY_MINTER_ABI,
    functionName: "gatewayMint",
    args: [params.attestation, params.attestationSig],
  });

  const { txHash, costWei } = await executeEvmRelayerTx({
    chainId: params.destChain,
    to: gatewayMinterAddressForMode(mode),
    data,
    onTxHash: params.onTxHash,
    networkMode: mode,
  });
  return { txHash, costWei };
}

/**
 * Resolves the Solana owner address that receives Gateway mint fees (platform fee + Solana
 * gas/ATA rent recovery). Prefers `SOLANA_TREASURY_ADDRESS` when explicitly configured, and
 * falls back to the active network mode's Solana bridge relayer public key
 * (`SOLANA_BRIDGE_RELAYER_PRIVATE_KEY` / mode-specific key) so the relayer is reimbursed directly.
 */
export function resolveSolanaGatewayTreasuryAddress(inputMode: unknown = "mainnet"): string | null {
  const mode = parseNetworkMode(inputMode);
  const configured = process.env.SOLANA_TREASURY_ADDRESS?.trim();
  if (configured) {
    try {
      return new PublicKey(configured).toBase58();
    } catch {
      // Fall through to relayer pubkey if env value is malformed.
    }
  }
  const relayer = getSolanaBridgeRelayerKeypair(mode);
  return relayer ? relayer.publicKey.toBase58() : null;
}

/**
 * Executes `gateway_mint` on Solana (`GATEmKK2ECL1brEngQZWCgMWPbvrEYqsV6u29dAaHavr` on devnet)
 * using Fazer's Solana relayer (`SOLANA_BRIDGE_RELAYER_PRIVATE_KEY`) as fee payer.
 * Ensures the recipient's (and optional fee treasury's) SPL USDC ATA exists first, then submits
 * `gateway_mint` with each attestation element's exact destination token account.
 */
export async function relayGatewayMintOnSolana(params: {
  recipientSolanaOwner: string;
  feeRecipientSolanaOwner?: string | null;
  attestation: Hex;
  attestationSig: Hex;
  onTxHash?: (txHash: string) => void;
  networkMode?: NetworkMode;
}): Promise<{ txHash: string }> {
  const mode = parseNetworkMode(params.networkMode);
  const relayer = getSolanaBridgeRelayerKeypair(mode);
  if (!relayer) {
    throw new Error("Solana relayer wallet (SOLANA_BRIDGE_RELAYER_PRIVATE_KEY) is not configured");
  }

  const conn = solanaConnection(mode);
  const usdcMint = solanaUsdcMintForMode(mode);
  const recipientOwner = new PublicKey(params.recipientSolanaOwner);
  const recipientAta = getAssociatedTokenAddressSync(usdcMint, recipientOwner, true);

  const attestationBytes = Buffer.from(hexToBytes(params.attestation));
  const signatureBytes = Buffer.from(hexToBytes(params.attestationSig));
  if (attestationBytes.length < 192) {
    throw new Error(`Unexpected Solana Gateway attestation length (${attestationBytes.length} bytes)`);
  }

  const pid = solanaGatewayMinterProgramIdForMode(mode);
  const [gatewayMinterPda] = PublicKey.findProgramAddressSync([Buffer.from("gateway_minter")], pid);
  const [eventAuthorityPda] = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], pid);
  const [custodyTokenAccount] = PublicKey.findProgramAddressSync(
    [Buffer.from("gateway_minter_custody"), usdcMint.toBuffer()],
    pid,
  );

  // ReducedMintAttestationSets: 88-byte header, numAttestations at 84..88 (u32 BE),
  // followed by elements: 32 (token) + 32 (recipient) + 8 (value) + 32 (transferSpecHash) + 4 (hookLen) + hookData
  const numAttestations = attestationBytes.readUInt32BE(84);
  const remainingAccounts: Array<{ pubkey: PublicKey; isSigner: boolean; isWritable: boolean }> = [];
  const attestedDestinationAtas = new Set<string>();
  let offset = 88;
  for (let i = 0; i < numAttestations; i++) {
    if (offset + 108 > attestationBytes.length) {
      throw new Error(`Malformed Solana Gateway attestation at element ${i}`);
    }
    const elementRecipientAta = new PublicKey(attestationBytes.subarray(offset + 32, offset + 64));
    attestedDestinationAtas.add(elementRecipientAta.toBase58());
    const transferSpecHash = attestationBytes.subarray(offset + 72, offset + 104);
    const hookLen = attestationBytes.readUInt32BE(offset + 104);
    const [usedTransferSpecHashPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("used_transfer_spec_hash"), transferSpecHash],
      pid,
    );
    remainingAccounts.push(
      { pubkey: custodyTokenAccount, isSigner: false, isWritable: true },
      { pubkey: elementRecipientAta, isSigner: false, isWritable: true },
      { pubkey: usedTransferSpecHashPda, isSigner: false, isWritable: true },
    );
    offset += 108 + hookLen;
  }

  // Ensure destination USDC ATA(s) exist before gateway_mint (recipient + fee treasury if present)
  const ownersToEnsure: Array<{ owner: PublicKey; ata: PublicKey }> = [
    { owner: recipientOwner, ata: recipientAta },
  ];
  const candidateFeeOwner =
    params.feeRecipientSolanaOwner?.trim() || resolveSolanaGatewayTreasuryAddress(mode);
  if (candidateFeeOwner) {
    try {
      const feeOwner = new PublicKey(candidateFeeOwner);
      const feeAta = getAssociatedTokenAddressSync(usdcMint, feeOwner, true);
      if (
        !feeAta.equals(recipientAta) &&
        (params.feeRecipientSolanaOwner || attestedDestinationAtas.has(feeAta.toBase58()))
      ) {
        ownersToEnsure.push({ owner: feeOwner, ata: feeAta });
      }
    } catch {
      // Ignore malformed optional fee owner; recipient ATA still ensured.
    }
  }

  const missingAtaIxs = [];
  for (const target of ownersToEnsure) {
    const existing = await conn.getAccountInfo(target.ata, "confirmed");
    if (!existing) {
      missingAtaIxs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          relayer.publicKey,
          target.ata,
          target.owner,
          usdcMint,
        ),
      );
    }
  }
  if (missingAtaIxs.length > 0) {
    const ataBh = await conn.getLatestBlockhash("confirmed");
    const ataTx = new Transaction({
      feePayer: relayer.publicKey,
      blockhash: ataBh.blockhash,
      lastValidBlockHeight: ataBh.lastValidBlockHeight,
    }).add(...missingAtaIxs);
    ataTx.sign(relayer);
    const ataSig = await conn.sendRawTransaction(ataTx.serialize(), {
      skipPreflight: false,
      preflightCommitment: "confirmed",
    });
    await conn.confirmTransaction(
      {
        signature: ataSig,
        blockhash: ataBh.blockhash,
        lastValidBlockHeight: ataBh.lastValidBlockHeight,
      },
      "confirmed",
    );
  }

  // Anchor instruction: discriminator [12, 0] + Borsh(attestation: bytes, signature: bytes)
  const attLenBuf = Buffer.alloc(4);
  attLenBuf.writeUInt32LE(attestationBytes.length, 0);
  const sigLenBuf = Buffer.alloc(4);
  sigLenBuf.writeUInt32LE(signatureBytes.length, 0);
  const data = Buffer.concat([
    Buffer.from([12, 0]),
    attLenBuf,
    attestationBytes,
    sigLenBuf,
    signatureBytes,
  ]);

  const ix = new TransactionInstruction({
    programId: pid,
    keys: [
      { pubkey: relayer.publicKey, isSigner: true, isWritable: true },
      { pubkey: relayer.publicKey, isSigner: true, isWritable: false },
      { pubkey: gatewayMinterPda, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: eventAuthorityPda, isSigner: false, isWritable: false },
      { pubkey: pid, isSigner: false, isWritable: false },
      ...remainingAccounts,
    ],
    data,
  });

  const bh = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({
    feePayer: relayer.publicKey,
    blockhash: bh.blockhash,
    lastValidBlockHeight: bh.lastValidBlockHeight,
  }).add(ix);
  tx.sign(relayer);

  const txHash = await conn.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
    preflightCommitment: "confirmed",
  });
  params.onTxHash?.(txHash);

  const confirmation = await conn.confirmTransaction(
    {
      signature: txHash,
      blockhash: bh.blockhash,
      lastValidBlockHeight: bh.lastValidBlockHeight,
    },
    "confirmed",
  );
  if (confirmation.value.err) {
    throw new Error(`Solana Gateway mint failed (${txHash}): ${JSON.stringify(confirmation.value.err)}`);
  }

  return { txHash };
}
