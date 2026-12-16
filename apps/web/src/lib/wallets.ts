import { and, eq } from "drizzle-orm";
import { erc20Abi, type Address } from "viem";
import type { Database } from "@/db/client";
import { wallets } from "@/db/schema";
import type { Wallet } from "./api/contract";
import { circleBlockchainForMode, formatUsdc, USDC_ADDRESS, USDC_DECIMALS, usdcAddressForMode } from "./chain";
import { assertBetaAllowsWalletCreation } from "./beta-access";
import { deterministicUuid } from "./ids";
import { log } from "./log";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { isWalletNotAccessible, retryTransient, WalletNotAccessibleError, withUpstreamRetry } from "./upstream";
import { readWalletLkgSnapshot, writeWalletLkgSnapshot } from "./wallet-lkg-store";
import { describeWalletSyncError } from "./wallet-sync-error";

/** Overall bound for the display balance read, well inside the route and client fetch budgets. */
export const WALLET_BALANCE_READ_TIMEOUT_MS = 6_000;

/** Bounded race so a hung RPC can never consume the whole serverless invocation budget. */
function withTimeoutMs<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

/** The Circle calls wallet provisioning needs; `circleWalletProvider()` in circle.ts is the real one. */
export interface WalletProvider {
  /** A wallet Circle already made for this user (refId = user ID), if any. */
  findUserWallet(userId: string, networkMode?: NetworkMode): Promise<{ id: string; address: string; accountType?: string } | null>;
  createUserWallet(userId: string, idempotencyKey: string, networkMode?: NetworkMode): Promise<{ id: string; address: string; accountType?: string }>;
  /** Verifies a wallet already stored in our DB before money/signing code uses it. */
  validateStoredWallet?(wallet: StoredWallet): Promise<void>;
}

export interface StoredWallet {
  circleWalletId: string;
  address: Address;
  networkMode: NetworkMode;
}

export class LegacyScaWalletError extends Error {
  readonly code = "LEGACY_SCA_UNSUPPORTED";

  constructor() {
    super("LEGACY_SCA_UNSUPPORTED: Please recreate your test account");
    this.name = "LegacyScaWalletError";
  }
}

export function assertEoaAccountType(accountType: string | undefined): void {
  if (accountType && accountType !== "EOA") throw new LegacyScaWalletError();
}

/**
 * The idempotency key for a user's wallet: derived from the user ID, in UUID v4 format as Circle requires.
 * Every retry and every racing sign-in sends the same key, so Circle returns the same wallet.
 */
export function walletIdempotencyKey(userId: string, inputMode: unknown = "mainnet"): string {
  return deterministicUuid(`dots-pay:wallet:v2:${parseNetworkMode(inputMode)}:${userId}`);
}

async function storedWallet(db: Database, userId: string, inputMode: unknown = "mainnet"): Promise<StoredWallet | null> {
  const mode = parseNetworkMode(inputMode);
  const [row] = await db
    .select({ circleWalletId: wallets.circleWalletId, address: wallets.address, networkMode: wallets.networkMode })
    .from(wallets)
    .where(and(eq(wallets.userId, userId), eq(wallets.networkMode, mode)));
  return row ? { circleWalletId: row.circleWalletId, address: row.address as Address, networkMode: row.networkMode } : null;
}

const inFlightEnsureWallet = new WeakMap<Database, Map<string, Promise<StoredWallet>>>();

/**
 * Negative-validation cache: when the provider rejects the stored DB wallet (deterministically,
 * e.g. Circle 404 156001 - the wallet does not exist under this provider/environment), every
 * `/api/wallet` read would otherwise re-run the same doomed upstream validation, adding latency
 * to each load and a noisy warn line per request. Within this window the validation is skipped
 * and the stored wallet is trusted, exactly as the fail-open path already decides.
 */
const WALLET_VALIDATION_FAILURE_CACHE_MS = 10 * 60_000;
const MAX_WALLET_VALIDATION_FAILURES = 2_000;
const walletValidationFailures = new Map<string, { at: number; notAccessible: boolean }>();

function pruneWalletValidationFailures(): void {
  const now = Date.now();
  for (const [key, entry] of walletValidationFailures) {
    if (now - entry.at >= WALLET_VALIDATION_FAILURE_CACHE_MS) walletValidationFailures.delete(key);
  }
  while (walletValidationFailures.size > MAX_WALLET_VALIDATION_FAILURES) {
    const oldest = walletValidationFailures.keys().next().value;
    if (!oldest) break;
    walletValidationFailures.delete(oldest);
  }
}

export function resetWalletValidationFailuresForTest(): void {
  walletValidationFailures.clear();
}

/**
 * The user's wallet, creating it on first use. Safe to call on every sign-in: it never makes a second
 * wallet, even when calls race, and it adopts a wallet Circle made earlier if storing it failed then.
 */
export async function ensureWallet(
  db: Database,
  userId: string,
  provider: WalletProvider,
  options?: { allowLegacySca?: boolean; networkMode?: NetworkMode; failOpenValidationOnUpstreamError?: boolean },
): Promise<StoredWallet> {
  const mode = parseNetworkMode(options?.networkMode);
  let dbLocks = inFlightEnsureWallet.get(db);
  if (!dbLocks) {
    dbLocks = new Map();
    inFlightEnsureWallet.set(db, dbLocks);
  }
  // The validation semantics are part of the lock key: a fail-open read (bridge quote, wallet
  // home) must never join a fail-closed in-flight call (wallet prewarm, signing paths) and
  // inherit either its stricter rejection or its latency profile.
  const lockKey = `${mode}:${userId}:${options?.failOpenValidationOnUpstreamError === true ? "failopen" : "strict"}`;
  const pending = dbLocks.get(lockKey);
  if (pending) return pending;

  const task = (async (): Promise<StoredWallet> => {
    const existing = await storedWallet(db, userId, mode);
    if (existing) {
      // Reads are idempotent; creation carries a deterministic idempotencyKey, so retries can't double-create.
      const validationFailureKey = `${mode}:${userId}`;
      const recentFailure = walletValidationFailures.get(validationFailureKey);
      const failureFresh = recentFailure !== undefined && Date.now() - recentFailure.at < WALLET_VALIDATION_FAILURE_CACHE_MS;
      // A deterministic "not accessible" verdict is cached for strict callers too: re-asking the
      // provider cannot change it, so money paths fail fast with the real reason.
      if (failureFresh && recentFailure.notAccessible && options?.failOpenValidationOnUpstreamError !== true && !options?.allowLegacySca) {
        throw new WalletNotAccessibleError(mode);
      }
      const validationRecentlyFailed = options?.failOpenValidationOnUpstreamError === true && failureFresh;
      if (!options?.allowLegacySca && provider.validateStoredWallet && !validationRecentlyFailed) {
        try {
          await withUpstreamRetry(
            "the wallet service",
            () => provider.validateStoredWallet!(existing),
            (err) => err instanceof LegacyScaWalletError,
          );
          walletValidationFailures.delete(validationFailureKey);
        } catch (err) {
          if (err instanceof LegacyScaWalletError) throw err;
          const details = describeWalletSyncError(err);
          const notAccessible = isWalletNotAccessible(details);
          if (notAccessible) {
            walletValidationFailures.set(validationFailureKey, { at: Date.now(), notAccessible });
            pruneWalletValidationFailures();
          }
          if (!options?.failOpenValidationOnUpstreamError) {
            if (!notAccessible) throw err;
            log.warn("[wallet-sync] stored wallet not accessible at provider", { userId, mode, ...details });
            throw new WalletNotAccessibleError(mode, { cause: err });
          }
          if (!notAccessible) {
            walletValidationFailures.set(validationFailureKey, { at: Date.now(), notAccessible });
            pruneWalletValidationFailures();
          }
          log.warn("[wallet-sync] stored wallet validation failed; proceeding with stored DB wallet", {
            userId,
            mode,
            ...details,
          });
        }
      }
      return existing;
    }

    const idempotencyKey = walletIdempotencyKey(userId, mode);
    const foundUpstream = await withUpstreamRetry("the wallet service", () => provider.findUserWallet(userId, mode));
    if (!foundUpstream) {
      // The hard private-beta invariant lives at the single creation funnel: whatever route led
      // here, an unapproved user never triggers mainnet wallet creation. Testnet creation is open
      // to everyone, and adopting a wallet the provider already holds for this account stays
      // open - that is a pre-gate user by construction.
      await assertBetaAllowsWalletCreation(db, { id: userId }, mode);
    }
    const circleWallet =
      foundUpstream ??
      (await withUpstreamRetry("the wallet service", () => provider.createUserWallet(userId, idempotencyKey, mode)));
    if (!options?.allowLegacySca) assertEoaAccountType(circleWallet.accountType);
    if (!/^0x[0-9a-fA-F]{40}$/.test(circleWallet.address)) throw new Error("Circle returned a malformed wallet address");

    // A racing sign-in may have stored the same wallet first; that collides on several unique columns
    // (user, Circle wallet, key, address), so skip on any conflict and check what ended up stored.
    await db
      .insert(wallets)
      .values({
        userId,
        networkMode: mode,
        circleWalletId: circleWallet.id,
        circleIdempotencyKey: idempotencyKey,
        address: circleWallet.address.toLowerCase(),
        blockchain: circleBlockchainForMode(mode),
      })
      .onConflictDoNothing();

    const stored = await storedWallet(db, userId, mode);
    if (!stored || stored.circleWalletId !== circleWallet.id) throw new Error("Stored wallet does not match the one Circle returned");
    return stored;
  })();

  dbLocks.set(lockKey, task);
  try {
    return await task;
  } finally {
    dbLocks.delete(lockKey);
  }
}

/** The slice of viem's public client that reads USDC. */
export interface UsdcReader {
  readContract(args: { address: Address; abi: typeof erc20Abi; functionName: "decimals" | "balanceOf"; args?: readonly [Address] }): Promise<unknown>;
}

/**
 * USDC balance read from the chain. Circle's balance API has been seen returning 0 for Arc's USDC,
 * which is a system contract at 0x3600…0000 rather than an ordinary token, so the chain is the source.
 */
export async function readUsdcBalance(reader: UsdcReader, address: Address, networkMode?: NetworkMode): Promise<string> {
  return formatUsdc(await readUsdcUnits(reader, address, networkMode));
}

/** The same balance in integer base units. */
export async function readUsdcUnits(reader: UsdcReader, address: Address, networkMode?: NetworkMode): Promise<bigint> {
  const token = networkMode ? usdcAddressForMode(networkMode) : USDC_ADDRESS;
  return (await reader.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [address] })) as bigint;
}

const BALANCE_CACHE_TTL_MS = 15_000;
const BALANCE_CACHE_MAX_ENTRIES = 5_000;

function pruneBalanceCache(store: Map<string, { promise: Promise<string>; at: number }>): void {
  if (store.size <= BALANCE_CACHE_MAX_ENTRIES) return;
  const now = Date.now();
  for (const [key, entry] of store) {
    if (now - entry.at >= BALANCE_CACHE_TTL_MS) store.delete(key);
  }
  while (store.size > BALANCE_CACHE_MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (!oldest) break;
    store.delete(oldest);
  }
}

const balanceCache = new WeakMap<UsdcReader, Map<string, { promise: Promise<string>; at: number }>>();

/**
 * The balance for display paths, deduped in flight and cached for a short TTL, so a burst of
 * `/api/wallet` reads costs at most one chain RPC per window instead of one per request, the
 * SSE stream still pushes fresh reads on every balance event. Money paths call
 * `readUsdcUnits` directly and never see a cached value. `fresh` bypasses the TTL for
 * user-driven refreshes; a rejected read is evicted so the next call retries.
 */
export async function readUsdcBalanceCached(
  reader: UsdcReader,
  address: Address,
  opts: { fresh?: boolean; userId?: string; networkMode?: NetworkMode } = {},
): Promise<string> {
  return (await readUsdcBalanceCachedWithMeta(reader, address, opts)).balance;
}

/**
 * The same cached read plus the epoch ms the underlying chain read was initiated at.
 * A TTL-cache hit carries its original (older) timestamp, so clients comparing freshness
 * can tell a pre-deposit cached value apart from a post-deposit one and never let the
 * older read overwrite the newer balance on screen.
 */
export async function readUsdcBalanceCachedWithMeta(
  reader: UsdcReader,
  address: Address,
  opts: { fresh?: boolean; userId?: string; networkMode?: NetworkMode } = {},
): Promise<{ balance: string; readAt: number }> {
  let perReader = balanceCache.get(reader);
  if (!perReader) {
    perReader = new Map();
    balanceCache.set(reader, perReader);
  }
  const store = perReader;
  const key = `${opts.networkMode ?? ""}:${opts.userId ? `${opts.userId}:` : ""}${address.toLowerCase()}`;
  const hit = store.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < BALANCE_CACHE_TTL_MS) {
    return { balance: await hit.promise, readAt: hit.at };
  }
  const readAt = Date.now();
  const promise = readUsdcUnits(reader, address, opts.networkMode).then(formatUsdc);
  store.set(key, { promise, at: readAt });
  pruneBalanceCache(store);
  void promise.catch(() => {
    if (store.get(key)?.promise === promise) store.delete(key);
  });
  return { balance: await promise, readAt };
}

const verifiedUsdcDecimals = new WeakMap<UsdcReader, Promise<void>>();

/**
 * All amounts assume USDC's ERC-20 interface has 6 decimals (checked on Arc testnet on 2026-10-10).
 * Builders have reported 18, so money code calls this first and stops if the chain disagrees.
 */
export async function assertUsdcDecimals(reader: UsdcReader, networkMode?: NetworkMode): Promise<void> {
  const cached = verifiedUsdcDecimals.get(reader);
  if (cached) return cached;
  const token = networkMode ? usdcAddressForMode(networkMode) : USDC_ADDRESS;
  const check = (async () => {
    const decimals = Number(await reader.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }));
    if (decimals !== USDC_DECIMALS) throw new Error(`USDC reports ${decimals} decimals, expected ${USDC_DECIMALS}; refusing to continue`);
  })().catch((err) => {
    verifiedUsdcDecimals.delete(reader);
    throw err;
  });
  verifiedUsdcDecimals.set(reader, check);
  return check;
}

/** The /api/wallet body: makes sure the wallet exists, checks USDC's decimals, then reads the balance. */
export async function walletResponseFor(
  db: Database,
  userId: string,
  provider: WalletProvider,
  reader: UsdcReader,
  opts: {
    freshBalance?: boolean;
    networkMode?: NetworkMode;
    failOpenValidationOnUpstreamError?: boolean;
    degradeOnBalanceError?: boolean;
  } = {},
): Promise<{ wallet: Wallet }> {
  const mode = parseNetworkMode(opts.networkMode);
  const wallet = await ensureWallet(db, userId, provider, {
    networkMode: mode,
    failOpenValidationOnUpstreamError: opts.failOpenValidationOnUpstreamError,
  });
  // The display read is bounded twice: one transient retry inside, and an overall timeout
  // race so a hung RPC can never consume the route's whole invocation budget. If the chain
  // still fails, the per-instance snapshot is served with its original read timestamp
  // instead of a 503 - the client's freshness guard decides whether it is newer than what
  // is on screen, and a cold instance with no snapshot fails unless degradeOnBalanceError is set.
  const readBalance = async () => {
    await assertUsdcDecimals(reader, mode);
    return readUsdcBalanceCachedWithMeta(reader, wallet.address, { fresh: opts.freshBalance, userId, networkMode: mode });
  };
  let meta: { balance: string; readAt: number };
  let stale = false;
  let source: "live" | "cache" = "live";
  try {
    meta = await withTimeoutMs(
      retryTransient(readBalance, { attempts: 2, delayMs: 400 }),
      WALLET_BALANCE_READ_TIMEOUT_MS,
      "wallet balance read",
    );
    void writeWalletLkgSnapshot(db, {
      userId,
      mode,
      walletAddress: wallet.address,
      balance: meta.balance,
      readAt: meta.readAt,
    });
  } catch (readError) {
    const snapshot = await readWalletLkgSnapshot(db, userId, mode, wallet.address);
    if (snapshot) {
      meta = { balance: snapshot.balance, readAt: snapshot.readAt };
      stale = true;
      source = "cache";
    } else if (
      opts.degradeOnBalanceError &&
      !(readError instanceof Error && /decimals/i.test(readError.message))
    ) {
      log.warn("[wallet-sync] primary balance read failed without snapshot; degrading", {
        chain: circleBlockchainForMode(mode),
        mode,
        userId,
        ...describeWalletSyncError(readError),
      });
      meta = { balance: "0", readAt: 0 };
      stale = true;
      source = "cache";
    } else {
      throw readError;
    }
  }
  return {
    wallet: {
      address: wallet.address,
      blockchain: circleBlockchainForMode(mode),
      networkMode: mode,
      balance: meta.balance,
      balanceReadAt: meta.readAt,
      stale,
      source,
    },
  };
}
