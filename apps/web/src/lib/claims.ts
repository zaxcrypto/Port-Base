import { verifyPassword } from "better-auth/crypto";
import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { formatUnits, isAddress, type Address, type Hex, type LocalAccount } from "viem";
import type { Database } from "@/db/client";
import { identities, payments, profiles, wallets } from "@/db/schema";
import type { ClaimableResponse, ClaimChain } from "./api/contract";
import { lockMinutes, MAX_TRIES } from "./approval-password";
import { isUuid } from "./uuid";
import { BASE_MAINNET_USDC_ADDRESS, chainForMode, primaryChainIdForMode, USDC_ADDRESS, usdcAddressForMode } from "./chain";
import { cctpChainsForMode, cctpTokenMessengerForMode } from "./cctp";
import { getEscrowEnvironmentConfig } from "./env";
import { gatewayWalletAddressForMode } from "./gateway";
import { storedClaimFee } from "./fees";
import { CLAIM_TTL_SECONDS, recipientKey, signClaim } from "./escrow";
import { escrowOf } from "./escrows";
import { canonicalGoogleEmail } from "./google";
import { sha256 } from "./hash";
import { PLATFORM_INFO, type Platform } from "./platforms";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { isTelegramUsernameAccountId } from "./telegram";
import { getTokenizedStockCatalogSync } from "./tokenized-stock-catalog-server";

/**
 * Claiming escrowed funds. The caller has proven control of an account on its platform: with a claim
 * session, to any address, or by having linked it, only into the linking user's own Fazer wallet. Before
 * the backend signs, it re-checks everything the escrow will: the payment is held under this account's
 * salted recipient key on its platform, any sender-set claim password checks out under scrypt + lockout,
 * there is time left before refunds open, and the destination is a real address. The signed claim is
 * submitted on-chain by the relayer (and bridged via CCTP V2 if claiming to a non-Arc external chain).
 */

/** Claims stop this long before the refund window opens, so a claim can never race a refund. */
export const CLAIM_SAFETY_MARGIN_MS = 60 * 60 * 1000;

/** How long a verified claim password stays unlocked in the claim wizard UI before re-prompting. */
export const CLAIM_PASSWORD_UNLOCK_SECONDS = 120;

const ZERO = "0x0000000000000000000000000000000000000000";

/** Abuse checks on claims (#28). */
export interface ClaimPolicy {
  /** Refuse accounts younger than this; 0 turns the check off. Unknown age counts as too new. */
  minAccountAgeDays: number;
  /** Most claims one account may start in 24 hours. */
  maxClaimsPerDay: number;
}

/** The account a claim is for: its platform and its numeric ID there (an X user ID, a Farcaster FID). */
export interface ClaimantAccount {
  platform: Platform;
  accountId: string;
  /** The proven handle (the verified email for Google); binds Google claims to the exact mailbox. */
  username?: string;
}

/**
 * Google `accountId`s are a 63-bit hash of the canonical email, so a preimage collision is within
 * reach of a GPU farm. Defense in depth: a Google payment only lists/signs when the email stored at
 * send time (`recipientHandle`) canonicalizes to the claimer's own proven email.
 */
function googleEmailMatches(account: ClaimantAccount, recipientHandle: string | null): boolean {
  if (account.platform !== "google") return true;
  const expected = account.username ? canonicalGoogleEmail(account.username) : null;
  const stored = recipientHandle ? canonicalGoogleEmail(recipientHandle) : null;
  return expected !== null && stored !== null && expected === stored;
}

export const NO_CLAIM_POLICY: ClaimPolicy = { minAccountAgeDays: 0, maxClaimsPerDay: Number.POSITIVE_INFINITY };

export interface ClaimDeps {
  /** The backend claim-signer key (CLAIM_SIGNER_PRIVATE_KEY on testnet, a KMS before mainnet). */
  signer: LocalAccount;
  /** The current escrow. A claim is signed for the escrow its deposit is in (lib/escrows.ts). */
  escrow: Address;
  previousEscrow?: Address;
  policy?: ClaimPolicy;
  now?: () => Date;
}

export interface SignedClaim {
  paymentId: string;
  depositId: bigint;
  recipient: Hex;
  to: Address;
  deadline: bigint;
  signature: Hex;
  chain?: ClaimChain;
  externalAddress?: string;
}

export type ClaimPasswordFailure =
  | { ok: false; reason: "password_required" }
  | { ok: false; reason: "password_invalid"; attemptsLeft: number }
  | { ok: false; reason: "password_locked"; lockedUntil: Date };

export type ClaimResult =
  | { ok: true; claim: SignedClaim }
  | ClaimPasswordFailure
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_claimable"
        | "claim_window_closing"
        | "claim_in_progress"
        | "invalid_destination"
        | "account_too_new"
        | "too_many_claims"
        | "network_mode_mismatch";
    };

export type ClaimRefusal = Extract<ClaimResult, { ok: false }>;
export type ClaimFailure = ClaimRefusal["reason"];

/** Row amounts are stored in the payment token's own base units (USDC 6, B20 8, ETH 18). */
const rowDecimals = (row: { tokenDecimals?: number | null }) => row.tokenDecimals ?? 6;
const fmt = (units: bigint, decimals: number) => formatUnits(units, decimals);

/** A held payment as the claim API lists it (minimal view preserved for unit/db tests). */
export function claimableView(row: typeof payments.$inferSelect): ClaimableResponse["payments"][number] {
  const decimals = rowDecimals(row);
  return {
    id: row.id,
    amount: fmt(row.amountUnits, decimals),
    fee: fmt(row.feeUnits, decimals),
    receive: fmt(row.amountUnits - row.feeUnits, decimals),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt!.toISOString(),
    ...(row.tokenSymbol && row.tokenSymbol !== "USDC" ? { token: row.tokenSymbol } : {}),
  };
}

/**
 * The recipient match for claim listing: the stored account ID, plus, for Telegram, the numeric ID
 * a username payment bound when its owner proved it, so a later username change can't hide it.
 * A username pseudo ID matches only while the payment is unbound - once a numeric owner is bound,
 * whoever later picks up the recycled username must never even list what is no longer theirs.
 */
function recipientAccountMatch(account: ClaimantAccount) {
  const base = eq(payments.recipientAccountId, account.accountId);
  if (account.platform !== "telegram") return base;
  if (isTelegramUsernameAccountId(account.accountId)) {
    return and(base, isNull(payments.boundTelegramUserId));
  }
  return or(base, eq(payments.boundTelegramUserId, account.accountId));
}

/** Held payments waiting for this account, newest first. Pass `includePrivate: false` for public handle checks. */
export async function listClaimable(
  db: Database,
  account: ClaimantAccount,
  now: Date = new Date(),
  opts?: { includePrivate?: boolean; networkMode?: NetworkMode },
) {
  const includePrivate = opts?.includePrivate ?? true;
  const rows = await db
    .select()
    .from(payments)
    .where(
      and(
        ...(opts?.networkMode ? [eq(payments.networkMode, parseNetworkMode(opts.networkMode))] : []),
        eq(payments.route, "escrow"),
        eq(payments.status, "held"),
        eq(payments.recipientPlatform, account.platform),
        recipientAccountMatch(account),
        gt(payments.expiresAt, new Date(now.getTime() + CLAIM_SAFETY_MARGIN_MS)),
        ...(includePrivate ? [] : [eq(payments.isPrivate, false)]),
      ),
    )
    .orderBy(desc(payments.createdAt));
  return rows.filter((row) => googleEmailMatches(account, row.recipientHandle));
}

const senderIdent = alias(identities, "claim_sender_ident");

type JoinedClaimRow = {
  payment: typeof payments.$inferSelect;
  profileUsername: string | null;
  profileDisplayName: string | null;
  profileAvatarUrl: string | null;
  senderWalletAddress: string | null;
  senderPlatformUsername: string | null;
};

const paymentsWithSenderColumns = {
  payment: payments,
  profileUsername: profiles.username,
  profileDisplayName: profiles.displayName,
  profileAvatarUrl: profiles.avatarUrl,
  senderWalletAddress: wallets.address,
  senderPlatformUsername: senderIdent.username,
};

function senderMetadata(r: JoinedClaimRow, now: Date) {
  const p = r.payment;
  const handle = r.profileUsername ?? r.senderPlatformUsername ?? "fazer";
  const displayName =
    r.profileDisplayName ??
    (r.senderPlatformUsername ? `@${r.senderPlatformUsername}` : "Fazer User");
  const refundHours = p.expiresAt
    ? Math.max(1, Math.round((p.expiresAt.getTime() - now.getTime()) / (60 * 60 * 1000)))
    : 24;
  return {
    refundHours,
    sender: {
      handle,
      displayName,
      platform: p.recipientPlatform,
      avatarUrl: r.profileAvatarUrl ?? null,
      walletAddress: r.senderWalletAddress ?? null,
    },
  };
}

/**
 * Held payments waiting for this account enriched with the real Fazer sender profile,
 * lock/privacy flags, Arc txHash, and remaining refund hours.
 */
export async function listClaimableEnriched(
  db: Database,
  account: ClaimantAccount,
  opts?: { includePrivate?: boolean; now?: Date; networkMode?: NetworkMode },
): Promise<ClaimableResponse["payments"]> {
  const now = opts?.now ?? new Date();
  const includePrivate = opts?.includePrivate ?? true;
  const mode = opts?.networkMode ? parseNetworkMode(opts.networkMode) : null;

  const rows = await db
    .select(paymentsWithSenderColumns)
    .from(payments)
    .leftJoin(profiles, eq(profiles.userId, payments.senderUserId))
    .leftJoin(wallets, and(eq(wallets.userId, payments.senderUserId), ...(mode ? [eq(wallets.networkMode, mode)] : [])))
    .leftJoin(
      senderIdent,
      and(
        eq(senderIdent.userId, payments.senderUserId),
        eq(senderIdent.platform, payments.recipientPlatform),
        isNull(senderIdent.unlinkedAt),
      ),
    )
    .where(
      and(
        ...(mode ? [eq(payments.networkMode, mode)] : []),
        eq(payments.route, "escrow"),
        eq(payments.status, "held"),
        eq(payments.recipientPlatform, account.platform),
        recipientAccountMatch(account),
        gt(payments.expiresAt, new Date(now.getTime() + CLAIM_SAFETY_MARGIN_MS)),
        ...(includePrivate ? [] : [eq(payments.isPrivate, false)]),
      ),
    )
    .orderBy(desc(payments.createdAt), desc(payments.id));

  return enrichClaimRows(rows, account, includePrivate, now);
}

function enrichClaimRows(
  rows: JoinedClaimRow[],
  account: ClaimantAccount,
  includePrivate: boolean,
  now: Date,
): ClaimableResponse["payments"] {
  return rows.filter((r) => googleEmailMatches(account, r.payment.recipientHandle)).map((r) => {
    const p = r.payment;
    const { refundHours, sender } = senderMetadata(r, now);

    const decimals = rowDecimals(p);
    return {
      id: p.id,
      amount: fmt(p.amountUnits, decimals),
      fee: fmt(p.feeUnits, decimals),
      receive: fmt(p.amountUnits - p.feeUnits, decimals),
      createdAt: p.createdAt.toISOString(),
      expiresAt: p.expiresAt!.toISOString(),
      networkMode: p.networkMode,
      claimFeeBps: storedClaimFee(p).claimFeeBps,
      claimFeeUnits: fmt(storedClaimFee(p).claimFeeUnits, decimals),
      network: p.networkMode === "mainnet" ? "Base" : "Arc",
      token: p.tokenSymbol ?? "USDC",
      txHash: includePrivate ? (p.txHash ?? null) : null,
      requiresPassword: Boolean(p.claimPasswordHash),
      isPrivate: p.isPrivate,
      ...(p.replyClaim ? { replyClaim: true } : {}),
      ...(p.claimCode ? { claimCode: p.claimCode } : {}),
      refundHours,
      sender: {
        ...sender,
        walletAddress: includePrivate ? sender.walletAddress : null,
      },
    };
  });
}

/** What a claim link shows before anyone signs in: the amount, who it is for, sender metadata, and its state. */
export async function claimLinkSummary(db: Database, token: string, now: Date = new Date()) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [joined] = await db
    .select(paymentsWithSenderColumns)
    .from(payments)
    .leftJoin(profiles, eq(profiles.userId, payments.senderUserId))
    .leftJoin(wallets, and(eq(wallets.userId, payments.senderUserId), eq(wallets.networkMode, payments.networkMode)))
    .leftJoin(
      senderIdent,
      and(
        eq(senderIdent.userId, payments.senderUserId),
        eq(senderIdent.platform, payments.recipientPlatform),
        isNull(senderIdent.unlinkedAt),
      ),
    )
    .where(eq(payments.claimTokenHash, sha256(token)))
    .limit(1);
  if (!joined) return null;
  const row = joined.payment;
  const { refundHours, sender } = senderMetadata(joined, now);
  return {
    paymentId: row.id,
    networkMode: row.networkMode,
    claimFeeBps: storedClaimFee(row).claimFeeBps,
    claimFeeUnits: row.claimFeeUnits ?? 0n,
    platform: row.recipientPlatform,
    accountId: row.recipientAccountId,
    handle: row.recipientHandle,
    status: row.status,
    amountUnits: row.amountUnits,
    feeUnits: row.feeUnits,
    tokenAddress: row.tokenAddress ?? null,
    tokenSymbol: row.tokenSymbol ?? "USDC",
    tokenDecimals: rowDecimals(row),
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    txHash: row.txHash ?? null,
    refundHours,
    sender,
    isPrivate: row.isPrivate,
    requiresPassword: Boolean(row.claimPasswordHash),
    replyClaim: row.replyClaim,
    claimCode: row.claimCode ?? null,
  };
}

/**
 * Whether this payment is escrowed to an unlinked Telegram @username's pseudo account ID. Such
 * payments claim only through a fresh Telegram sign-in proving the current username, never through
 * a linked-identity wallet claim, where the stored username may be stale.
 */
export async function isUsernameBoundPayment(db: Database, paymentId: string): Promise<boolean> {
  if (!isUuid(paymentId)) return false;
  const [row] = await db
    .select({ platform: payments.recipientPlatform, accountId: payments.recipientAccountId })
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);
  return row?.platform === "telegram" && isTelegramUsernameAccountId(row.accountId);
}

/**
 * A claim may never pay "to" a contract that holds or is the money itself: either escrow contract
 * (current or legacy, any mode), the USDC tokens, CCTP messengers, Gateway wallets, gasless routers,
 * or any live B20 tokenized-stock contract.
 */
export function blockedClaimDestinations(escrow?: Address): Set<string> {
  const blocked = new Set<string>([
    ZERO,
    USDC_ADDRESS.toLowerCase(),
    BASE_MAINNET_USDC_ADDRESS.toLowerCase(),
  ]);
  if (escrow) blocked.add(escrow.toLowerCase());
  for (const mode of ["mainnet", "testnet"] as const) {
    blocked.add(usdcAddressForMode(mode).toLowerCase());
    blocked.add(cctpTokenMessengerForMode(mode).toLowerCase());
    blocked.add(gatewayWalletAddressForMode(mode).toLowerCase());
    const chains = cctpChainsForMode(mode);
    for (const cfg of Object.values(chains)) {
      blocked.add(cfg.usdcAddress.toLowerCase());
      if (cfg.gaslessRouter) blocked.add(cfg.gaslessRouter.toLowerCase());
    }
    try {
      const env = getEscrowEnvironmentConfig(mode);
      blocked.add(env.address.toLowerCase());
      if (env.previousAddress) blocked.add(env.previousAddress.toLowerCase());
    } catch {
      // That mode isn't configured on this deployment.
    }
  }
  // Every live B20 contract in the validated catalog is a blocked destination - a claim that
  // pays "to" any tokenized-stock contract burns the money inside the token itself. Driven by
  // the full 246-asset stored catalog rather than the legacy seed list, so newly enabled
  // secondary stocks can never become money-burning destinations either.
  for (const entry of getTokenizedStockCatalogSync()) {
    blocked.add(entry.contractAddress.toLowerCase());
  }
  return blocked;
}

export function isBlockedClaimDestination(address: string, escrow?: Address): boolean {
  if (!isAddress(address, { strict: false })) return true;
  return blockedClaimDestinations(escrow).has(address.toLowerCase());
}

function validDestination(to: string, escrow: Address): Address | null {
  if (isBlockedClaimDestination(to, escrow)) return null;
  return to.toLowerCase() as Address;
}

export type VerifyClaimPasswordResult =
  | { ok: true; expiresInSeconds: number }
  | ClaimPasswordFailure
  | { ok: false; reason: "not_found" | "not_claimable" };

/**
 * Verifies a payment's scrypt claim password under row lock with 5-attempt exponential lockout.
 * Must only be called after platform OAuth or linked identity proves ownership of `(platform, accountId)`
 * so unauthenticated callers can never burn password attempts.
 */
export async function verifyClaimPassword(
  db: Database,
  p: ClaimantAccount & { paymentId: string; password: string; now?: Date; networkMode?: NetworkMode },
): Promise<VerifyClaimPasswordResult> {
  const now = p.now ?? new Date();
  if (!isUuid(p.paymentId)) return { ok: false, reason: "not_found" };

  return db.transaction(async (tx): Promise<VerifyClaimPasswordResult> => {
    const [row] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.id, p.paymentId),
          eq(payments.route, "escrow"),
          eq(payments.recipientPlatform, p.platform),
          eq(payments.recipientAccountId, p.accountId),
          ...(p.networkMode ? [eq(payments.networkMode, parseNetworkMode(p.networkMode))] : []),
        ),
      )
      .for("update");

    if (!row || !row.escrowSalt || recipientKey(p.platform, p.accountId, row.escrowSalt as Hex) !== row.escrowRecipientKey) {
      return { ok: false, reason: "not_found" };
    }
    if (!googleEmailMatches(p, row.recipientHandle)) {
      return { ok: false, reason: "not_found" };
    }
    if (row.status !== "held" || row.escrowDepositId === null || !row.expiresAt) {
      return { ok: false, reason: "not_claimable" };
    }
    if (!row.claimPasswordHash) {
      return { ok: true, expiresInSeconds: CLAIM_PASSWORD_UNLOCK_SECONDS };
    }
    if (row.claimPasswordLockedUntil && row.claimPasswordLockedUntil > now) {
      return { ok: false, reason: "password_locked", lockedUntil: row.claimPasswordLockedUntil };
    }

    const ok = await verifyPassword({ hash: row.claimPasswordHash, password: p.password });
    if (ok) {
      if (row.claimPasswordAttempts > 0) {
        await tx
          .update(payments)
          .set({ claimPasswordAttempts: 0, claimPasswordLockedUntil: null })
          .where(eq(payments.id, row.id));
      }
      return { ok: true, expiresInSeconds: CLAIM_PASSWORD_UNLOCK_SECONDS };
    }

    const failures = row.claimPasswordAttempts + 1;
    const minutes = lockMinutes(failures);
    const lockedUntil = minutes === null ? null : new Date(now.getTime() + minutes * 60_000);
    await tx
      .update(payments)
      .set({
        claimPasswordAttempts: failures,
        ...(lockedUntil ? { claimPasswordLockedUntil: lockedUntil } : {}),
      })
      .where(eq(payments.id, row.id));

    return lockedUntil
      ? { ok: false, reason: "password_locked", lockedUntil }
      : { ok: false, reason: "password_invalid", attemptsLeft: MAX_TRIES - (failures % MAX_TRIES) };
  });
}

export async function requestClaim(
  db: Database,
  deps: ClaimDeps,
  p: ClaimantAccount & {
    paymentId: string;
    to: Address;
    password?: string;
    chain?: ClaimChain;
    externalAddress?: string;
    accountCreatedAt?: Date | null;
    /** Required for HTTP/API callers: the payment must belong to this exact cryptographic mode. */
    networkMode?: NetworkMode;
    /** Internal only: the bot already ran verifyClaimPassword this session, skips the hash check. No HTTP route may set this. */
    passwordPreVerified?: boolean;
  },
): Promise<ClaimResult> {
  const now = deps.now?.() ?? new Date();
  const policy = deps.policy ?? NO_CLAIM_POLICY;
  const to = validDestination(p.to, deps.escrow);
  if (!to) return { ok: false, reason: "invalid_destination" };
  if (!isUuid(p.paymentId)) return { ok: false, reason: "not_found" };

  // The mode's home chain claims directly from escrow; anything else bridges out.
  const primaryChain: ClaimChain = p.networkMode ? primaryChainIdForMode(p.networkMode) : "arc";
  const targetChain: ClaimChain = p.chain ?? primaryChain;
  if (p.networkMode === "mainnet" && targetChain !== primaryChain) {
    return { ok: false, reason: "invalid_destination" };
  }
  const storedChain = targetChain === primaryChain ? null : targetChain;
  const storedExt = targetChain === primaryChain ? null : (p.externalAddress ?? null);
  if (targetChain !== primaryChain && !storedExt) return { ok: false, reason: "invalid_destination" };

  // A brand-new account claiming is how a lookalike scam would cash out; refusing lets the sender's
  // money go back to them when its time runs out. Unknown age fails closed, except on a platform that
  // never says (Telegram), where payments go by permanent ID to the person the sender replied to.
  if (policy.minAccountAgeDays > 0 && PLATFORM_INFO[p.platform].accountAge) {
    const minAgeMs = policy.minAccountAgeDays * 24 * 60 * 60 * 1000;
    if (!p.accountCreatedAt || now.getTime() - p.accountCreatedAt.getTime() < minAgeMs) return { ok: false, reason: "account_too_new" };
  }

  return db.transaction(async (tx): Promise<ClaimResult> => {
    // Serialize this account's claims on one transaction-scoped advisory lock: the daily-count
    // check below snapshots rows it cannot lock (they belong to other payments), so without it
    // parallel claims for different payment ids of the same account each count the pre-burst
    // state and slip past maxClaimsPerDay together.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`claim-cap:${p.platform}:${p.accountId}`}))`);
    const [row] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.id, p.paymentId),
          eq(payments.route, "escrow"),
          eq(payments.recipientPlatform, p.platform),
          eq(payments.recipientAccountId, p.accountId),
        ),
      )
      .for("update");
    if (row && p.networkMode && row.networkMode !== parseNetworkMode(p.networkMode)) {
      return { ok: false, reason: "network_mode_mismatch" };
    }
    // The stored key must be this account's salted key on its platform, exactly as the deposit was made.
    if (!row || !row.escrowSalt || recipientKey(p.platform, p.accountId, row.escrowSalt as Hex) !== row.escrowRecipientKey) {
      return { ok: false, reason: "not_found" };
    }
    if (!googleEmailMatches(p, row.recipientHandle)) {
      return { ok: false, reason: "not_found" };
    }
    if (row.status !== "held" || row.escrowDepositId === null || !row.expiresAt) return { ok: false, reason: "not_claimable" };
    const escrow = escrowOf(row, deps);
    if (to === escrow) return { ok: false, reason: "invalid_destination" };
    // CCTP bridging is USDC-only: a non-USDC held payment can claim on its mode's primary chain only.
    if ((row.tokenSymbol ?? "USDC").toUpperCase() !== "USDC" && targetChain !== primaryChain) {
      return { ok: false, reason: "invalid_destination" };
    }
    if (row.expiresAt.getTime() - now.getTime() < CLAIM_SAFETY_MARGIN_MS) return { ok: false, reason: "claim_window_closing" };

    // Verify scrypt claim password if sender enabled password protection
    if (row.claimPasswordHash && p.passwordPreVerified !== true) {
      if (row.claimPasswordLockedUntil && row.claimPasswordLockedUntil > now) {
        return { ok: false, reason: "password_locked", lockedUntil: row.claimPasswordLockedUntil };
      }
      if (!p.password) {
        return { ok: false, reason: "password_required" };
      }
      const validPwd = await verifyPassword({ hash: row.claimPasswordHash, password: p.password });
      if (!validPwd) {
        const failures = row.claimPasswordAttempts + 1;
        const minutes = lockMinutes(failures);
        const lockedUntil = minutes === null ? null : new Date(now.getTime() + minutes * 60_000);
        await tx
          .update(payments)
          .set({
            claimPasswordAttempts: failures,
            ...(lockedUntil ? { claimPasswordLockedUntil: lockedUntil } : {}),
          })
          .where(eq(payments.id, row.id));
        return lockedUntil
          ? { ok: false, reason: "password_locked", lockedUntil }
          : { ok: false, reason: "password_invalid", attemptsLeft: MAX_TRIES - (failures % MAX_TRIES) };
      }
      if (row.claimPasswordAttempts > 0) {
        await tx
          .update(payments)
          .set({ claimPasswordAttempts: 0, claimPasswordLockedUntil: null })
          .where(eq(payments.id, row.id));
      }
    }

    if (row.claimSignature && row.claimDeadline && row.claimDeadline.getTime() > now.getTime()) {
      if (
        row.claimedTo !== to ||
        (row.claimChain ?? null) !== storedChain ||
        (row.claimExternalAddress ?? null) !== storedExt
      ) {
        return { ok: false, reason: "claim_in_progress" };
      }
      return {
        ok: true,
        claim: {
          paymentId: row.id,
          depositId: row.escrowDepositId,
          recipient: row.escrowRecipientKey as Hex,
          to,
          deadline: BigInt(Math.floor(row.claimDeadline.getTime() / 1000)),
          signature: row.claimSignature as Hex,
          ...(storedChain ? { chain: storedChain } : {}),
          ...(storedExt ? { externalAddress: storedExt } : {}),
        },
      };
    }

    // Only new signatures count, so asking again for a live claim never uses up the allowance.
    const recentRows = await tx
      .select({ recipientHandle: payments.recipientHandle })
      .from(payments)
      .where(
        and(
          eq(payments.recipientPlatform, p.platform),
          eq(payments.recipientAccountId, p.accountId),
          ...(p.networkMode ? [eq(payments.networkMode, parseNetworkMode(p.networkMode))] : []),
          gt(payments.claimRequestedAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)),
        ),
      );
    const recent = recentRows.filter((r) => googleEmailMatches(p, r.recipientHandle)).length;
    if (recent >= policy.maxClaimsPerDay) return { ok: false, reason: "too_many_claims" };

    const deadline = BigInt(Math.floor(now.getTime() / 1000) + CLAIM_TTL_SECONDS);
    const message = { depositId: row.escrowDepositId, recipient: row.escrowRecipientKey as Hex, to, deadline };
    const signature = (await signClaim(deps.signer, escrow, message, chainForMode(row.networkMode).id)).toLowerCase() as Hex;
    await tx
      .update(payments)
      .set({
        claimedTo: to,
        claimChain: storedChain,
        claimExternalAddress: storedExt,
        claimSignature: signature,
        claimDeadline: new Date(Number(deadline) * 1000),
        claimRequestedAt: now,
      })
      .where(eq(payments.id, row.id));
    return {
      ok: true,
      claim: {
        paymentId: row.id,
        ...message,
        signature,
        ...(storedChain ? { chain: storedChain } : {}),
        ...(storedExt ? { externalAddress: storedExt } : {}),
      },
    };
  });
}

/** Page size for the handle-search claim list; one probe row past it proves another page exists. */
export const CLAIM_CHECK_PAGE_SIZE = 30;

/** Keyset cursor for the claim-check list: (created_at, id) descending. */
export interface ClaimCursor {
  createdAt: Date;
  id: string;
}

export function encodeClaimCursor(cursor: { createdAt: Date | string; id: string }): string {
  const iso = cursor.createdAt instanceof Date ? cursor.createdAt.toISOString() : cursor.createdAt;
  return Buffer.from(JSON.stringify({ c: iso, i: cursor.id }), "utf8").toString("base64url");
}

export function decodeClaimCursor(raw: string): ClaimCursor | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    const c = (parsed as { c?: unknown }).c;
    const i = (parsed as { i?: unknown }).i;
    if (typeof c !== "string" || typeof i !== "string" || i.length === 0) return null;
    const createdAt = new Date(c);
    if (Number.isNaN(createdAt.getTime())) return null;
    return { createdAt, id: i };
  } catch {
    return null;
  }
}

/**
 * One page of held payments waiting for this account, keyset-paginated newest first on
 * (created_at, id): keyset-only paging, a single extra probe row decides `hasMore`.
 */
export async function listClaimableEnrichedPage(
  db: Database,
  account: ClaimantAccount,
  opts?: {
    includePrivate?: boolean;
    now?: Date;
    networkMode?: NetworkMode;
    limit?: number;
    cursor?: ClaimCursor | null;
  },
): Promise<{ payments: ClaimableResponse["payments"]; hasMore: boolean; nextCursor: string | null }> {
  const now = opts?.now ?? new Date();
  const includePrivate = opts?.includePrivate ?? true;
  const mode = opts?.networkMode ? parseNetworkMode(opts.networkMode) : null;
  const rawLimit = opts?.limit ?? CLAIM_CHECK_PAGE_SIZE;
  const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), CLAIM_CHECK_PAGE_SIZE) : CLAIM_CHECK_PAGE_SIZE;
  const cursor = opts?.cursor ?? null;

  const rows = await db
    .select(paymentsWithSenderColumns)
    .from(payments)
    .leftJoin(profiles, eq(profiles.userId, payments.senderUserId))
    .leftJoin(wallets, and(eq(wallets.userId, payments.senderUserId), ...(mode ? [eq(wallets.networkMode, mode)] : [])))
    .leftJoin(
      senderIdent,
      and(
        eq(senderIdent.userId, payments.senderUserId),
        eq(senderIdent.platform, payments.recipientPlatform),
        isNull(senderIdent.unlinkedAt),
      ),
    )
    .where(
      and(
        ...(mode ? [eq(payments.networkMode, mode)] : []),
        eq(payments.route, "escrow"),
        eq(payments.status, "held"),
        eq(payments.recipientPlatform, account.platform),
        recipientAccountMatch(account),
        gt(payments.expiresAt, new Date(now.getTime() + CLAIM_SAFETY_MARGIN_MS)),
        ...(includePrivate ? [] : [eq(payments.isPrivate, false)]),
        ...(cursor
          ? [
              or(
                lt(payments.createdAt, cursor.createdAt),
                and(eq(payments.createdAt, cursor.createdAt), lt(payments.id, cursor.id)),
              )!,
            ]
          : []),
      ),
    )
    .orderBy(desc(payments.createdAt), desc(payments.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const enriched = enrichClaimRows(pageRows, account, includePrivate, now);
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last ? encodeClaimCursor({ createdAt: last.payment.createdAt, id: last.payment.id }) : null;
  return { payments: enriched, hasMore, nextCursor };
}
