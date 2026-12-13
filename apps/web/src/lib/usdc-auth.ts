import {
  encodeAbiParameters,
  encodeFunctionData,
  hashDomain,
  keccak256,
  parseAbi,
  recoverTypedDataAddress,
  toHex,
  type Address,
  type Hex,
} from "viem";
import {
  cctpChainsForMode,
  cctpPublicClient,
  type CctpChainId,
} from "./cctp";
import { signGatewayBurnIntentWithCircleWallet } from "./circle";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { executeEvmRelayerTx } from "./relayer-engine";

const usdcDomainAbi = parseAbi([
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
]);

/**
 * Thrown when the router or escrow a gasless authorization would execute against does not expose
 * the intent-binding nonce view, or computes it differently than this codebase: the deployment is
 * an older, non-binding version whose authorizations can be replayed across mismatched recipients,
 * amounts and chains. Signing for it is never a fallback - execution fails closed until the
 * binding deployment from this repository replaces it.
 */
export class IntentBindingUnverifiedError extends Error {
  readonly contract: Address;
  readonly chain: string;
  constructor(chain: string, contract: Address, detail: string) {
    super(`Intent binding unverified on ${chain} at ${contract}: ${detail}. The deployed contract predates intent-bound authorizations and must be redeployed from the current contracts before gasless execution can sign for it.`);
    this.name = "IntentBindingUnverifiedError";
    this.chain = chain;
    this.contract = contract;
  }
}

export const gaslessRouterAbi = parseAbi([
  "struct BridgeParams { address from; uint256 amount; uint256 fee; uint32 destinationDomain; bytes32 mintRecipient; uint256 maxFee; uint32 minFinalityThreshold; bytes hookData; uint256 validAfter; uint256 validBefore; bytes32 nonce; bytes authSignature; }",
  "function bridgeWithAuthorization(BridgeParams p) external",
  "function transferWithAuthorizationFee(address from, address to, uint256 amount, uint256 fee, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes authSignature) external",
  "function depositGatewayWithAuthorization(address depositor, uint256 amount, uint256 fee, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes authSignature) external",
  "function paused() view returns (bool)",
  "function feeBps() view returns (uint256)",
  "function flatFeeCap() view returns (uint256)",
]);


const BRIDGE_INTENT_TYPEHASH = keccak256(
  toHex("FazerBridgeIntent(address router,uint256 chainId,address from,uint256 amount,uint256 fee,uint32 destinationDomain,bytes32 mintRecipient,uint256 maxFee,uint32 minFinalityThreshold,bytes32 hookDataHash,bytes32 salt)"),
);
const TRANSFER_INTENT_TYPEHASH = keccak256(
  toHex("FazerTransferIntent(address router,uint256 chainId,address from,address to,uint256 amount,uint256 fee,bytes32 salt)"),
);
const GATEWAY_DEPOSIT_INTENT_TYPEHASH = keccak256(
  toHex("FazerGatewayDepositIntent(address router,uint256 chainId,address depositor,uint256 amount,uint256 fee,bytes32 salt)"),
);
const ESCROW_PAY_INTENT_TYPEHASH = keccak256(
  toHex("DotsPayIntent(address escrow,uint256 chainId,address from,address token,address to,uint256 total,uint256 fee,bytes32 salt)"),
);
const ESCROW_DEPOSIT_INTENT_TYPEHASH = keccak256(
  toHex("DotsDepositIntent(address escrow,uint256 chainId,address from,address token,uint256 total,uint256 fee,bytes32 recipient,uint256 refundDelay,bytes32 salt)"),
);

function intentHash(typehash: Hex, fields: Array<{ type: string }>, values: readonly unknown[]): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, ...fields], [typehash, ...values]));
}

/** Matches FazerGaslessRouter.bridgeIntentNonce bit-for-bit; the EIP-3009 signature signs this bound nonce. */
export function computeBridgeIntentNonce(params: {
  router: Address;
  chainId: bigint;
  from: Address;
  amount: bigint;
  fee: bigint;
  destinationDomain: number;
  mintRecipient: Hex;
  maxFee: bigint;
  minFinalityThreshold: number;
  hookDataHash: Hex;
  salt: Hex;
}): Hex {
  return intentHash(
    BRIDGE_INTENT_TYPEHASH,
    [
      { type: "address" },
      { type: "uint256" },
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint32" },
      { type: "bytes32" },
      { type: "uint256" },
      { type: "uint32" },
      { type: "bytes32" },
      { type: "bytes32" },
    ],
    [
      params.router,
      params.chainId,
      params.from,
      params.amount,
      params.fee,
      params.destinationDomain,
      params.mintRecipient,
      params.maxFee,
      params.minFinalityThreshold,
      params.hookDataHash,
      params.salt,
    ],
  );
}

/** Matches FazerGaslessRouter.transferIntentNonce bit-for-bit. */
export function computeTransferIntentNonce(params: {
  router: Address;
  chainId: bigint;
  from: Address;
  to: Address;
  amount: bigint;
  fee: bigint;
  salt: Hex;
}): Hex {
  return intentHash(
    TRANSFER_INTENT_TYPEHASH,
    [
      { type: "address" },
      { type: "uint256" },
      { type: "address" },
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "bytes32" },
    ],
    [params.router, params.chainId, params.from, params.to, params.amount, params.fee, params.salt],
  );
}

/** Matches FazerGaslessRouter.gatewayDepositIntentNonce bit-for-bit. */
export function computeGatewayDepositIntentNonce(params: {
  router: Address;
  chainId: bigint;
  depositor: Address;
  amount: bigint;
  fee: bigint;
  salt: Hex;
}): Hex {
  return intentHash(
    GATEWAY_DEPOSIT_INTENT_TYPEHASH,
    [
      { type: "address" },
      { type: "uint256" },
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "bytes32" },
    ],
    [params.router, params.chainId, params.depositor, params.amount, params.fee, params.salt],
  );
}

/** Matches DotsPayEscrow.payIntentNonce bit-for-bit. */
export function computeEscrowPayIntentNonce(params: {
  escrow: Address;
  chainId: bigint;
  from: Address;
  token: Address;
  to: Address;
  total: bigint;
  fee: bigint;
  salt: Hex;
}): Hex {
  return intentHash(
    ESCROW_PAY_INTENT_TYPEHASH,
    [
      { type: "address" },
      { type: "uint256" },
      { type: "address" },
      { type: "address" },
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "bytes32" },
    ],
    [params.escrow, params.chainId, params.from, params.token, params.to, params.total, params.fee, params.salt],
  );
}

/** Matches DotsPayEscrow.depositIntentNonce bit-for-bit. */
export function computeEscrowDepositIntentNonce(params: {
  escrow: Address;
  chainId: bigint;
  from: Address;
  token: Address;
  total: bigint;
  fee: bigint;
  recipient: Hex;
  refundDelay: bigint;
  salt: Hex;
}): Hex {
  return intentHash(
    ESCROW_DEPOSIT_INTENT_TYPEHASH,
    [
      { type: "address" },
      { type: "uint256" },
      { type: "address" },
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "bytes32" },
      { type: "uint256" },
      { type: "bytes32" },
    ],
    [
      params.escrow,
      params.chainId,
      params.from,
      params.token,
      params.total,
      params.fee,
      params.recipient,
      params.refundDelay,
      params.salt,
    ],
  );
}

/* ---- Intent-binding deployment verification -----------------------------------------------
 * Every gasless authorization below signs an intent-bound nonce, which only a binding deployment
 * accepts. Before the first signature for a given contract, the contract's own nonce view is
 * probed with fixed, field-distinct values and compared bit-for-bit with the local computation:
 * agreement proves the exact binding version is deployed (the views are pure functions of their
 * inputs, so one vector validates every vector). Positive results cache for the process lifetime
 * because these contracts are immutable - the same address can never host different bytecode.
 * A missing or mismatching view fails closed with IntentBindingUnverifiedError, uncached, so a
 * redeployed contract passes on the very next attempt without a restart.
 */

const intentNonceViewAbi = parseAbi([
  "function transferIntentNonce(address from, address to, uint256 amount, uint256 fee, bytes32 salt) view returns (bytes32)",
  "function bridgeIntentNonce(address from, uint256 amount, uint256 fee, uint32 destinationDomain, bytes32 mintRecipient, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData, bytes32 salt) view returns (bytes32)",
  "function gatewayDepositIntentNonce(address depositor, uint256 amount, uint256 fee, bytes32 salt) view returns (bytes32)",
  "function payIntentNonce(address from, address token, address to, uint256 total, uint256 fee, bytes32 salt) view returns (bytes32)",
  "function depositIntentNonce(address from, address token, uint256 total, uint256 fee, bytes32 recipient, uint256 refundDelay, bytes32 salt) view returns (bytes32)",
]);

/** Fixed probe values: every field distinct and non-zero, so no accidental collisions hide an encoding drift. */
const PROBE = {
  actor: "0x00000000000000000000000000000000000000a1" as Address,
  target: "0x00000000000000000000000000000000000000b2" as Address,
  token: "0x00000000000000000000000000000000000000c3" as Address,
  amount: 123456789n,
  fee: 12345n,
  maxFee: 987654n,
  destinationDomain: 7,
  minFinalityThreshold: 1000,
  mintRecipient: ("0x" + "aa".repeat(32)) as Hex,
  hookData: "0x1234abcd" as Hex,
  recipient: ("0x" + "cc".repeat(32)) as Hex,
  refundDelay: 86400n,
  salt: ("0x" + "dd".repeat(32)) as Hex,
};

/** Positive verifications, keyed by mode + chain + contract + function; immutable contracts never need re-probing. */
const intentBindingVerified = new Set<string>();

async function probeIntentNonce(
  chainLabel: string,
  contract: Address,
  functionName: "transferIntentNonce" | "bridgeIntentNonce" | "gatewayDepositIntentNonce" | "payIntentNonce" | "depositIntentNonce",
  args: readonly unknown[],
  expected: Hex,
  cacheKey: string,
  client: { readContract: (opts: never) => Promise<unknown> },
): Promise<void> {
  if (intentBindingVerified.has(cacheKey)) return;
  let onchain: unknown;
  try {
    onchain = await client.readContract({
      address: contract,
      abi: intentNonceViewAbi,
      functionName,
      args,
    } as never);
  } catch (error) {
    if (error instanceof Error && /revert|function|selector|empty/i.test(error.message)) {
      throw new IntentBindingUnverifiedError(chainLabel, contract, `${functionName} does not exist on the deployment`);
    }
    throw error;
  }
  if (typeof onchain !== "string") {
    throw new IntentBindingUnverifiedError(chainLabel, contract, `${functionName} returned no nonce`);
  }
  if (onchain.toLowerCase() !== expected.toLowerCase()) {
    throw new IntentBindingUnverifiedError(chainLabel, contract, `${functionName} computes a different nonce than this codebase`);
  }
  intentBindingVerified.add(cacheKey);
}

/** Fail-closed proof that the router at `router` on `chain` is the intent-binding deployment, for one flow kind. */
export async function assertRouterIntentBinding(params: {
  chain: CctpChainId;
  router: Address;
  kind: "transfer" | "bridge" | "gatewayDeposit";
  networkMode?: NetworkMode;
}): Promise<void> {
  const mode = parseNetworkMode(params.networkMode);
  const cfg = cctpChainsForMode(mode)[params.chain];
  if (!cfg.chain) throw new Error(`${params.chain} does not support EVM EIP-3009`);
  const chainId = BigInt(cfg.chain.id);
  const cacheKey = `${mode}:${cfg.chain.id}:${params.router.toLowerCase()}:${params.kind}`;
  if (intentBindingVerified.has(cacheKey)) return;
  const client = cctpPublicClient(params.chain, mode) as unknown as { readContract: (opts: never) => Promise<unknown> };
  const label = cfg.name;

  if (params.kind === "transfer") {
    const expected = computeTransferIntentNonce({
      router: params.router, chainId, from: PROBE.actor, to: PROBE.target,
      amount: PROBE.amount, fee: PROBE.fee, salt: PROBE.salt,
    });
    return probeIntentNonce(label, params.router, "transferIntentNonce",
      [PROBE.actor, PROBE.target, PROBE.amount, PROBE.fee, PROBE.salt], expected, cacheKey, client);
  }
  if (params.kind === "bridge") {
    const expected = computeBridgeIntentNonce({
      router: params.router, chainId, from: PROBE.actor, amount: PROBE.amount, fee: PROBE.fee,
      destinationDomain: PROBE.destinationDomain, mintRecipient: PROBE.mintRecipient, maxFee: PROBE.maxFee,
      minFinalityThreshold: PROBE.minFinalityThreshold, hookDataHash: keccak256(PROBE.hookData), salt: PROBE.salt,
    });
    return probeIntentNonce(label, params.router, "bridgeIntentNonce",
      [PROBE.actor, PROBE.amount, PROBE.fee, PROBE.destinationDomain, PROBE.mintRecipient, PROBE.maxFee,
       PROBE.minFinalityThreshold, PROBE.hookData, PROBE.salt], expected, cacheKey, client);
  }
  const expected = computeGatewayDepositIntentNonce({
    router: params.router, chainId, depositor: PROBE.actor, amount: PROBE.amount, fee: PROBE.fee, salt: PROBE.salt,
  });
  return probeIntentNonce(label, params.router, "gatewayDepositIntentNonce",
    [PROBE.actor, PROBE.amount, PROBE.fee, PROBE.salt], expected, cacheKey, client);
}

/** Fail-closed proof that the escrow at `escrow` on the mode's home chain is the intent-binding deployment. */
export async function assertEscrowIntentBinding(params: {
  escrow: Address;
  kind: "pay" | "deposit";
  homeChainId: number;
  homeChainLabel: string;
  client: { readContract: (opts: never) => Promise<unknown> };
  networkMode?: NetworkMode;
}): Promise<void> {
  const mode = parseNetworkMode(params.networkMode);
  const chainId = BigInt(params.homeChainId);
  const cacheKey = `${mode}:${params.homeChainId}:${params.escrow.toLowerCase()}:${params.kind}`;
  if (intentBindingVerified.has(cacheKey)) return;

  if (params.kind === "pay") {
    const expected = computeEscrowPayIntentNonce({
      escrow: params.escrow, chainId, from: PROBE.actor, token: PROBE.token, to: PROBE.target,
      total: PROBE.amount, fee: PROBE.fee, salt: PROBE.salt,
    });
    return probeIntentNonce(params.homeChainLabel, params.escrow, "payIntentNonce",
      [PROBE.actor, PROBE.token, PROBE.target, PROBE.amount, PROBE.fee, PROBE.salt], expected, cacheKey, params.client);
  }
  const expected = computeEscrowDepositIntentNonce({
    escrow: params.escrow, chainId, from: PROBE.actor, token: PROBE.token, total: PROBE.amount,
    fee: PROBE.fee, recipient: PROBE.recipient, refundDelay: PROBE.refundDelay, salt: PROBE.salt,
  });
  return probeIntentNonce(params.homeChainLabel, params.escrow, "depositIntentNonce",
    [PROBE.actor, PROBE.token, PROBE.amount, PROBE.fee, PROBE.recipient, PROBE.refundDelay, PROBE.salt], expected, cacheKey, params.client);
}

const EIP712_DOMAIN_TYPES = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
] as const;

const RECEIVE_WITH_AUTHORIZATION_TYPES = {
  EIP712Domain: EIP712_DOMAIN_TYPES,
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export interface UsdcEip712Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
}

const domainCache = new Map<string, UsdcEip712Domain>();

/**
 * Reads and caches the exact EIP-712 domain (`name`, `version`, `chainId`, `verifyingContract`)
 * from the chain's USDC contract and verifies its hash equals on-chain `DOMAIN_SEPARATOR()`.
 * Prevents signature failures where Arbitrum/Avalanche return `"USD Coin"` while Base/Monad/Arc return `"USDC"`.
 */
export async function getUsdcEip712Domain(chainId: CctpChainId, inputMode: unknown = "mainnet"): Promise<UsdcEip712Domain> {
  const mode = parseNetworkMode(inputMode);
  const cfg = cctpChainsForMode(mode)[chainId];
  if (cfg.isSolana || !cfg.chain) {
    throw new Error(`${chainId} does not support EVM EIP-3009`);
  }
  const usdc = cfg.usdcAddress as Address;
  const cacheKey = `${mode}:${cfg.chain.id}:${usdc.toLowerCase()}`;
  const cached = domainCache.get(cacheKey);
  if (cached) return cached;

  const client = cctpPublicClient(chainId, mode);
  const [name, version, onChainSeparator] = await Promise.all([
    client.readContract({ address: usdc, abi: usdcDomainAbi, functionName: "name" }),
    client.readContract({ address: usdc, abi: usdcDomainAbi, functionName: "version" }),
    client.readContract({ address: usdc, abi: usdcDomainAbi, functionName: "DOMAIN_SEPARATOR" }),
  ]);

  const computed = hashDomain({
    domain: {
      name,
      version,
      chainId: BigInt(cfg.chain.id),
      verifyingContract: usdc,
    },
    types: { EIP712Domain: EIP712_DOMAIN_TYPES },
  });

  if (computed.toLowerCase() !== onChainSeparator.toLowerCase()) {
    throw new Error(
      `USDC EIP-712 DOMAIN_SEPARATOR mismatch on ${cfg.name}: computed ${computed}, on-chain ${onChainSeparator}`,
    );
  }

  const domain: UsdcEip712Domain = {
    name,
    version,
    chainId: cfg.chain.id,
    verifyingContract: usdc,
  };
  domainCache.set(cacheKey, domain);
  return domain;
}

/**
 * Deterministic 32-byte EIP-3009 nonce bound to `(scope, userId, idempotencyKey)`.
 * Guarantees on-chain idempotency: even if two workers ever raced, USDC's `authorizationState`
 * consumes this nonce once and makes double-charging gas or the 0.05% fee impossible.
 */
export function deterministicEip3009Nonce(
  scope: string,
  userId: string,
  idempotencyKey: string,
): Hex {
  return keccak256(toHex(`fazer-eip3009:v1:${scope}:${userId}:${idempotencyKey}`));
}

/** Normalizes 65-byte ECDSA signatures so `v` is always `27` or `28`. */
export function normalizeEcdsaSignature65(sig: Hex): Hex {
  const clean = sig.startsWith("0x") ? sig.slice(2) : sig;
  if (clean.length !== 130) {
    throw new Error(`Expected 65-byte ECDSA signature, got ${clean.length / 2} bytes`);
  }
  const vByte = Number.parseInt(clean.slice(128, 130), 16);
  const normalizedV = vByte < 27 ? vByte + 27 : vByte;
  if (normalizedV !== 27 && normalizedV !== 28) {
    throw new Error(`Invalid ECDSA recovery byte v=${vByte}`);
  }
  return (`0x${clean.slice(0, 128)}${normalizedV.toString(16).padStart(2, "0")}`) as Hex;
}

export interface SignedReceiveAuthorization {
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
  signature: Hex;
}

/**
 * Signs an off-chain EIP-3009 `ReceiveWithAuthorization` using the user's Circle Developer-Controlled
 * EOA wallet (`signTypedData`, 0 native gas) and verifies `ecrecover` locally before returning.
 */
export async function signUsdcReceiveAuthorization(params: {
  chainId: CctpChainId;
  walletId: string;
  from: Address;
  to: Address;
  value: bigint;
  nonce: Hex;
  validWindowSeconds?: number;
  memo?: string;
  networkMode?: NetworkMode;
}): Promise<SignedReceiveAuthorization> {
  const mode = parseNetworkMode(params.networkMode);
  if (params.value <= 0n) {
    throw new Error("EIP-3009 authorization value must be positive");
  }
  const domain = await getUsdcEip712Domain(params.chainId, mode);
  const validAfter = 0n;
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + (params.validWindowSeconds ?? 900));

  const typedData = {
    domain,
    types: RECEIVE_WITH_AUTHORIZATION_TYPES,
    primaryType: "ReceiveWithAuthorization" as const,
    message: {
      from: params.from,
      to: params.to,
      value: params.value.toString(),
      validAfter: validAfter.toString(),
      validBefore: validBefore.toString(),
      nonce: params.nonce,
    },
  };

  const rawSig = await signGatewayBurnIntentWithCircleWallet({
    walletId: params.walletId,
    typedData,
    memo: params.memo ?? `Fazer ${cctpChainsForMode(mode)[params.chainId].shortName} USDC Authorization`,
    networkMode: mode,
  });
  const signature = normalizeEcdsaSignature65(rawSig);

  const recovered = await recoverTypedDataAddress({
    domain: {
      name: domain.name,
      version: domain.version,
      chainId: BigInt(domain.chainId),
      verifyingContract: domain.verifyingContract,
    },
    types: {
      ReceiveWithAuthorization: RECEIVE_WITH_AUTHORIZATION_TYPES.ReceiveWithAuthorization,
    },
    primaryType: "ReceiveWithAuthorization",
    message: {
      from: params.from,
      to: params.to,
      value: params.value,
      validAfter,
      validBefore,
      nonce: params.nonce,
    },
    signature,
  });

  if (recovered.toLowerCase() !== params.from.toLowerCase()) {
    throw new Error(
      `EIP-3009 signature recovery mismatch: expected ${params.from}, got ${recovered}`,
    );
  }

  return {
    from: params.from,
    to: params.to,
    value: params.value,
    validAfter,
    validBefore,
    nonce: params.nonce,
    signature,
  };
}

/** Checks whether a deterministic EIP-3009 nonce was already consumed on-chain (for crash-recovery reconciliation). */
export async function isEip3009NonceUsed(
  chainId: CctpChainId,
  authorizer: Address,
  nonce: Hex,
  inputMode: unknown = "mainnet",
): Promise<boolean> {
  const mode = parseNetworkMode(inputMode);
  const cfg = cctpChainsForMode(mode)[chainId];
  if (cfg.isSolana || !cfg.chain) return false;
  try {
    return await cctpPublicClient(chainId, mode).readContract({
      address: cfg.usdcAddress as Address,
      abi: usdcDomainAbi,
      functionName: "authorizationState",
      args: [authorizer, nonce],
    });
  } catch {
    return false;
  }
}

/** Builds dummy `transferWithAuthorizationFee` calldata for accurate pre-flight gas estimation. */
export function buildDummyGaslessSendCalldata(from: Address, to: Address, amountUnits: bigint, feeUnits: bigint): Hex {
  const dummySig = (`0x${"11".repeat(64)}1b`) as Hex;
  const dummyNonce = (`0x${"22".repeat(32)}`) as Hex;
  return encodeFunctionData({
    abi: gaslessRouterAbi,
    functionName: "transferWithAuthorizationFee",
    args: [from, to, amountUnits > 0n ? amountUnits : 1_000_000n, feeUnits, 0n, 4_000_000_000n, dummyNonce, dummySig],
  });
}

/** Builds dummy `bridgeWithAuthorization` calldata for accurate pre-flight gas + L1 calldata estimation. */
export function buildDummyGaslessBridgeCalldata(params: {
  from: Address;
  amountUnits: bigint;
  feeUnits: bigint;
  destinationDomain: number;
  mintRecipientBytes32: Hex;
  maxFeeUnits: bigint;
  minFinalityThreshold: number;
  hookData?: Hex;
}): Hex {
  const dummySig = (`0x${"11".repeat(64)}1b`) as Hex;
  const dummyNonce = (`0x${"22".repeat(32)}`) as Hex;
  const safeAmount = params.amountUnits > 10_000n ? params.amountUnits : 1_000_000n;
  const safeMaxFee = params.maxFeeUnits < safeAmount ? params.maxFeeUnits : 0n;
  return encodeFunctionData({
    abi: gaslessRouterAbi,
    functionName: "bridgeWithAuthorization",
    args: [
      {
        from: params.from,
        amount: safeAmount,
        fee: params.feeUnits,
        destinationDomain: params.destinationDomain,
        mintRecipient: params.mintRecipientBytes32,
        maxFee: safeMaxFee,
        minFinalityThreshold: params.minFinalityThreshold,
        hookData: params.hookData ?? "0x",
        validAfter: 0n,
        validBefore: 4_000_000_000n,
        nonce: dummyNonce,
        authSignature: dummySig,
      },
    ],
  });
}

/** Builds dummy `depositGatewayWithAuthorization` calldata for accurate pre-flight gas estimation. */
export function buildDummyGaslessGatewayDepositCalldata(
  depositor: Address,
  amountUnits: bigint,
  feeUnits: bigint,
): Hex {
  const dummySig = (`0x${"11".repeat(64)}1b`) as Hex;
  const dummyNonce = (`0x${"22".repeat(32)}`) as Hex;
  return encodeFunctionData({
    abi: gaslessRouterAbi,
    functionName: "depositGatewayWithAuthorization",
    args: [
      depositor,
      amountUnits > 0n ? amountUnits : 1_000_000n,
      feeUnits,
      0n,
      4_000_000_000n,
      dummyNonce,
      dummySig,
    ],
  });
}

/**
 * Executes a 1-transaction gasless CCTP V2 burn + atomic fee settlement on `sourceChain`:
 * 1. User's Circle EOA signs off-chain EIP-3009 `ReceiveWithAuthorization` (`amount + fee`).
 * 2. Fazer's relayer broadcasts `FazerGaslessRouter.bridgeWithAuthorization` paying native gas.
 */
export async function executeGaslessRouterBridge(params: {
  sourceChain: CctpChainId;
  walletId: string;
  from: Address;
  router: Address;
  amountUnits: bigint;
  feeUnits: bigint;
  destinationDomain: number;
  mintRecipientBytes32: Hex;
  maxFeeUnits: bigint;
  minFinalityThreshold: number;
  hookData?: Hex;
  nonce: Hex;
  onAuthorized?: () => void;
  onBurnHash?: (txHash: Hex) => Promise<void> | void;
  networkMode?: NetworkMode;
}): Promise<{ txHash: Hex; costWei: bigint }> {
  const mode = parseNetworkMode(params.networkMode);
  const sourceCfg = cctpChainsForMode(mode)[params.sourceChain];
  if (!sourceCfg.chain) throw new Error(`${params.sourceChain} does not support EVM EIP-3009`);
  const hookData = params.hookData ?? "0x";
  // Fail closed unless this exact router is the intent-binding deployment: signing an
  // intent-bound nonce for a non-binding contract would only waste relayer gas on a revert,
  // while signing a bare salt for one is what the replay attacks eat. Neither is ever signed.
  await assertRouterIntentBinding({ chain: params.sourceChain, router: params.router, kind: "bridge", networkMode: mode });
  const signedNonce = computeBridgeIntentNonce({
    router: params.router,
    chainId: BigInt(sourceCfg.chain.id),
    from: params.from,
    amount: params.amountUnits,
    fee: params.feeUnits,
    destinationDomain: params.destinationDomain,
    mintRecipient: params.mintRecipientBytes32,
    maxFee: params.maxFeeUnits,
    minFinalityThreshold: params.minFinalityThreshold,
    hookDataHash: keccak256(hookData),
    salt: params.nonce,
  });
  const auth = await signUsdcReceiveAuthorization({
    chainId: params.sourceChain,
    walletId: params.walletId,
    from: params.from,
    to: params.router,
    value: params.amountUnits + params.feeUnits,
    nonce: signedNonce,
    memo: `Fazer Bridge ${sourceCfg.shortName}`,
    networkMode: mode,
  });
  params.onAuthorized?.();

  const data = encodeFunctionData({
    abi: gaslessRouterAbi,
    functionName: "bridgeWithAuthorization",
    args: [
      {
        from: params.from,
        amount: params.amountUnits,
        fee: params.feeUnits,
        destinationDomain: params.destinationDomain,
        mintRecipient: params.mintRecipientBytes32,
        maxFee: params.maxFeeUnits,
        minFinalityThreshold: params.minFinalityThreshold,
        hookData,
        validAfter: auth.validAfter,
        validBefore: auth.validBefore,
        nonce: params.nonce,
        authSignature: auth.signature,
      },
    ],
  });

  return executeEvmRelayerTx({
    chainId: params.sourceChain,
    to: params.router,
    data,
    onTxHash: params.onBurnHash,
    networkMode: mode,
  });
}

/**
 * Executes a 1-transaction gasless P2P USDC transfer + atomic fee settlement on `chain`:
 * Pulls `recipientUnits + feeUnits` from `from`, sends `recipientUnits` to `to`, and `feeUnits` to `treasury`.
 */
export async function executeGaslessRouterSend(params: {
  chain: CctpChainId;
  walletId: string;
  from: Address;
  to: Address;
  router: Address;
  recipientUnits: bigint;
  feeUnits: bigint;
  nonce: Hex;
  onTxHash?: (txHash: Hex) => Promise<void> | void;
  networkMode?: NetworkMode;
}): Promise<{ txHash: Hex; costWei: bigint }> {
  const mode = parseNetworkMode(params.networkMode);
  const chainCfg = cctpChainsForMode(mode)[params.chain];
  if (!chainCfg.chain) throw new Error(`${params.chain} does not support EVM EIP-3009`);
  await assertRouterIntentBinding({ chain: params.chain, router: params.router, kind: "transfer", networkMode: mode });
  const signedNonce = computeTransferIntentNonce({
    router: params.router,
    chainId: BigInt(chainCfg.chain.id),
    from: params.from,
    to: params.to,
    amount: params.recipientUnits,
    fee: params.feeUnits,
    salt: params.nonce,
  });
  const auth = await signUsdcReceiveAuthorization({
    chainId: params.chain,
    walletId: params.walletId,
    from: params.from,
    to: params.router,
    value: params.recipientUnits + params.feeUnits,
    nonce: signedNonce,
    memo: `Fazer Send ${cctpChainsForMode(mode)[params.chain].shortName}`,
    networkMode: mode,
  });

  const data = encodeFunctionData({
    abi: gaslessRouterAbi,
    functionName: "transferWithAuthorizationFee",
    args: [
      params.from,
      params.to,
      params.recipientUnits,
      params.feeUnits,
      auth.validAfter,
      auth.validBefore,
      params.nonce,
      auth.signature,
    ],
  });

  return executeEvmRelayerTx({
    chainId: params.chain,
    to: params.router,
    data,
    onTxHash: params.onTxHash,
    networkMode: mode,
  });
}

/**
 * Executes a 1-transaction gasless Circle Gateway deposit + atomic gas-fee recovery on `sourceChain`:
 * Pulls `netDepositUnits + gasFeeUnits` from `depositor`, sends `gasFeeUnits` to `treasury`,
 * and calls `GatewayWallet.depositFor(usdc, depositor, netDepositUnits)`.
 */
export async function executeGaslessRouterGatewayDeposit(params: {
  sourceChain: CctpChainId;
  walletId: string;
  depositor: Address;
  router: Address;
  netDepositUnits: bigint;
  gasFeeUnits: bigint;
  nonce: Hex;
  onAuthorized?: () => void;
  onTxHash?: (txHash: Hex) => void;
  networkMode?: NetworkMode;
}): Promise<{ txHash: Hex; costWei: bigint }> {
  const mode = parseNetworkMode(params.networkMode);
  const sourceCfg = cctpChainsForMode(mode)[params.sourceChain];
  if (!sourceCfg.chain) throw new Error(`${params.sourceChain} does not support EVM EIP-3009`);
  await assertRouterIntentBinding({ chain: params.sourceChain, router: params.router, kind: "gatewayDeposit", networkMode: mode });
  const signedNonce = computeGatewayDepositIntentNonce({
    router: params.router,
    chainId: BigInt(sourceCfg.chain.id),
    depositor: params.depositor,
    amount: params.netDepositUnits,
    fee: params.gasFeeUnits,
    salt: params.nonce,
  });
  const auth = await signUsdcReceiveAuthorization({
    chainId: params.sourceChain,
    walletId: params.walletId,
    from: params.depositor,
    to: params.router,
    value: params.netDepositUnits + params.gasFeeUnits,
    nonce: signedNonce,
    memo: `Fazer Gateway Deposit ${sourceCfg.shortName}`,
    networkMode: mode,
  });
  params.onAuthorized?.();

  const data = encodeFunctionData({
    abi: gaslessRouterAbi,
    functionName: "depositGatewayWithAuthorization",
    args: [
      params.depositor,
      params.netDepositUnits,
      params.gasFeeUnits,
      auth.validAfter,
      auth.validBefore,
      params.nonce,
      auth.signature,
    ],
  });

  return executeEvmRelayerTx({
    chainId: params.sourceChain,
    to: params.router,
    data,
    onTxHash: params.onTxHash,
    networkMode: mode,
  });
}
