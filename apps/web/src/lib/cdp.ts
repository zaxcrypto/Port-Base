import type { CdpClient } from "@coinbase/cdp-sdk";
import { createHash } from "node:crypto";
import { createWalletClient, encodeFunctionData, erc20Abi, http, keccak256, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { baseBuilderCodeSuffix } from "./builder-code";
import { confirmBaseOperation } from "./base-confirmation";
import { publicClientForMode } from "./chain";
import { parseHexPrivateKey } from "./hot-keys";
import { log } from "./log";

function envValue(key: string): string | undefined {
  const value = process.env[key];
  return value && value.length > 0 ? value : undefined;
}

export function isCdpConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(
    env.CDP_API_KEY_ID?.trim() &&
      env.CDP_API_KEY_SECRET?.trim() &&
      env.CDP_WALLET_SECRET?.trim(),
  );
}

let cdpClient: CdpClient | null = null;

async function getCdpClient(): Promise<CdpClient> {
  if (cdpClient) return cdpClient;
  const apiKeyId = envValue("CDP_API_KEY_ID");
  const apiKeySecret = envValue("CDP_API_KEY_SECRET");
  const walletSecret = envValue("CDP_WALLET_SECRET");
  if (!apiKeyId || !apiKeySecret || !walletSecret) {
    throw new Error("CDP is not configured: set CDP_API_KEY_ID, CDP_API_KEY_SECRET and CDP_WALLET_SECRET");
  }
  // Balance-only RPC reads do not need the provider SDK.
  const { CdpClient } = await import("@coinbase/cdp-sdk");
  cdpClient ??= new CdpClient({ apiKeyId, apiKeySecret, walletSecret });
  return cdpClient;
}

function shortHash(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 16);
}

export async function lookupBaseOperation(userId: string, userOpHash: Hex) {
  const cdp = await getCdpClient();
  const suffix = shortHash(userId);
  const owner = await cdp.evm.getOrCreateAccount({ name: `fazer-owner-${suffix}` });
  const smartAccount = await cdp.evm.getOrCreateSmartAccount({ name: `fazer-sa-${suffix}`, owner });
  return cdp.evm.getUserOperation({ smartAccount, userOpHash });
}

export async function getOrCreateCdpSmartAccount(
  userId: string,
): Promise<{ ownerAddress: Address; smartAccountAddress: Address }> {
  const cdp = await getCdpClient();
  const suffix = shortHash(userId);
  const owner = await cdp.evm.getOrCreateAccount({ name: `fazer-owner-${suffix}` });
  const smartAccount = await cdp.evm.getOrCreateSmartAccount({
    name: `fazer-sa-${suffix}`,
    owner,
  });
  return { ownerAddress: owner.address, smartAccountAddress: smartAccount.address };
}

const RELAYER_GAS_TOP_UP_WEI = 60_000_000_000_000n; // 0.00006 ETH, enough for a batch user op

/**
 * Backend gas sponsorship: when the managed CDP paymaster is org-disabled, the relayer EOA
 * (RELAYER_PRIVATE_KEY) tops up the user's smart account with just enough ETH for the user op's
 * gas. Returns false when no relayer is configured or the top-up cannot land - never throws,
 * since the caller still has the plain ETH fallback.
 */
/**
 * Relayer top-up accounting: the sponsorship exists to bootstrap gasless execution, never to
 * fund an account. Without these caps a user can cycle sponsored actions and sweep the topped-up
 * ETH out through legitimate sends, draining the relayer a few cents at a time forever.
 */
export const RELAYER_TOP_UP_DAILY_USER_CAP = 3;
export const RELAYER_TOP_UP_LIFETIME_ACCOUNT_CAP = 10;
const RELAYER_TOP_UP_MIN_RESERVE_WEI = 5_000_000_000_000_000n; // 0.005 ETH floor reserved for refunds/claims
export const RELAYER_TOP_UP_MIN_BALANCE_ETH =
  Number(RELAYER_TOP_UP_MIN_RESERVE_WEI + RELAYER_GAS_TOP_UP_WEI) / 1e18; // 0.00506 ETH
const RELAYER_TOP_UP_INFLIGHT_LOCK_MS = 30_000;

/**
 * Checks whether a user / smart account is still under the relayer top-up caps (3/day, 10 lifetime).
 * Fails closed on DB error so preflight never promises a top-up that execution would refuse.
 */
export async function isRelayerGasTopUpEligible(params: {
  userId?: string;
  smartAccountAddress: Address;
}): Promise<boolean> {
  try {
    const { db } = await import("@/db/client");
    const { smartAccountGasTopups } = await import("@/db/schema");
    const { and, eq, gte, sql } = await import("drizzle-orm");
    const database = db();
    if (params.userId) {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [dailyRow] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(smartAccountGasTopups)
        .where(and(eq(smartAccountGasTopups.userId, params.userId), gte(smartAccountGasTopups.createdAt, since)));
      if ((dailyRow?.count ?? 0) >= RELAYER_TOP_UP_DAILY_USER_CAP) return false;
    }
    const [lifetimeRow] = await database
      .select({ count: sql<number>`count(*)::int` })
      .from(smartAccountGasTopups)
      .where(eq(smartAccountGasTopups.smartAccountAddress, params.smartAccountAddress.toLowerCase()));
    if ((lifetimeRow?.count ?? 0) >= RELAYER_TOP_UP_LIFETIME_ACCOUNT_CAP) return false;
    return true;
  } catch {
    return false;
  }
}

export type RelayerNonceErrorKind = "already_known" | "nonce_too_low" | "replacement_underpriced";

export function classifyRelayerNonceError(err: unknown): RelayerNonceErrorKind | null {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (msg.includes("already known")) return "already_known";
  if (msg.includes("nonce too low")) return "nonce_too_low";
  if (msg.includes("replacement transaction underpriced")) return "replacement_underpriced";
  return null;
}

/**
 * Pure, testable execution helper for Base relayer transactions that distinguishes the 3 nonce
 * error classes so a plain ETH value transfer can NEVER be duplicated on ambiguous RPC retries:
 * - `already_known`: the exact signed tx is already in the mempool -> return its precomputed hash,
 *   never allocate a new nonce.
 * - `replacement_underpriced`: another tx occupies `attemptedNonce` -> reconcile first; never
 *   blindly allocate `nonce + 1` for a value transfer (which would double-send ETH).
 * - `nonce_too_low`: `attemptedNonce` was already mined -> reconcile first (check if our tx or
 *   value transfer already landed); only retry with a fresh pending nonce if reconciliation proves
 *   our transfer did NOT land.
 */
export async function executeSerializedBaseRelayerOperation(p: {
  getPendingNonce: () => Promise<number>;
  submitWithNonce: (nonce: number) => Promise<{ txHash: Hex; expectedHash?: Hex }>;
  /**
   * Called on `nonce_too_low` / `replacement_underpriced` / lost-response errors BEFORE any retry.
   * Return `{ resolvedHash }` if the operation already landed or is safely in-flight; return
   * `{ canRetryWithFreshNonce: true }` ONLY when proven safe to allocate a new nonce.
   */
  reconcileAmbiguous?: (ctx: {
    attemptedNonce: number;
    expectedHash?: Hex;
    errorKind: RelayerNonceErrorKind;
  }) => Promise<{ resolvedHash: Hex } | { canRetryWithFreshNonce: boolean }>;
  /** Contract calls (idempotent claim/refund) may retry on nonce collision; value transfers must reconcile first. */
  allowBlindNonceRetry?: boolean;
}): Promise<Hex> {
  const attemptedNonce = await p.getPendingNonce();
  let expectedHash: Hex | undefined;
  try {
    const first = await p.submitWithNonce(attemptedNonce);
    expectedHash = first.expectedHash ?? first.txHash;
    return first.txHash;
  } catch (err) {
    const kind = classifyRelayerNonceError(err);
    if (!kind) throw err;

    if (kind === "already_known") {
      if (expectedHash) return expectedHash;
      if (p.reconcileAmbiguous) {
        const rec = await p.reconcileAmbiguous({ attemptedNonce, expectedHash, errorKind: kind });
        if ("resolvedHash" in rec) return rec.resolvedHash;
      }
      throw err;
    }

    if (p.reconcileAmbiguous) {
      const rec = await p.reconcileAmbiguous({ attemptedNonce, expectedHash, errorKind: kind });
      if ("resolvedHash" in rec) return rec.resolvedHash;
      if (!rec.canRetryWithFreshNonce) throw err;
    } else if (!p.allowBlindNonceRetry) {
      throw err;
    }

    const freshNonce = await p.getPendingNonce();
    const retry = await p.submitWithNonce(freshNonce);
    return retry.txHash;
  }
}

/**
 * Serializes all Base Mainnet EOA transactions signed by `RELAYER_PRIVATE_KEY` (escrow claims,
 * escrow refunds, and smart-account gas top-ups) under a Postgres transaction advisory lock with
 * an explicit `pending` nonce read. Contract calls (`claim`/`refund`) are idempotent on-chain;
 * value transfers (`sponsorSmartAccountGasFromRelayer`) pass `reconcileAmbiguous` and never blind-retry.
 */
export async function broadcastTopUpOnce(raw: Hex, send: (raw: Hex) => Promise<Hex>): Promise<Hex> {
  const expected = keccak256(raw);
  try {
    const reported = await send(raw);
    if (reported.toLowerCase() !== expected) log.warn("Unexpected relayer transaction hash");
  } catch {
    // Lost response and nonce errors are indistinguishable from an accepted transaction.
    // Only the precommitted hash can settle this reservation.
  }
  return expected;
}

export async function sendSerializedBaseRelayerTx(
  run: (ctx: {
    account: ReturnType<typeof privateKeyToAccount>;
    publicClient: PublicClient;
    tx: import("@/db/client").Database;
    walletClient: ReturnType<typeof createWalletClient>;
    nonce: number;
  }) => Promise<Hex>,
  opts?: {
    allowBlindNonceRetry?: boolean;
    reconcileAmbiguous?: (ctx: {
      account: ReturnType<typeof privateKeyToAccount>;
      publicClient: PublicClient;
      attemptedNonce: number;
      expectedHash?: Hex;
      errorKind: RelayerNonceErrorKind;
    }) => Promise<{ resolvedHash: Hex } | { canRetryWithFreshNonce: boolean }>;
  },
): Promise<Hex> {
  const raw = envValue("RELAYER_PRIVATE_KEY")?.trim();
  if (!raw) throw new Error("RELAYER_PRIVATE_KEY is not configured");
  const account = privateKeyToAccount(parseHexPrivateKey(raw, "RELAYER_PRIVATE_KEY"));
  const publicClient = getBaseMainnetClient();
  const rpcUrl = envValue("BASE_RPC_URL") ?? "https://mainnet.base.org";
  const walletClient = createWalletClient({ account, chain: base, transport: http(rpcUrl, { timeout: 10_000 }) });
  const lockKey = `fazer-relayer:base:${account.address.toLowerCase()}`;

  const { db } = await import("@/db/client");
  const { sql } = await import("drizzle-orm");
  return db().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
    return executeSerializedBaseRelayerOperation({
      getPendingNonce: () => publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }),
      submitWithNonce: async (nonce) => {
        const txHash = await run({ account, publicClient, walletClient, nonce, tx });
        return { txHash };
      },
      allowBlindNonceRetry: opts?.allowBlindNonceRetry ?? true,
      reconcileAmbiguous: opts?.reconcileAmbiguous
        ? (ctx) => opts.reconcileAmbiguous!({ ...ctx, account, publicClient })
        : undefined,
    });
  });
}

/**
 * Tops up a smart account from the relayer EOA, but only when the economics close:
 * - `reimbursementUnits` is the batch's treasury reimbursement leg in base units and must be
 *   positive - a top-up the batch does not pay back is a plain gift of ETH and never happens.
 * - At most 3 top-ups per user per rolling 24h and 10 lifetime per smart account, accounted in
 *   the smart_account_gas_topups ledger. An atomic per-user in-flight lock prevents parallel
 *   requests from racing past the caps, and both lock + ledger checks fail closed.
 */
export async function sponsorSmartAccountGasFromRelayer(params: {
  userId: string;
  smartAccountAddress: Address;
  reimbursementUnits: bigint;
  minBalanceWei?: bigint;
}): Promise<boolean> {
  const { userId, smartAccountAddress, reimbursementUnits } = params;
  const minBalanceWei = params.minBalanceWei ?? RELAYER_GAS_TOP_UP_WEI;
  if (reimbursementUnits <= 0n) {
    log.warn("cdp relayer gas sponsorship refused: batch carries no treasury reimbursement leg", { smartAccountAddress });
    return false;
  }
  const raw = envValue("RELAYER_PRIVATE_KEY")?.trim();
  if (!raw) return false;
  try {
    const { db } = await import("@/db/client");
    const { smartAccountGasTopups } = await import("@/db/schema");
    const { and, eq, gte, sql } = await import("drizzle-orm");
    const { rateLimit } = await import("./rate-limit");
    const inflight = await rateLimit(db(), `relayer-topup-inflight:${userId}`, {
      limit: 1,
      windowMs: RELAYER_TOP_UP_INFLIGHT_LOCK_MS,
    });
    if (!inflight.ok) {
      log.warn("cdp relayer gas sponsorship refused: concurrent top-up already in flight", { userId, smartAccountAddress });
      return false;
    }
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [dailyRow] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(smartAccountGasTopups)
      .where(and(eq(smartAccountGasTopups.userId, userId), gte(smartAccountGasTopups.createdAt, since)));
    if ((dailyRow?.count ?? 0) >= RELAYER_TOP_UP_DAILY_USER_CAP) {
      log.warn("cdp relayer gas sponsorship refused: daily per-user cap reached", { userId, smartAccountAddress });
      return false;
    }
    const [lifetimeRow] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(smartAccountGasTopups)
      .where(eq(smartAccountGasTopups.smartAccountAddress, smartAccountAddress.toLowerCase()));
    if ((lifetimeRow?.count ?? 0) >= RELAYER_TOP_UP_LIFETIME_ACCOUNT_CAP) {
      log.warn("cdp relayer gas sponsorship refused: lifetime per-account cap reached", { smartAccountAddress });
      return false;
    }
  } catch (error) {
    // Fail closed: an unaccountable top-up is exactly what the caps exist to prevent.
    log.warn("cdp relayer gas sponsorship refused: accounting unavailable", {
      smartAccountAddress,
      error: error instanceof Error ? error.message.slice(0, 160) : String(error),
    });
    return false;
  }
  try {
    const account = privateKeyToAccount(parseHexPrivateKey(raw, "RELAYER_PRIVATE_KEY"));
    const publicClient = getBaseMainnetClient();
    const balance = await publicClient.getBalance({ address: smartAccountAddress });
    if (balance >= minBalanceWei) return true;
    const topUpWei = RELAYER_GAS_TOP_UP_WEI;
    const relayerBalance = await publicClient.getBalance({ address: account.address });
    if (relayerBalance < RELAYER_TOP_UP_MIN_RESERVE_WEI + topUpWei) {
      log.warn("cdp relayer gas sponsorship skipped: relayer below reserve floor", { smartAccountAddress });
      return false;
    }
    const { db } = await import("@/db/client");
    const { smartAccountGasTopups: ledger } = await import("@/db/schema");
    const { and, eq, like } = await import("drizzle-orm");
    const address = smartAccountAddress.toLowerCase();
    const plan: { raw?: Hex; marker?: string; nonce?: number } = {};
    // Commit the nonce and hash before the first network write. An ambiguous operation
    // remains counted against the caps and future calls can only check that exact hash.
    const hash = await sendSerializedBaseRelayerTx(async ({ account: signer, walletClient, nonce, tx }) => {
      const [pending] = await tx.select().from(ledger)
        .where(and(eq(ledger.smartAccountAddress, address), like(ledger.txHash, "pending:%"))).limit(1);
      if (pending?.txHash) {
        plan.marker = pending.txHash;
        return pending.txHash.split(":")[2] as Hex;
      }
      if (await publicClient.getBalance({ address: smartAccountAddress }) >= minBalanceWei) throw new Error("Already funded");
      const req = await walletClient.prepareTransactionRequest({
        account: signer, chain: base, to: smartAccountAddress, value: topUpWei, nonce,
      });
      plan.raw = await signer.signTransaction(req as Parameters<typeof signer.signTransaction>[0]);
      const expected = keccak256(plan.raw);
      plan.nonce = nonce;
      plan.marker = "pending:" + nonce + ":" + expected;
      await tx.insert(ledger).values({ userId, smartAccountAddress: address, amountWei: topUpWei.toString(), txHash: plan.marker });
      return expected;
    }, { allowBlindNonceRetry: false });
    const marker = plan.marker;
    if (!marker) return false;
    const match = and(eq(ledger.smartAccountAddress, address), eq(ledger.txHash, marker));
    const rawTx = plan.raw;
    if (rawTx) {
      await sendSerializedBaseRelayerTx(async ({ walletClient, nonce, tx }) => {
        if (nonce !== plan.nonce) {
          // Another operation won the nonce between the two locks. Nothing was sent.
          await tx.delete(ledger).where(match);
          plan.marker = undefined;
          return hash;
        }
        return broadcastTopUpOnce(rawTx, serializedTransaction => walletClient.sendRawTransaction({ serializedTransaction }));
      }, { allowBlindNonceRetry: false });
    }
    if (!plan.marker) return false;
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 1, timeout: 25_000 });
    if (receipt.transactionHash.toLowerCase() !== hash) return false;
    if (receipt.status === "reverted") {
      await db().delete(ledger).where(match);
      return false;
    }
    if (receipt.status !== "success") return false;
    await db().update(ledger).set({ txHash: hash }).where(match);
    return await publicClient.getBalance({ address: smartAccountAddress }) >= minBalanceWei;
  } catch (error) {
    log.warn("cdp relayer gas sponsorship failed", {
      smartAccountAddress,
      error: error instanceof Error ? error.message.slice(0, 160) : String(error),
    });
    return false;
  }
}

export async function sendCdpSponsoredCalls(params: {
  /** Direct asset sends retain their pending row and spend reservation on uncertain confirmation. */
  trackAssetConfirmation?: boolean;
  userId: string;
  calls: Array<{ to: Address; data?: Hex; value?: bigint; overrideGasLimit?: bigint }>;
  /** Pre-flight deterministic route: USER_NATIVE_ETH skips the paymaster roundtrip entirely. */
  gasRoute?: "PAYMASTER_TOKEN_DEDUCT" | "USER_NATIVE_ETH";
  /**
   * The batch's treasury reimbursement leg in base units, when one exists. The relayer top-up
   * fallback below only ever fires against positive evidence - a batch that does not pay its
   * gas back is never topped up, it simply fails.
   */
  reimbursementUnits?: bigint;
  /**
   * Optional hook invoked immediately after `sendUserOperation` returns a `userOpHash`, BEFORE
   * waiting for on-chain confirmation. Callers use this to persist the hash to Postgres so a
   * Vercel timeout or dropped connection never loses track of a broadcasted UserOp.
   */
  onUserOpHash?: (userOpHash: Hex) => Promise<void> | void;
  /** Max seconds to wait for UserOp confirmation before timing out (defaults to 25s inside Vercel's 60s limit). */
  waitTimeoutSeconds?: number;
}): Promise<{ userOpHash: Hex; txHash: Hex; sponsored: boolean }> {
  const cdp = await getCdpClient();
  const paymasterUrl = envValue("CDP_PAYMASTER_URL");
  const suffix = shortHash(params.userId);
  const owner = await cdp.evm.getOrCreateAccount({ name: `fazer-owner-${suffix}` });
  const smartAccount = await cdp.evm.getOrCreateSmartAccount({
    name: `fazer-sa-${suffix}`,
    owner,
  });

  // The CDP bundler rejects any batch where only some calls carry an overrideGasLimit
  // ("Either all calls must have an override limit or none"), and it already simulates the
  // exact batch to size gas itself - so a mixed batch is normalized down to uniform
  // bundler-estimated gas instead of failing at submission time.
  const overrideCount = params.calls.filter((call) => call.overrideGasLimit !== undefined).length;
  const stripOverrides = overrideCount > 0 && overrideCount < params.calls.length;
  if (stripOverrides) {
    log.warn("cdp mixed per-call gas overrides normalized to bundler estimation", {
      calls: params.calls.length,
      overrides: overrideCount,
    });
  }
  const calls = params.calls.map((call) => ({
    to: call.to,
    data: call.data ?? "0x",
    value: call.value ?? 0n,
    ...(call.overrideGasLimit !== undefined && !stripOverrides ? { overrideGasLimit: call.overrideGasLimit.toString() } : {}),
  }));

  // Paymaster sponsorship is preferred but strictly optional: if the CDP project has no payment
  // method configured (or sponsorship quota is exhausted), the smart account pays its own gas in
  // ETH instead of the whole flow failing.
  async function submit(withPaymaster: boolean) {
    return cdp.evm.sendUserOperation({
      smartAccount,
      network: "base",
      ...(withPaymaster && paymasterUrl ? { paymasterUrl } : {}),
      dataSuffix: baseBuilderCodeSuffix(),
      calls,
    });
  }

  function isSponsorshipError(err: unknown): boolean {
    const text = (err instanceof Error ? err.message : String(err)).toLowerCase();
    return (
      text.includes("-32604") ||
      text.includes("payment method not found") ||
      text.includes("sponsorship") ||
      text.includes("paymaster") ||
      text.includes("quota") ||
      text.includes("allowlist") ||
      text.includes("not allowed") ||
      text.includes("policy") ||
      text.includes("rejected") ||
      text.includes("-32002") ||
      text.includes("insufficient balance to perform useroperation") ||
      text.includes("sender balance and deposit")
    );
  }

  let sent: Awaited<ReturnType<typeof submit>> | undefined;
  let sponsored = false;
  if (params.gasRoute === "USER_NATIVE_ETH") {
    // Deterministic pre-flight already decided the account pays its own gas.
    sent = await submit(false);
  } else {
    // Probe first: when the org paymaster is disabled (-32002), submit(true) fails deep inside
    // the SDK as a prefund error after a wasted roundtrip - the 60s cached probe knows better.
    const managedLive = paymasterUrl
      ? await import("./gas-preflight").then((m) => m.isPaymasterSponsorshipLive()).catch(() => false)
      : false;
    if (managedLive) {
      try {
        sent = await submit(true);
        sponsored = true;
      } catch (err) {
        if (!isSponsorshipError(err)) throw err;
        log.warn("cdp paymaster fallback", {
          error: err instanceof Error ? err.message.slice(0, 200) : String(err),
        });
      }
    }
    if (!sent) {
      const toppedUp = await sponsorSmartAccountGasFromRelayer({
        userId: params.userId,
        smartAccountAddress: smartAccount.address,
        reimbursementUnits: params.reimbursementUnits ?? 0n,
      });
      if (toppedUp) sponsored = true;
      sent = await submit(false);
    }
  }

  const userOpHash = sent.userOpHash;
  if (params.onUserOpHash) {
    try {
      await params.onUserOpHash(userOpHash);
    } catch (persistErr) {
      log.warn("cdp onUserOpHash persistence callback failed", {
        userOpHash,
        error: persistErr instanceof Error ? persistErr.message.slice(0, 160) : String(persistErr),
      });
    }
  }
  const wait = () => cdp.evm.waitForUserOperation({
    smartAccountAddress: smartAccount.address,
    userOpHash,
    waitOptions: { timeoutSeconds: params.waitTimeoutSeconds ?? 25 },
  });
  if (params.trackAssetConfirmation) {
    const txHash = await confirmBaseOperation(userOpHash, smartAccount.address, wait,
      () => cdp.evm.getUserOperation({ smartAccount, userOpHash }));
    return { userOpHash, txHash, sponsored };
  }
  const result = await wait();

  if (result.status !== "complete") {
    // Pull the on-chain receipt so the revert reason (e.g. Error("IG") insufficient gas) is
    // surfaced instead of being discarded by the bundler result.
    const detail = await cdp.evm.getUserOperation({ smartAccount, userOpHash }).catch(() => null);
    const receipts = (detail as { receipts?: Array<{ revert?: { message?: string }; transactionHash?: string }> } | null)
      ?.receipts;
    const rawRevert = receipts?.[0]?.revert?.message;
    const revertMessage = typeof rawRevert === "string" && rawRevert.length > 0 ? rawRevert : null;
    const failedTxHash =
      (detail as { transactionHash?: string } | null)?.transactionHash ?? receipts?.[0]?.transactionHash ?? null;
    log.error("cdp userOp failed", {
      userOpHash,
      txHash: failedTxHash,
      revertMessage: revertMessage ?? null,
      result,
    });
    throw new Error(
      `User operation ${sent.userOpHash} did not complete: status ${result.status}${revertMessage ? ` (revert: ${revertMessage})` : ""}`,
    );
  }

  return { userOpHash, txHash: result.transactionHash as Hex, sponsored };
}

export function encodeErc20Approve(spender: Address, amount: bigint): Hex {
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [spender, amount],
  });
}

export function encodeErc20Transfer(to: Address, amount: bigint): Hex {
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [to, amount],
  });
}

let baseClient: PublicClient | null = null;

export function getBaseMainnetClient(): PublicClient {
  if (baseClient) return baseClient;
  baseClient = publicClientForMode("mainnet");
  return baseClient;
}
