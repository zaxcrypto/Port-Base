import { createHash } from "node:crypto";
import {
  initiateDeveloperControlledWalletsClient,
  type EvmBlockchain,
} from "@circle-fin/developer-controlled-wallets";
import { eq } from "drizzle-orm";
import {
  encodeFunctionData,
  erc20Abi,
  formatEther,
  keccak256,
  toHex,
  type Address,
  type Chain,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { parseHexPrivateKey } from "./hot-keys";
import { publicClientForViemChain } from "./cctp";
import {
  encodeErc20Approve,
  encodeErc20Transfer,
  getBaseMainnetClient,
  getOrCreateCdpSmartAccount,
  sendCdpSponsoredCalls,
  sendSerializedBaseRelayerTx,
} from "./cdp";
import { escrowTokenAllowed } from "./escrow-allowlist";
import { mainnetTreasuryAddress } from "./treasury";
import { chainForMode, circleBlockchainForMode, USDC_ADDRESS, usdcAddressForMode } from "./chain";
import { escrowAbi } from "./escrow";
import { EnvironmentConfigError, getCircleEnvironmentConfig, getEscrowEnvironmentConfig, relayerWalletIdForMode } from "./env";
import { assertCircleBlockchainAllowed, circleBlockchainsForMode, NETWORK_MODES, parseNetworkMode, type NetworkMode } from "./network-mode";
import type { PaymentRail } from "./payments";
import type { RelayRail } from "./relay";
import { isTransient, withUpstreamRetry } from "./upstream";
import { assertEoaAccountType, LegacyScaWalletError, type StoredWallet, type WalletProvider } from "./wallets";

const USER_OP_EVENT_TOPIC =
  "0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f";
const MESSAGE_SENT_TOPIC =
  "0x8c5261668696ce22758910d05bab8f186d6eb247ceac2af2e82c7dc17669b036";

async function assertTxSucceededOnChain(
  chain: Chain | undefined,
  txHash: Hex,
  options?: { requireMessageSent?: boolean; waitForReceipt?: boolean; rpcUrl?: string; networkMode?: NetworkMode },
): Promise<void> {
  if (!chain) return;
  const client = publicClientForViemChain(chain, options?.rpcUrl, options?.networkMode);
  const receipt = options?.waitForReceipt
    ? await client.waitForTransactionReceipt({
        hash: txHash,
        confirmations: 1,
        timeout: 45_000,
      })
    : await client.getTransactionReceipt({ hash: txHash }).catch(() => null);
  if (!receipt) return;

  if (receipt.status === "reverted") {
    throw new Error(`Transaction reverted on ${chain.name}`);
  }

  for (const log of receipt.logs) {
    if (log.topics[0]?.toLowerCase() === USER_OP_EVENT_TOPIC && log.data.length >= 130) {
      const successWord = BigInt(`0x${log.data.slice(66, 130)}`);
      if (successWord === 0n) {
        throw new Error(`Transaction reverted inside smart account on ${chain.name}`);
      }
    }
  }

  if (options?.requireMessageSent) {
    const hasMessageSent = receipt.logs.some(
      (log) => log.topics[0]?.toLowerCase() === MESSAGE_SENT_TOPIC,
    );
    if (!hasMessageSent) {
      throw new Error(`CCTP burn did not emit MessageSent on ${chain.name}`);
    }
  }
}

/**
 * Circle developer-controlled wallets. Circle signs every transaction on our backend, so neither
 * the user nor Fazer holds a private key. Server-only: the API key and entity secret never reach a browser.
 */

type CircleSdkClient = ReturnType<typeof initiateDeveloperControlledWalletsClient>;
const clients = new Map<NetworkMode, CircleSdkClient>();
type CreateWalletsInput = Parameters<CircleSdkClient["createWallets"]>[0];

/**
 * Returns the isolated client for one Circle environment. Clients are keyed by mode so sandbox
 * credentials, entity secrets, wallet sets and API hosts can never be reused by a mainnet operation.
 */

export function circleClient(input: unknown = "mainnet"): CircleSdkClient {
  const config = getCircleEnvironmentConfig(input);
  const cached = clients.get(config.mode);
  if (cached) return cached;
  const created = initiateDeveloperControlledWalletsClient({
    apiKey: config.apiKey,
    entitySecret: config.entitySecret,
    baseUrl: config.apiBaseUrl,
  });
  clients.set(config.mode, created);
  return created;
}

/** Test hook and process-local cache reset; production callers never switch a client's environment. */
export function resetCircleClientsForTests(): void {
  clients.clear();
}

const FEE = { type: "level", config: { feeLevel: "MEDIUM" } } as const;

/**
 * All EVM blockchains provisioned together in one `createWallets` call so Circle
 * derives the exact same `EOA` `0x...` address across every EVM chain (including Arc).
 */
export const CIRCLE_MAINNET_EVM_BLOCKCHAINS: CreateWalletsInput["blockchains"] = [
  "ARC",
  "BASE",
  "ARB",
  "OP",
  "AVAX",
  "MATIC",
  "UNI",
  "MONAD",
];

export const CIRCLE_TESTNET_EVM_BLOCKCHAINS: CreateWalletsInput["blockchains"] = [
  "ARC-TESTNET",
  "BASE-SEPOLIA",
  "ARB-SEPOLIA",
  "OP-SEPOLIA",
  "AVAX-FUJI",
  "MATIC-AMOY",
  "UNI-SEPOLIA",
  "MONAD-TESTNET",
];

/** Mainnet by default: missing mode input always resolves to the live isolated environment. */
export const CIRCLE_EVM_BLOCKCHAINS = CIRCLE_MAINNET_EVM_BLOCKCHAINS;

export function circleEvmBlockchainsForMode(input: unknown = "mainnet"): CreateWalletsInput["blockchains"] {
  return parseNetworkMode(input) === "testnet" ? CIRCLE_TESTNET_EVM_BLOCKCHAINS : CIRCLE_MAINNET_EVM_BLOCKCHAINS;
}

/**
 * The request for a user's wallet: an EVM EOA provisioned across all supported EVM chains
 * in a single call so every EVM chain shares the exact same `0x...` address.
 */
export function walletCreateRequest(userId: string, idempotencyKey: string, walletSetId: string, inputMode: unknown = "mainnet"): CreateWalletsInput {
  const mode = parseNetworkMode(inputMode);
  const blockchains = circleEvmBlockchainsForMode(mode);
  for (const blockchain of blockchains) assertCircleBlockchainAllowed(mode, blockchain);
  return {
    walletSetId,
    blockchains,
    count: 1,
    accountType: "EOA",
    metadata: [{ name: "dots-user", refId: userId }],
    idempotencyKey,
  };
}

/**
 * The user's wallet on the mode's rail: mainnet resolves a deterministic CDP smart account on
 * Base; testnet provisions a unified EVM EOA across the Circle wallet set.
 */
export async function createUserWallet(userId: string, idempotencyKey: string, inputMode: unknown = "mainnet") {
  const mode = parseNetworkMode(inputMode);
  if (mode === "mainnet") {
    const { smartAccountAddress } = await getOrCreateCdpSmartAccount(userId);
    return { id: `cdp:${smartAccountAddress}`, address: smartAccountAddress, accountType: "EOA" as const };
  }
  const config = getCircleEnvironmentConfig(mode);
  const res = await circleClient(mode).createWallets(walletCreateRequest(userId, idempotencyKey, config.walletSetId, mode));
  const primaryBlockchain = circleBlockchainForMode(mode);
  const wallet =
    res.data?.wallets?.find((w) => w.blockchain === primaryBlockchain) ??
    res.data?.wallets?.[0];
  if (!wallet?.id || !wallet.address) throw new Error("Circle returned no wallet");
  assertCircleBlockchainAllowed(mode, wallet.blockchain);
  assertEoaAccountType(wallet.accountType);
  return { id: wallet.id, address: wallet.address, accountType: wallet.accountType };
}

/** A wallet already held for this user on the mode's rail, if any. */
export async function findUserWallet(userId: string, inputMode: unknown = "mainnet") {
  const mode = parseNetworkMode(inputMode);
  if (mode === "mainnet") {
    const { smartAccountAddress } = await getOrCreateCdpSmartAccount(userId);
    return { id: `cdp:${smartAccountAddress}`, address: smartAccountAddress, accountType: "EOA" as const };
  }
  const config = getCircleEnvironmentConfig(mode);
  const blockchain = circleBlockchainForMode(mode);
  const res = await circleClient(mode).listWallets({
    refId: userId,
    walletSetId: config.walletSetId,
    blockchain,
  });
  const found = (res.data?.wallets ?? [])
    .filter((w) => w.refId === userId && w.id && w.address)
    .sort((a, b) => (a.createDate ?? "").localeCompare(b.createDate ?? ""));
  const wallet = found[0];
  if (!wallet?.id || !wallet.address) return null;
  assertEoaAccountType(wallet.accountType);
  return { id: wallet.id, address: wallet.address, accountType: wallet.accountType };
}

// Hard cap on in-flight/cached EOA checks: without a bound, a burst of distinct wallet ids
// could grow this map unboundedly inside one instance. Oldest entries evict FIFO.
const MAX_EOA_WALLET_CHECKS = 5_000;
const eoaWalletChecks = new Map<string, Promise<void>>();

async function assertCircleWalletIsEoa(walletId: string, inputMode: unknown = "mainnet"): Promise<void> {
  const mode = parseNetworkMode(inputMode);
  const cacheKey = `${mode}:${walletId}`;
  const cached = eoaWalletChecks.get(cacheKey);
  if (cached) return cached;
  const check = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await circleClient(mode).getWallet({ id: walletId });
        assertEoaAccountType(res.data?.wallet?.accountType);
        return;
      } catch (err) {
        if (err instanceof LegacyScaWalletError || attempt === 1 || !isTransient(err)) throw err;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  })().catch((err) => {
    eoaWalletChecks.delete(cacheKey);
    throw err;
  });
  eoaWalletChecks.set(cacheKey, check);
  if (eoaWalletChecks.size > MAX_EOA_WALLET_CHECKS) {
    const oldest = eoaWalletChecks.keys().next().value;
    if (oldest !== undefined && oldest !== cacheKey) eoaWalletChecks.delete(oldest);
  }
  return check;
}

async function validateStoredWallet(wallet: StoredWallet): Promise<void> {
  // CDP smart accounts are contract wallets by design; the legacy EOA check does not apply.
  if (wallet.networkMode === "mainnet" || wallet.circleWalletId.startsWith("cdp:")) return;
  await assertCircleWalletIsEoa(wallet.circleWalletId, wallet.networkMode);
}

export const circleWalletProvider: WalletProvider = {
  createUserWallet,
  findUserWallet,
  validateStoredWallet,
};

// Hard cap on cached chain-wallet lists; entries also age out at their TTL (or a 5-minute
// default for any caller passing a longer ttlMs). Oldest entries evict FIFO past the cap.
const MAX_CHAIN_WALLET_LISTS = 2_000;
const CHAIN_WALLET_LIST_MAX_AGE_MS = 5 * 60 * 1000;
const chainWalletLists = new Map<
  string,
  { promise: Promise<Record<string, { id: string; address: Address }>>; at: number }
>();

function pruneChainWalletLists(now: number, ttlMs: number): void {
  const maxAge = Math.max(ttlMs, CHAIN_WALLET_LIST_MAX_AGE_MS);
  for (const [key, entry] of chainWalletLists) {
    if (now - entry.at >= maxAge) chainWalletLists.delete(key);
  }
  while (chainWalletLists.size > MAX_CHAIN_WALLET_LISTS) {
    const oldest = chainWalletLists.keys().next().value;
    if (oldest === undefined) break;
    chainWalletLists.delete(oldest);
  }
}

/**
 * Lists all Circle wallets held for this user across blockchains in the Wallet Set,
 * keyed by Circle blockchain identifier (e.g. "ARC-TESTNET", "BASE-SEPOLIA", "SOL-DEVNET").
 * Picks the earliest-created wallet per chain, or the wallet matching `expectedEvmAddress`
 * for EVM chains so all EVM chains always share the user's single unified EOA address.
 * `ttlMs` opts display-only callers into a short cache + in-flight dedupe; money paths
 * (account deletion, sweepers) call without it and always read Circle fresh.
 */
export async function listUserCircleWallets(
  userId: string,
  expectedEvmAddress?: Address,
  options?: { allowLegacySca?: boolean; ttlMs?: number; networkMode?: NetworkMode },
): Promise<Record<string, { id: string; address: Address }>> {
  const mode = parseNetworkMode(options?.networkMode);
  if (mode === "mainnet") {
    const addr = expectedEvmAddress ?? (await getOrCreateCdpSmartAccount(userId)).smartAccountAddress;
    return { BASE: { id: `cdp:${addr}`, address: addr } };
  }
  const ttlMs = options?.ttlMs ?? 0;
  const cacheKey = `${mode}|${userId}|${expectedEvmAddress?.toLowerCase() ?? ""}|${options?.allowLegacySca === true}`;
  const hit = chainWalletLists.get(cacheKey);
  if (ttlMs > 0 && hit && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = listUserCircleWalletsFresh(userId, expectedEvmAddress, options);
  if (ttlMs > 0) {
    pruneChainWalletLists(Date.now(), ttlMs);
    chainWalletLists.set(cacheKey, { promise, at: Date.now() });
    void promise.catch(() => {
      if (chainWalletLists.get(cacheKey)?.promise === promise) chainWalletLists.delete(cacheKey);
    });
  }
  return promise;
}

async function listUserCircleWalletsFresh(
  userId: string,
  expectedEvmAddress?: Address,
  options?: { allowLegacySca?: boolean; networkMode?: NetworkMode },
): Promise<Record<string, { id: string; address: Address }>> {
  const mode = parseNetworkMode(options?.networkMode);
  const walletSetId = getCircleEnvironmentConfig(mode).walletSetId;
  const res = await circleClient(mode).listWallets({ refId: userId, walletSetId });
  const sorted = [...(res.data?.wallets ?? [])].sort((a, b) =>
    (a.createDate ?? "").localeCompare(b.createDate ?? ""),
  );
  const expectedLower = expectedEvmAddress?.toLowerCase();
  const out: Record<string, { id: string; address: Address }> = {};
  for (const w of sorted) {
    if (!w.blockchain || !w.id || !w.address) continue;
    if (!circleBlockchainsForMode(mode).has(w.blockchain)) continue;
    const isSol = w.blockchain === (mode === "testnet" ? "SOL-DEVNET" : "SOL");
    if (!isSol && !options?.allowLegacySca) assertEoaAccountType(w.accountType);
    if (!isSol && expectedLower && w.address.toLowerCase() === expectedLower) {
      out[w.blockchain] = { id: w.id, address: w.address as Address };
      continue;
    }
    if (!out[w.blockchain]) {
      out[w.blockchain] = { id: w.id, address: w.address as Address };
    }
  }
  return out;
}

/**
 * Disconnects all Circle developer-controlled wallets from a permanently deleted Fazer user
 * by clearing/rewriting their `refId` in Circle's Wallet Set so the old wallets are never
 * associated with the user again.
 */
export async function dissociateDeletedUserCircleWallets(userId: string, inputMode?: unknown): Promise<void> {
  const modes = inputMode === undefined ? NETWORK_MODES : [parseNetworkMode(inputMode)];
  await Promise.all(modes.map(async (mode) => {
    // Nothing to dissociate on the CDP rail: smart accounts are tied to the user.
    if (mode === "mainnet") return;
    const walletSetId = getCircleEnvironmentConfig(mode).walletSetId;
    const res = await circleClient(mode).listWallets({ refId: userId, walletSetId });
    const userWallets = (res.data?.wallets ?? []).filter((w) => w.id);
    if (userWallets.length === 0) return;

    await Promise.all(
      userWallets.map((w) =>
        circleClient(mode).updateWallet({
          id: w.id,
          name: "deleted-user",
          refId: `deleted:${userId}`,
        }),
      ),
    );
  }));
}

/**
 * Resolves the Fazer `userId` (`refId`) that owns a Circle developer-controlled wallet ID.
 * Used by the Circle webhook handler to route inbound/outbound notifications for multi-chain
 * wallets that are not stored in the Arc-only `wallets` table.
 */
export async function resolveUserIdForCircleWallet(walletId: string, inputMode: unknown = "mainnet"): Promise<string | null> {
  if (parseNetworkMode(inputMode) === "mainnet") {
    try {
      const { db } = await import("@/db/client");
      const { wallets } = await import("@/db/schema");
      const rows = await db().select({ userId: wallets.userId }).from(wallets).where(eq(wallets.circleWalletId, walletId)).limit(1);
      return rows[0]?.userId ?? null;
    } catch {
      return null;
    }
  }
  const res = await circleClient(inputMode).getWallet({ id: walletId });
  const refId = res.data?.wallet?.refId;
  return typeof refId === "string" && refId.length > 0 ? refId : null;
}

type ContractCall = Parameters<ReturnType<typeof initiateDeveloperControlledWalletsClient>["createContractExecutionTransaction"]>[0];

/** USDC approve for exactly this payment's total, so the escrow can never pull more. */
export function approveRequest(p: {
  walletId: string;
  escrow: Address;
  totalUnits: bigint;
  idempotencyKey: string;
  networkMode?: NetworkMode;
  tokenAddress?: Address;
}): ContractCall {
  const token = p.tokenAddress ?? (p.networkMode ? usdcAddressForMode(p.networkMode) : USDC_ADDRESS);
  return {
    walletId: p.walletId,
    contractAddress: token,
    abiFunctionSignature: "approve(address,uint256)",
    abiParameters: [p.escrow, p.totalUnits.toString()],
    fee: FEE,
    idempotencyKey: p.idempotencyKey,
  };
}

/** DotsPayEscrow.pay: the recipient gets total - fee and the treasury gets fee, in one transaction. */
export function payRequest(p: {
  walletId: string;
  escrow: Address;
  to: Address;
  totalUnits: bigint;
  feeUnits: bigint;
  idempotencyKey: string;
  networkMode?: NetworkMode;
  tokenAddress?: Address;
}): ContractCall {
  const token = p.tokenAddress ?? (p.networkMode ? usdcAddressForMode(p.networkMode) : USDC_ADDRESS);
  return {
    walletId: p.walletId,
    contractAddress: p.escrow,
    abiFunctionSignature: "pay(address,address,uint256,uint256)",
    abiParameters: [token, p.to, p.totalUnits.toString(), p.feeUnits.toString()],
    fee: FEE,
    idempotencyKey: p.idempotencyKey,
  };
}

/**
 * DotsPayEscrow.deposit: holds total (fee included) for the X account behind `recipient`, claimable
 * until `refundDelay` seconds after it is mined.
 */
export function depositRequest(p: {
  walletId: string;
  escrow: Address;
  totalUnits: bigint;
  feeUnits: bigint;
  recipient: Hex;
  refundDelay: bigint;
  idempotencyKey: string;
  networkMode?: NetworkMode;
  tokenAddress?: Address;
}): ContractCall {
  const token = p.tokenAddress ?? (p.networkMode ? usdcAddressForMode(p.networkMode) : USDC_ADDRESS);
  return {
    walletId: p.walletId,
    contractAddress: p.escrow,
    abiFunctionSignature: "deposit(address,uint256,uint256,bytes32,uint256)",
    abiParameters: [token, p.totalUnits.toString(), p.feeUnits.toString(), p.recipient, p.refundDelay.toString()],
    fee: FEE,
    idempotencyKey: p.idempotencyKey,
  };
}

/** How long to wait for an approval to confirm before giving up (polling never runs unbounded). */
const APPROVAL_TIMEOUT_MS = 120_000;

/**
 * Signs an off-chain EIP-3009 `ReceiveWithAuthorization` from the user's Arc Circle EOA wallet
 * (0 native gas) so Fazer's Gas-Station-sponsored Arc SCA relayer (`RELAYER_WALLET_ID`) can execute
 * `payWithAuthorization` or `depositWithAuthorization` in a single transaction.
 */
async function signArcEscrowAuthorization(p: {
  userWalletId: string;
  escrow: Address;
  totalUnits: bigint;
  transferIdempotencyKey: string;
  networkMode?: NetworkMode;
  bindNonce: (from: Address, salt: Hex) => Hex;
}): Promise<{ from: Address; validBefore: bigint; salt: Hex; signature: Hex }> {
  const mode = parseNetworkMode(p.networkMode);
  const walletRes = await circleClient(mode).getWallet({ id: p.userWalletId });
  assertEoaAccountType(walletRes.data?.wallet?.accountType);
  const fromAddr = walletRes.data?.wallet?.address;
  if (!fromAddr || !/^0x[0-9a-fA-F]{40}$/.test(fromAddr)) {
    throw new Error("Circle returned no valid sender address for social payment");
  }
  const from = fromAddr as Address;
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 900);
  const salt = keccak256(toHex(`dots-escrow-auth:v1:${p.transferIdempotencyKey}`));
  const signedNonce = p.bindNonce(from, salt);

  const typedData = {
    domain: {
      name: mode === "mainnet" ? "USD Coin" : "USDC",
      version: "2",
      chainId: chainForMode(mode).id,
      verifyingContract: usdcAddressForMode(mode),
    },
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      ReceiveWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "ReceiveWithAuthorization" as const,
    message: {
      from,
      to: p.escrow,
      value: p.totalUnits.toString(),
      validAfter: "0",
      validBefore: validBefore.toString(),
      nonce: signedNonce,
    },
  };

  const sigRes = await circleClient(mode).signTypedData({
    walletId: p.userWalletId,
    data: JSON.stringify(typedData),
    memo: "Fazer Arc Social Payment Authorization",
  });
  const rawSig = sigRes.data?.signature;
  if (!rawSig || !rawSig.startsWith("0x") || rawSig.length !== 132) {
    throw new Error("Circle signTypedData returned an invalid EIP-3009 signature");
  }
  const vByte = Number.parseInt(rawSig.slice(130, 132), 16);
  const normalizedV = vByte < 27 ? vByte + 27 : vByte;
  const signature = `0x${rawSig.slice(2, 130)}${normalizedV.toString(16).padStart(2, "0")}` as Hex;

  return { from, validBefore, salt, signature };
}

/** Looks up the Fazer user behind a `cdp:<address>` wallet id so user ops can be sent for them. */
async function userIdForCdpWalletId(walletId: string): Promise<string> {
  const { db } = await import("@/db/client");
  const { wallets } = await import("@/db/schema");
  const rows = await db().select({ userId: wallets.userId }).from(wallets).where(eq(wallets.circleWalletId, walletId)).limit(1);
  if (!rows[0]?.userId) throw new Error(`No Fazer user found for wallet ${walletId.slice(0, 18)}`);
  return rows[0].userId;
}

const NATIVE_TOKEN = "0x0000000000000000000000000000000000000000" as Address;

/**
 * The escrow-call batch an asset needs: ERC-20 gets an exact approve ahead of the call, like the
 * legacy USDC path; native ETH travels as the call's value instead (no approve exists for ETH).
 */
export function escrowCallBatch(p: { escrow: Address; token: Address; units: bigint; calldata: Hex }): Array<{ to: Address; data?: Hex; value?: bigint }> {
  if (p.token.toLowerCase() === NATIVE_TOKEN) return [{ to: p.escrow, value: p.units, data: p.calldata }];
  return [
    { to: p.token, data: encodeErc20Approve(p.escrow, p.units) },
    { to: p.escrow, data: p.calldata },
  ];
}

/**
 * The smart-account batch that funds a multi-asset escrow call on Base mainnet. Native ETH also gets
 * the same gas pre-flight as an ETH send so the account keeps headroom when it pays its own gas (or
 * is topped up first).
 */
async function escrowAssetCalls(p: {
  userId: string;
  escrow: Address;
  token: Address;
  totalUnits: bigint;
  calldata: Hex;
}): Promise<{ calls: Array<{ to: Address; data?: Hex; value?: bigint }>; gasRoute?: "PAYMASTER_TOKEN_DEDUCT" | "USER_NATIVE_ETH" }> {
  if (p.token.toLowerCase() !== NATIVE_TOKEN) {
    return { calls: escrowCallBatch({ escrow: p.escrow, token: p.token, units: p.totalUnits, calldata: p.calldata }) };
  }
  const { smartAccountAddress } = await getOrCreateCdpSmartAccount(p.userId);
  const { computeLiveGasPreflight } = await import("./gas-preflight");
  const calls = escrowCallBatch({ escrow: p.escrow, token: p.token, units: p.totalUnits, calldata: p.calldata });
  const preflight = await computeLiveGasPreflight({
    actionType: "send",
    spentTokenSymbol: "ETH",
    amount: formatEther(p.totalUnits),
    walletAddress: smartAccountAddress,
  });
  if (preflight.route === "INSUFFICIENT_GAS") {
    throw new Error(preflight.message ?? "Not enough ETH on Base for network gas.");
  }
  if (
    preflight.route === "PAYMASTER_TOKEN_DEDUCT" &&
    preflight.gasFeeTokenUnits &&
    BigInt(preflight.gasFeeTokenUnits) > 0n
  ) {
    // A sponsored gas deduction without a treasury would silently skip the reimbursement, so
    // it fails closed instead - the batch is never built or sent.
    if (!preflight.treasuryAddress) {
      throw new EnvironmentConfigError("mainnet", "Mainnet fees are not configured (TREASURY_ADDRESS)");
    }
    // The pre-flight picks the reimbursement token: native ETH goes as a value transfer, USDC as an
    // ERC-20 transfer, both inside the same atomic batch.
    if (preflight.gasFeeTokenSymbol === "ETH") {
      calls.push({ to: preflight.treasuryAddress, value: BigInt(preflight.gasFeeTokenUnits) });
    } else {
      const feeToken = preflight.gasFeeTokenSymbol === "USDC" ? usdcAddressForMode("mainnet") : NATIVE_TOKEN;
      calls.push({ to: feeToken as Address, data: encodeErc20Transfer(preflight.treasuryAddress, BigInt(preflight.gasFeeTokenUnits)) });
    }
  }
  return { calls, gasRoute: preflight.route };
}

/** Pay a recipient who is already on Fazer via 1-tx gasless relay. Returns Circle's transaction ID (testnet) or the on-chain hash (mainnet). */
export async function payThroughEscrow(p: {
  walletId: string;
  to: Address;
  totalUnits: bigint;
  feeUnits: bigint;
  idempotencyKeys: { approve: string; transfer: string };
  networkMode?: NetworkMode;
  /** Asset to pay with (zero address = native ETH); defaults to the mode's USDC. */
  tokenAddress?: Address;
}): Promise<string> {
  const mode = parseNetworkMode(p.networkMode);
  const usdc = usdcAddressForMode(mode);
  const token = (p.tokenAddress ?? usdc) as Address;
  const escrow = getEscrowEnvironmentConfig(mode).address as Address;
  if (mode === "mainnet") {
    const userId = await userIdForCdpWalletId(p.walletId);
    // Direct deliveries of a token the escrow's owner allowlist does not cover can never use the
    // contract's pay function - it reverts TokenNotAllowed. Per the locked routing policy they
    // move as plain transfers instead (recipient amount plus treasury fee in one atomic batch),
    // bypassing the escrow contract entirely. An unreadable allowlist also takes this path: a
    // plain transfer always settles correctly, so it is the fail-safe direction.
    const nonNative = token.toLowerCase() !== NATIVE_TOKEN;
    const allowlisted =
      token.toLowerCase() === usdc.toLowerCase()
        ? true
        : await escrowTokenAllowed(escrow, token).catch(() => false);
    if (!allowlisted) {
      const calls: Array<{ to: Address; data?: Hex; value?: bigint }> = [];
      const recipientUnits = p.totalUnits - p.feeUnits;
      let treasury: Address | null = null;
      if (p.feeUnits > 0n) {
        treasury = mainnetTreasuryAddress();
        if (!treasury) {
          throw new EnvironmentConfigError("mainnet", "Mainnet fees are not configured (TREASURY_ADDRESS)");
        }
      }
      if (nonNative) {
        calls.push({ to: token, data: encodeErc20Transfer(p.to, recipientUnits) });
        if (treasury) calls.push({ to: token, data: encodeErc20Transfer(treasury, p.feeUnits) });
      } else {
        calls.push({ to: p.to, value: recipientUnits });
        if (treasury) calls.push({ to: treasury, value: p.feeUnits });
      }
      const { txHash } = await sendCdpSponsoredCalls({
        userId,
        calls,
        ...(nonNative && p.feeUnits > 0n ? { reimbursementUnits: p.feeUnits } : {}),
      });
      return txHash;
    }
    const { calls, gasRoute } = await escrowAssetCalls({
      userId,
      escrow,
      token,
      totalUnits: p.totalUnits,
      calldata: encodeFunctionData({ abi: escrowAbi, functionName: "pay", args: [token, p.to, p.totalUnits, p.feeUnits] }),
    });
    const { txHash } = await sendCdpSponsoredCalls({
      userId,
      calls,
      ...(gasRoute ? { gasRoute } : {}),
      ...(p.feeUnits > 0n ? { reimbursementUnits: p.feeUnits } : {}),
    });
    return txHash;
  }
  const { assertEscrowIntentBinding, computeEscrowPayIntentNonce } = await import("./usdc-auth");
  // Fail closed unless the escrow is the intent-binding deployment; a bare-salt signature is never written.
  await assertEscrowIntentBinding({
    escrow,
    kind: "pay",
    homeChainId: chainForMode(mode).id,
    homeChainLabel: chainForMode(mode).name,
    client: publicClientForViemChain(chainForMode(mode), undefined, mode) as never,
    networkMode: mode,
  });
  const auth = await signArcEscrowAuthorization({
    userWalletId: p.walletId,
    escrow,
    totalUnits: p.totalUnits,
    transferIdempotencyKey: p.idempotencyKeys.transfer,
    networkMode: mode,
    bindNonce: (from, salt) =>
      computeEscrowPayIntentNonce({
        escrow,
        chainId: BigInt(chainForMode(mode).id),
        from,
        token: usdc,
        to: p.to,
        total: p.totalUnits,
        fee: p.feeUnits,
        salt,
      }),
  });
  const res = await circleClient(mode).createContractExecutionTransaction({
    walletId: relayerWalletIdForMode(mode),
    contractAddress: escrow,
    abiFunctionSignature:
      "payWithAuthorization(address,address,address,uint256,uint256,uint256,uint256,bytes32,bytes)",
    abiParameters: [
      auth.from,
      usdc,
      p.to,
      p.totalUnits.toString(),
      p.feeUnits.toString(),
      "0",
      auth.validBefore.toString(),
      auth.salt,
      auth.signature,
    ],
    fee: FEE,
    idempotencyKey: p.idempotencyKeys.transfer,
  });
  if (!res.data?.id) throw new Error("Circle returned no payWithAuthorization transaction");
  return res.data.id;
}

/** Hold a payment in escrow via 1-tx gasless relay. Returns Circle's transaction ID (testnet) or the on-chain hash (mainnet). */
export async function depositToEscrow(p: {
  walletId: string;
  escrow: Address;
  totalUnits: bigint;
  feeUnits: bigint;
  recipient: Hex;
  refundDelay: bigint;
  idempotencyKeys: { approve: string; transfer: string };
  networkMode?: NetworkMode;
  /** Asset to escrow (zero address = native ETH); defaults to the mode's USDC. */
  tokenAddress?: Address;
}): Promise<string> {
  const mode = parseNetworkMode(p.networkMode);
  const usdc = usdcAddressForMode(mode);
  const token = (p.tokenAddress ?? usdc) as Address;
  if (mode === "mainnet") {
    const userId = await userIdForCdpWalletId(p.walletId);
    const { calls, gasRoute } = await escrowAssetCalls({
      userId,
      escrow: p.escrow,
      token,
      totalUnits: p.totalUnits,
      calldata: encodeFunctionData({
        abi: escrowAbi,
        functionName: "deposit",
        args: [token, p.totalUnits, p.feeUnits, p.recipient, p.refundDelay],
      }),
    });
    const { txHash } = await sendCdpSponsoredCalls({
      userId,
      calls,
      ...(gasRoute ? { gasRoute } : {}),
      ...(p.feeUnits > 0n ? { reimbursementUnits: p.feeUnits } : {}),
    });
    return txHash;
  }
  const { assertEscrowIntentBinding, computeEscrowDepositIntentNonce } = await import("./usdc-auth");
  await assertEscrowIntentBinding({
    escrow: p.escrow,
    kind: "deposit",
    homeChainId: chainForMode(mode).id,
    homeChainLabel: chainForMode(mode).name,
    client: publicClientForViemChain(chainForMode(mode), undefined, mode) as never,
    networkMode: mode,
  });
  const auth = await signArcEscrowAuthorization({
    userWalletId: p.walletId,
    escrow: p.escrow,
    totalUnits: p.totalUnits,
    transferIdempotencyKey: p.idempotencyKeys.transfer,
    networkMode: mode,
    bindNonce: (from, salt) =>
      computeEscrowDepositIntentNonce({
        escrow: p.escrow,
        chainId: BigInt(chainForMode(mode).id),
        from,
        token: usdc,
        total: p.totalUnits,
        fee: p.feeUnits,
        recipient: p.recipient,
        refundDelay: p.refundDelay,
        salt,
      }),
  });
  const res = await circleClient(mode).createContractExecutionTransaction({
    walletId: relayerWalletIdForMode(mode),
    contractAddress: p.escrow,
    abiFunctionSignature:
      "depositWithAuthorization(address,address,uint256,uint256,bytes32,uint256,uint256,uint256,bytes32,bytes)",
    abiParameters: [
      auth.from,
      usdc,
      p.totalUnits.toString(),
      p.feeUnits.toString(),
      p.recipient,
      p.refundDelay.toString(),
      "0",
      auth.validBefore.toString(),
      auth.salt,
      auth.signature,
    ],
    fee: FEE,
    idempotencyKey: p.idempotencyKeys.transfer,
  });
  if (!res.data?.id) throw new Error("Circle returned no depositWithAuthorization transaction");
  return res.data.id;
}

/** The real payment rail for processPayment. */
export const circlePaymentRail: PaymentRail = { pay: payThroughEscrow, deposit: depositToEscrow };

function isTxHash(id: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(id);
}

/** A transaction's state and on-chain hash, for payment tracking. Mainnet tx ids are Base hashes. */
export async function circleTransaction(id: string, inputMode: unknown = "mainnet"): Promise<{ state: string; txHash?: string; errorReason?: string }> {
  if (parseNetworkMode(inputMode) === "mainnet") {
    if (!isTxHash(id)) return { state: "PENDING" };
    try {
      const receipt = await getBaseMainnetClient().getTransactionReceipt({ hash: id as Hex });
      return {
        state: receipt.status === "success" ? "CONFIRMED" : "FAILED",
        txHash: id,
        errorReason: receipt.status === "success" ? undefined : "transaction reverted on-chain",
      };
    } catch {
      return { state: "PENDING", txHash: id };
    }
  }
  const res = await circleClient(inputMode).getTransaction({ id });
  const tx = res.data?.transaction;
  if (!tx) throw new Error("Circle returned no transaction");
  return { state: tx.state, txHash: tx.txHash, errorReason: tx.errorReason };
}

/** Verified Circle transaction metadata for inbound deposit webhook notifications. */
export async function circleTransactionDetails(id: string, inputMode: unknown = "mainnet"): Promise<{
  state: string;
  transactionType: string;
  blockchain: string;
  amounts: string[];
  txHash?: string;
}> {
  if (parseNetworkMode(inputMode) === "mainnet") {
    const tx = await circleTransaction(id, inputMode);
    return {
      state: tx.state,
      transactionType: "OUTBOUND",
      blockchain: "BASE",
      amounts: [],
      txHash: tx.txHash,
    };
  }
  const res = await circleClient(inputMode).getTransaction({ id });
  const tx = res.data?.transaction;
  if (!tx) throw new Error("Circle returned no transaction");
  return {
    state: tx.state,
    transactionType: tx.transactionType,
    blockchain: tx.blockchain,
    amounts: tx.amounts ?? [],
    txHash: tx.txHash,
  };
}

/** DotsPayEscrow.claim, sent by the relayer so the recipient pays no gas. */
export function claimRelayRequest(p: {
  walletId: string;
  escrow: Address;
  depositId: bigint;
  recipient: Hex;
  to: Address;
  deadline: bigint;
  signature: Hex;
  idempotencyKey: string;
}): ContractCall {
  return {
    walletId: p.walletId,
    contractAddress: p.escrow,
    abiFunctionSignature: "claim(uint256,bytes32,address,uint256,bytes)",
    abiParameters: [p.depositId.toString(), p.recipient, p.to, p.deadline.toString(), p.signature],
    fee: FEE,
    idempotencyKey: p.idempotencyKey,
  };
}

/** DotsPayEscrow.refund for a deposit nobody claimed in time. */
export function refundRelayRequest(p: { walletId: string; escrow: Address; depositId: bigint; idempotencyKey: string }): ContractCall {
  return {
    walletId: p.walletId,
    contractAddress: p.escrow,
    abiFunctionSignature: "refund(uint256)",
    abiParameters: [p.depositId.toString()],
    fee: FEE,
    idempotencyKey: p.idempotencyKey,
  };
}

const cachedRelayerAddresses = new Map<NetworkMode, Address>();

/** The mainnet relayer EOA (RELAYER_PRIVATE_KEY); testnet keeps the Circle relayer wallet. */
function relayerAccount() {
  const key = process.env.RELAYER_PRIVATE_KEY?.trim();
  if (!key) throw new Error("RELAYER_PRIVATE_KEY is not configured");
  return privateKeyToAccount(parseHexPrivateKey(key, "RELAYER_PRIVATE_KEY"));
}

/** Returns the 0x address of Fazer's relayer for exactly one isolated environment. */
export async function getRelayerArcAddress(input: unknown = "mainnet"): Promise<Address> {
  const mode = parseNetworkMode(input);
  const cached = cachedRelayerAddresses.get(mode);
  if (cached) return cached;
  if (mode === "mainnet") {
    const addr = relayerAccount().address.toLowerCase() as Address;
    cachedRelayerAddresses.set(mode, addr);
    return addr;
  }
  if (cached) return cached;
  const res = await circleClient(mode).getWallet({ id: relayerWalletIdForMode(mode) });
  const addr = res.data?.wallet?.address;
  if (!addr || !/^0x[0-9a-fA-F]{40}$/.test(addr)) {
    throw new Error(`Circle returned no valid ${mode} relayer address`);
  }
  const lower = addr.toLowerCase() as Address;
  cachedRelayerAddresses.set(mode, lower);
  return lower;
}

/** Waits up to `timeoutMs` for the transaction to confirm; resolves quietly on timeout so callers can inspect current state. */
export async function waitForCircleTxConfirmed(id: string, timeoutMs = 90_000, inputMode: unknown = "mainnet"): Promise<void> {
  if (parseNetworkMode(inputMode) === "mainnet") {
    if (!isTxHash(id)) return;
    try {
      await getBaseMainnetClient().waitForTransactionReceipt({ hash: id as Hex, timeout: timeoutMs });
    } catch {
      // Caller re-reads chain state via syncPayment / syncRelays.
    }
    return;
  }
  try {
    await circleClient(inputMode).getTransaction({
      id,
      waitForState: "CONFIRMED",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // Caller re-reads Circle + chain state via syncPayment / syncRelays.
  }
}

/** The real relayer for one isolated mode: a Base relayer EOA on mainnet, a Circle wallet on testnet. */
export function circleRelayRailForMode(input: unknown = "mainnet"): RelayRail {
  const mode = parseNetworkMode(input);
  if (mode === "mainnet") {
    return {
      async claim(p) {
        return sendSerializedBaseRelayerTx(({ account, walletClient, nonce }) =>
          walletClient.writeContract({
            account,
            chain: walletClient.chain,
            address: p.escrow,
            abi: escrowAbi,
            functionName: "claim",
            args: [p.depositId, p.recipient, p.to, p.deadline, p.signature],
            nonce,
          }),
        );
      },
      async refund(p) {
        return sendSerializedBaseRelayerTx(({ account, walletClient, nonce }) =>
          walletClient.writeContract({
            account,
            chain: walletClient.chain,
            address: p.escrow,
            abi: escrowAbi,
            functionName: "refund",
            args: [p.depositId],
            nonce,
          }),
        );
      },
    };
  }
  return {
    async claim(p) {
      const res = await circleClient(mode).createContractExecutionTransaction(
        claimRelayRequest({ ...p, walletId: relayerWalletIdForMode(mode) }),
      );
      if (!res.data?.id) throw new Error("Circle returned no claim transaction");
      return res.data.id;
    },
    async refund(p) {
      const res = await circleClient(mode).createContractExecutionTransaction(
        refundRelayRequest({ ...p, walletId: relayerWalletIdForMode(mode) }),
      );
      if (!res.data?.id) throw new Error("Circle returned no refund transaction");
      return res.data.id;
    },
  };
}

/** Mainnet-safe default; workers that process both modes must use circleRelayRailForMode explicitly. */
export const circleRelayRail: RelayRail = circleRelayRailForMode("mainnet");

const inFlightChainWallets = new Map<string, Promise<{ id: string; address: Address }>>();

function deterministicChainWalletKey(
  walletSetId: string,
  userId: string,
  blockchain: string,
): string {
  const hex = createHash("sha256")
    .update(`fazer-chain-wallet:${walletSetId}:${userId}:${blockchain}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Ensures the user has a single deterministic Circle wallet on the given Circle blockchain
 * (e.g. ARC-TESTNET, BASE-SEPOLIA, SOL-DEVNET). Uses both an in-process mutex and:
 * - For `SOL-DEVNET`: deterministic `idempotencyKey` so every user gets strictly 1 Solana wallet.
 * - For EVM chains: derives from the user's primary EVM wallet via `deriveWallet` (never `createWallets`)
 *   so every EVM chain strictly shares the exact same `0x...` address (`expectedAddress`).
 */
export async function ensureCircleChainWallet(
  userId: string,
  expectedAddress: Address,
  blockchain: CreateWalletsInput["blockchains"][number],
  inputMode: unknown = "mainnet",
): Promise<{ id: string; address: Address } | null> {
  const mode = parseNetworkMode(inputMode);
  // The CDP smart account covers Base; no other chain exists on the mainnet rail.
  if (mode === "mainnet") {
    if (blockchain !== "BASE") return null;
    const addr = expectedAddress ?? (await getOrCreateCdpSmartAccount(userId)).smartAccountAddress;
    return { id: `cdp:${addr}`, address: addr };
  }
  assertCircleBlockchainAllowed(mode, blockchain);
  const lockKey = `${mode}:${userId}:${blockchain}`;
  const pending = inFlightChainWallets.get(lockKey);
  if (pending) return pending;

  const task = (async (): Promise<{ id: string; address: Address }> => {
    const walletSetId = getCircleEnvironmentConfig(mode).walletSetId;
    const solanaBlockchain = mode === "testnet" ? "SOL-DEVNET" : "SOL";
    const isSolana = blockchain === solanaBlockchain;
    const expectedLower = expectedAddress.toLowerCase();

    const listed = await withUpstreamRetry("the wallet service", () =>
      circleClient(mode).listWallets({
        refId: userId,
        walletSetId,
        blockchain,
      }),
    );
    const sorted = [...(listed.data?.wallets ?? [])].sort((a, b) =>
      (a.createDate ?? "").localeCompare(b.createDate ?? ""),
    );

    if (isSolana) {
      const existing = sorted.find((w) => w.id && w.address);
      if (existing?.id && existing.address) {
        return { id: existing.id, address: existing.address as Address };
      }
      const created = await withUpstreamRetry("the wallet service", () =>
        circleClient(mode).createWallets({
          walletSetId,
          blockchains: [solanaBlockchain],
          count: 1,
          accountType: "EOA",
          metadata: [{ name: "dots-user", refId: userId }],
          idempotencyKey: deterministicChainWalletKey(walletSetId, userId, solanaBlockchain),
        }),
      );
      const wallet = created.data?.wallets?.[0];
      if (!wallet?.id || !wallet.address) {
        throw new Error(`Circle failed to provision wallet on ${solanaBlockchain}`);
      }
      return { id: wallet.id, address: wallet.address as Address };
    }

    // EVM chain: must strictly match the user's unified EVM address.
    const matchingExisting = sorted.find(
      (w) => w.id && w.address && w.address.toLowerCase() === expectedLower,
    );
    if (matchingExisting) assertEoaAccountType(matchingExisting.accountType);
    if (matchingExisting?.id && matchingExisting.address) {
      return { id: matchingExisting.id, address: matchingExisting.address as Address };
    }

    // Missing on this specific EVM chain (e.g. legacy user before chain was added):
    // derive from the user's existing primary EVM wallet so the 0x... address stays identical.
    const allUserWallets = await withUpstreamRetry("the wallet service", () =>
      circleClient(mode).listWallets({ refId: userId, walletSetId }),
    );
    const sourceEvmWallet = [...(allUserWallets.data?.wallets ?? [])]
      .sort((a, b) => (a.createDate ?? "").localeCompare(b.createDate ?? ""))
      .find(
        (w) =>
          w.id &&
          w.address &&
          w.blockchain !== solanaBlockchain &&
          w.address.toLowerCase() === expectedLower,
      );
    if (sourceEvmWallet) assertEoaAccountType(sourceEvmWallet.accountType);

    if (!sourceEvmWallet?.id) {
      throw new Error(`No primary EVM wallet matching ${expectedAddress} found to derive ${blockchain}`);
    }

    const derived = await withUpstreamRetry("the wallet service", () =>
      circleClient(mode).deriveWallet({
        id: sourceEvmWallet.id,
        blockchain: blockchain as EvmBlockchain,
        metadata: { name: "dots-user", refId: userId },
      }),
    );
    const derivedWallet = derived.data?.wallet;
    if (!derivedWallet?.id || !derivedWallet.address) {
      throw new Error(`Circle failed to derive EVM wallet on ${blockchain}`);
    }
    assertEoaAccountType(derivedWallet.accountType);
    if (derivedWallet.address.toLowerCase() !== expectedLower) {
      throw new Error(
        `Derived ${blockchain} wallet address ${derivedWallet.address} does not match primary EVM address ${expectedAddress}`,
      );
    }
    return { id: derivedWallet.id, address: derivedWallet.address as Address };
  })();

  inFlightChainWallets.set(lockKey, task);
  try {
    return await task;
  } finally {
    inFlightChainWallets.delete(lockKey);
  }
}

/**
 * Approves USDC for TokenMessengerV2 and executes CCTP V2 `depositForBurn` from a
 * multi-chain Circle Developer-Controlled wallet.
 */
const HIGH_FEE = { type: "level" as const, config: { feeLevel: "HIGH" as const } };

export async function burnCctpFromCircleWallet(p: {
  walletId: string;
  walletAddress?: Address;
  chain?: Chain;
  networkMode?: NetworkMode;
  usdcAddress: Address;
  tokenMessenger: Address;
  amountUnits: bigint;
  destinationDomain: number;
  mintRecipientBytes32: Hex;
  destinationCallerBytes32: Hex;
  maxFeeUnits: bigint;
  minFinalityThreshold: number;
  /** When set, burns via `depositForBurnWithHook` (Circle Forwarding Service) instead of `depositForBurn`. */
  hookData?: Hex;
  approveIdempotencyKey: string;
  burnIdempotencyKey: string;
  onApprovalConfirmed?: (approvalTxHash?: Hex) => void;
  onBurnHash?: (burnTxHash: Hex) => Promise<void> | void;
}): Promise<{ approvalTxHash?: Hex; circleTxId: string; txHash: Hex }> {
  const mode = parseNetworkMode(p.networkMode);
  let hasSufficientAllowance = false;
  if (p.chain && p.walletAddress) {
    try {
      const client = publicClientForViemChain(p.chain, undefined, mode);
      const currentAllowance = await client.readContract({
        address: p.usdcAddress,
        abi: erc20Abi,
        functionName: "allowance",
        args: [p.walletAddress, p.tokenMessenger],
      });
      hasSufficientAllowance = currentAllowance >= p.amountUnits;
    } catch {
      hasSufficientAllowance = false;
    }
  }

  let approvalTxHash: Hex | undefined;
  if (hasSufficientAllowance) {
    p.onApprovalConfirmed?.();
  } else {
    // Approve a $1M cap (or exact amount if larger) to TokenMessengerV2 once so future bridges skip approval
    const approveAmount =
      p.amountUnits > 1_000_000_000_000n ? p.amountUnits : 1_000_000_000_000n;
    const approval = await circleClient(mode).createContractExecutionTransaction({
      walletId: p.walletId,
      contractAddress: p.usdcAddress,
      abiFunctionSignature: "approve(address,uint256)",
      abiParameters: [p.tokenMessenger, approveAmount.toString()],
      fee: HIGH_FEE,
      idempotencyKey: p.approveIdempotencyKey,
    });
    const approvalId = approval.data?.id;
    if (!approvalId) throw new Error("Circle returned no CCTP approval transaction");
    const approvalConfirmed = await circleClient(mode).getTransaction({
      id: approvalId,
      waitForState: "CONFIRMED",
      signal: AbortSignal.timeout(APPROVAL_TIMEOUT_MS),
    });
    const approvalTx = approvalConfirmed.data?.transaction;
    if (
      approvalTx?.state === "FAILED" ||
      approvalTx?.state === "CANCELLED" ||
      approvalTx?.state === "DENIED"
    ) {
      throw new Error(approvalTx.errorReason || "Circle CCTP approval transaction failed");
    }
    const rawApprovalTxHash = approvalTx?.txHash;
    approvalTxHash =
      rawApprovalTxHash && /^0x[0-9a-fA-F]{64}$/.test(rawApprovalTxHash)
        ? (rawApprovalTxHash as Hex)
        : undefined;
    if (approvalTxHash) {
      await assertTxSucceededOnChain(p.chain, approvalTxHash, { networkMode: mode });
    }
    p.onApprovalConfirmed?.(approvalTxHash);
  }

  const res = await circleClient(mode).createContractExecutionTransaction({
    walletId: p.walletId,
    contractAddress: p.tokenMessenger,
    abiFunctionSignature: p.hookData
      ? "depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)"
      : "depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)",
    abiParameters: p.hookData
      ? [
          p.amountUnits.toString(),
          p.destinationDomain.toString(),
          p.mintRecipientBytes32,
          p.usdcAddress,
          p.destinationCallerBytes32,
          p.maxFeeUnits.toString(),
          p.minFinalityThreshold.toString(),
          p.hookData,
        ]
      : [
          p.amountUnits.toString(),
          p.destinationDomain.toString(),
          p.mintRecipientBytes32,
          p.usdcAddress,
          p.destinationCallerBytes32,
          p.maxFeeUnits.toString(),
          p.minFinalityThreshold.toString(),
        ],
    fee: HIGH_FEE,
    idempotencyKey: p.burnIdempotencyKey,
  });

  const circleTxId = res.data?.id;
  if (!circleTxId) throw new Error("Circle returned no CCTP burn transaction");

  let confirmed;
  try {
    confirmed = await circleClient(mode).getTransaction({
      id: circleTxId,
      waitForState: "CONFIRMED",
      signal: AbortSignal.timeout(APPROVAL_TIMEOUT_MS),
    });
  } catch (waitErr) {
    // If waitForState timed out, check once whether Circle already broadcast a txHash on-chain
    const fallback = await circleClient(mode).getTransaction({ id: circleTxId }).catch(() => null);
    const maybeHash = fallback?.data?.transaction?.txHash;
    if (maybeHash && /^0x[0-9a-fA-F]{64}$/.test(maybeHash)) {
      await p.onBurnHash?.(maybeHash as Hex);
    }
    throw waitErr;
  }

  const burnTx = confirmed.data?.transaction;
  if (burnTx?.state === "FAILED" || burnTx?.state === "CANCELLED" || burnTx?.state === "DENIED") {
    throw new Error(burnTx.errorReason || "Circle CCTP burn transaction failed");
  }

  const txHash = burnTx?.txHash;
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new Error("Circle CCTP burn confirmed without a transaction hash");
  }
  await p.onBurnHash?.(txHash as Hex);

  await assertTxSucceededOnChain(p.chain, txHash as Hex, { requireMessageSent: true, networkMode: mode });

  return { approvalTxHash, circleTxId, txHash: txHash as Hex };
}

/**
 * Bridges through FazerBridgeRouter: one approve for `amount + fee` to the router, then a single
 * `bridge` call that pulls the funds, sends `fee` to the treasury and burns `amount` via CCTP V2.
 * The router call's tx hash doubles as burn tx hash and fee tx hash (the fee is inside it).
 */
export async function bridgeViaRouterFromCircleWallet(p: {
  walletId: string;
  walletAddress?: Address;
  chain?: Chain;
  networkMode?: NetworkMode;
  usdcAddress: Address;
  router: Address;
  amountUnits: bigint;
  feeUnits: bigint;
  destinationDomain: number;
  mintRecipientBytes32: Hex;
  maxFeeUnits: bigint;
  minFinalityThreshold: number;
  /** Forwarding Service hook; omitted/undefined means "0x" (plain burn inside the router call). */
  hookData?: Hex;
  approveIdempotencyKey: string;
  burnIdempotencyKey: string;
  onApprovalConfirmed?: (approvalTxHash?: Hex) => void;
  onBurnHash?: (burnTxHash: Hex) => Promise<void> | void;
}): Promise<{ approvalTxHash?: Hex; circleTxId: string; txHash: Hex }> {
  const mode = parseNetworkMode(p.networkMode);
  const totalUnits = p.amountUnits + p.feeUnits;
  let hasSufficientAllowance = false;
  if (p.chain && p.walletAddress) {
    try {
      const client = publicClientForViemChain(p.chain, undefined, mode);
      const currentAllowance = await client.readContract({
        address: p.usdcAddress,
        abi: erc20Abi,
        functionName: "allowance",
        args: [p.walletAddress, p.router],
      });
      hasSufficientAllowance = currentAllowance >= totalUnits;
    } catch {
      hasSufficientAllowance = false;
    }
  }

  let approvalTxHash: Hex | undefined;
  if (hasSufficientAllowance) {
    p.onApprovalConfirmed?.();
  } else {
    const approveAmount = totalUnits > 1_000_000_000_000n ? totalUnits : 1_000_000_000_000n;
    const approval = await circleClient(mode).createContractExecutionTransaction({
      walletId: p.walletId,
      contractAddress: p.usdcAddress,
      abiFunctionSignature: "approve(address,uint256)",
      abiParameters: [p.router, approveAmount.toString()],
      fee: HIGH_FEE,
      idempotencyKey: p.approveIdempotencyKey,
    });
    const approvalId = approval.data?.id;
    if (!approvalId) throw new Error("Circle returned no router approval transaction");
    const approvalConfirmed = await circleClient(mode).getTransaction({
      id: approvalId,
      waitForState: "CONFIRMED",
      signal: AbortSignal.timeout(APPROVAL_TIMEOUT_MS),
    });
    const approvalTx = approvalConfirmed.data?.transaction;
    if (
      approvalTx?.state === "FAILED" ||
      approvalTx?.state === "CANCELLED" ||
      approvalTx?.state === "DENIED"
    ) {
      throw new Error(approvalTx.errorReason || "Circle router approval transaction failed");
    }
    const rawApprovalTxHash = approvalTx?.txHash;
    approvalTxHash =
      rawApprovalTxHash && /^0x[0-9a-fA-F]{64}$/.test(rawApprovalTxHash)
        ? (rawApprovalTxHash as Hex)
        : undefined;
    if (approvalTxHash) {
      await assertTxSucceededOnChain(p.chain, approvalTxHash, { networkMode: mode });
    }
    p.onApprovalConfirmed?.(approvalTxHash);
  }

  const res = await circleClient(mode).createContractExecutionTransaction({
    walletId: p.walletId,
    contractAddress: p.router,
    abiFunctionSignature: "bridge(uint256,uint256,uint32,bytes32,uint256,uint32,bytes)",
    abiParameters: [
      p.amountUnits.toString(),
      p.feeUnits.toString(),
      p.destinationDomain.toString(),
      p.mintRecipientBytes32,
      p.maxFeeUnits.toString(),
      p.minFinalityThreshold.toString(),
      p.hookData ?? "0x",
    ],
    fee: HIGH_FEE,
    idempotencyKey: p.burnIdempotencyKey,
  });

  const circleTxId = res.data?.id;
  if (!circleTxId) throw new Error("Circle returned no router bridge transaction");

  let confirmed;
  try {
    confirmed = await circleClient(mode).getTransaction({
      id: circleTxId,
      waitForState: "CONFIRMED",
      signal: AbortSignal.timeout(APPROVAL_TIMEOUT_MS),
    });
  } catch (waitErr) {
    const fallback = await circleClient(mode).getTransaction({ id: circleTxId }).catch(() => null);
    const maybeHash = fallback?.data?.transaction?.txHash;
    if (maybeHash && /^0x[0-9a-fA-F]{64}$/.test(maybeHash)) {
      await p.onBurnHash?.(maybeHash as Hex);
    }
    throw waitErr;
  }

  const burnTx = confirmed.data?.transaction;
  if (burnTx?.state === "FAILED" || burnTx?.state === "CANCELLED" || burnTx?.state === "DENIED") {
    throw new Error(burnTx.errorReason || "Circle router bridge transaction failed");
  }

  const txHash = burnTx?.txHash;
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new Error("Circle router bridge confirmed without a transaction hash");
  }
  await p.onBurnHash?.(txHash as Hex);

  await assertTxSucceededOnChain(p.chain, txHash as Hex, { requireMessageSent: true, networkMode: mode });

  return { approvalTxHash, circleTxId, txHash: txHash as Hex };
}

/**
 * Approves TokenMessengerV2 and executes CCTP V2 `depositForBurn` from the user's
 * Arc Testnet unified EOA wallet.
 */
export async function burnCctpFromArcWallet(p: {
  walletId: string;
  tokenMessenger: Address;
  amountUnits: bigint;
  destinationDomain: number;
  mintRecipientBytes32: Hex;
  destinationCallerBytes32: Hex;
  maxFeeUnits: bigint;
  minFinalityThreshold: number;
  approveIdempotencyKey: string;
  burnIdempotencyKey: string;
  networkMode?: NetworkMode;
}): Promise<{ circleTxId: string; txHash: Hex }> {
  return burnCctpFromCircleWallet({ ...p, usdcAddress: USDC_ADDRESS, networkMode: p.networkMode });
}

/**
 * Executes CCTP V2 `MessageTransmitterV2.receiveMessage(message, attestation)` from
 * the user's destination Circle Developer-Controlled EOA wallet for manual self-claims.
 */
export async function claimCctpFromCircleWallet(p: {
  walletId: string;
  messageTransmitter: Address;
  message: Hex;
  attestation: Hex;
  idempotencyKey: string;
  networkMode?: NetworkMode;
}): Promise<{ circleTxId: string; txHash: Hex }> {
  const mode = parseNetworkMode(p.networkMode);
  const res = await circleClient(mode).createContractExecutionTransaction({
    walletId: p.walletId,
    contractAddress: p.messageTransmitter,
    abiFunctionSignature: "receiveMessage(bytes,bytes)",
    abiParameters: [p.message, p.attestation],
    fee: FEE,
    idempotencyKey: p.idempotencyKey,
  });

  const circleTxId = res.data?.id;
  if (!circleTxId) throw new Error("Circle returned no CCTP claim transaction");

  const confirmed = await circleClient(mode).getTransaction({
    id: circleTxId,
    waitForState: "CONFIRMED",
    signal: AbortSignal.timeout(APPROVAL_TIMEOUT_MS),
  });

  const txHash = confirmed.data?.transaction?.txHash;
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new Error("Circle CCTP claim confirmed without a transaction hash");
  }

  return { circleTxId, txHash: txHash as Hex };
}

/**
 * Approves USDC (if allowance is insufficient) and deposits into Circle Gateway's
 * `GatewayWallet` contract from a Fazer Circle Developer-Controlled Wallet.
 */
export async function depositGatewayFromCircleWallet(p: {
  walletId: string;
  walletAddress?: Address;
  chain?: Chain;
  networkMode?: NetworkMode;
  usdcAddress: Address;
  gatewayWallet: Address;
  amountUnits: bigint;
  approveIdempotencyKey: string;
  depositIdempotencyKey: string;
  onStep?: (step: number, data?: { approvalTxHash?: Hex; txHash?: Hex }) => void;
}): Promise<{ approvalTxHash?: Hex; circleApproveTxId?: string; circleTxId: string; txHash: Hex }> {
  const mode = parseNetworkMode(p.networkMode);
  p.onStep?.(2);
  let hasSufficientAllowance = false;
  if (p.chain && p.walletAddress) {
    try {
      const client = publicClientForViemChain(p.chain, undefined, mode);
      const currentAllowance = await client.readContract({
        address: p.usdcAddress,
        abi: erc20Abi,
        functionName: "allowance",
        args: [p.walletAddress, p.gatewayWallet],
      });
      hasSufficientAllowance = currentAllowance >= p.amountUnits;
    } catch {
      hasSufficientAllowance = false;
    }
  }

  let approvalTxHash: Hex | undefined;
  let circleApproveTxId: string | undefined;
  if (!hasSufficientAllowance) {
    const approveAmount =
      p.amountUnits > 1_000_000_000_000n ? p.amountUnits : 1_000_000_000_000n;
    const approval = await circleClient(mode).createContractExecutionTransaction({
      walletId: p.walletId,
      contractAddress: p.usdcAddress,
      abiFunctionSignature: "approve(address,uint256)",
      abiParameters: [p.gatewayWallet, approveAmount.toString()],
      fee: HIGH_FEE,
      idempotencyKey: p.approveIdempotencyKey,
    });
    circleApproveTxId = approval.data?.id;
    if (!circleApproveTxId) throw new Error("Circle returned no Gateway approval transaction");
    const approvalConfirmed = await circleClient(mode).getTransaction({
      id: circleApproveTxId,
      waitForState: "CONFIRMED",
      signal: AbortSignal.timeout(APPROVAL_TIMEOUT_MS),
    });
    const approvalTx = approvalConfirmed.data?.transaction;
    if (
      approvalTx?.state === "FAILED" ||
      approvalTx?.state === "CANCELLED" ||
      approvalTx?.state === "DENIED"
    ) {
      throw new Error(approvalTx.errorReason || "Circle Gateway approval transaction failed");
    }
    const rawApprovalTxHash = approvalTx?.txHash;
    if (rawApprovalTxHash && /^0x[0-9a-fA-F]{64}$/.test(rawApprovalTxHash)) {
      approvalTxHash = rawApprovalTxHash as Hex;
      await assertTxSucceededOnChain(p.chain, approvalTxHash, { networkMode: mode });
    }
  }

  p.onStep?.(3, approvalTxHash ? { approvalTxHash } : undefined);
  const res = await circleClient(mode).createContractExecutionTransaction({
    walletId: p.walletId,
    contractAddress: p.gatewayWallet,
    abiFunctionSignature: "deposit(address,uint256)",
    abiParameters: [p.usdcAddress, p.amountUnits.toString()],
    fee: HIGH_FEE,
    idempotencyKey: p.depositIdempotencyKey,
  });

  const circleTxId = res.data?.id;
  if (!circleTxId) throw new Error("Circle returned no Gateway deposit transaction");

  const confirmed = await circleClient(mode).getTransaction({
    id: circleTxId,
    waitForState: "CONFIRMED",
    signal: AbortSignal.timeout(APPROVAL_TIMEOUT_MS),
  });

  const tx = confirmed.data?.transaction;
  if (tx?.state === "FAILED" || tx?.state === "CANCELLED" || tx?.state === "DENIED") {
    throw new Error(tx.errorReason || "Circle Gateway deposit transaction failed");
  }

  const txHash = tx?.txHash;
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new Error("Circle Gateway deposit confirmed without a transaction hash");
  }

  // Verify on-chain receipt status === "success" before marking Step 3 done or showing Deposit Tx
  await assertTxSucceededOnChain(p.chain, txHash as Hex, { networkMode: mode });
  p.onStep?.(4, { txHash: txHash as Hex });

  return { approvalTxHash, circleApproveTxId, circleTxId, txHash: txHash as Hex };
}

/**
 * Signs an EIP-712 `BurnIntent` typed data payload using a Fazer Circle Developer-Controlled Wallet.
 */
export async function signGatewayBurnIntentWithCircleWallet(p: {
  walletId: string;
  typedData: Record<string, unknown>;
  memo?: string;
  networkMode?: NetworkMode;
}): Promise<Hex> {
  const mode = parseNetworkMode(p.networkMode);
  await assertCircleWalletIsEoa(p.walletId, mode);
  const res = await circleClient(mode).signTypedData({
    walletId: p.walletId,
    data: JSON.stringify(p.typedData, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
    memo: p.memo ?? "Fazer Circle Gateway Transfer",
  });
  const sig = res.data?.signature;
  if (!sig || !sig.startsWith("0x")) {
    throw new Error("Circle signTypedData returned no signature");
  }
  return sig as Hex;
}
