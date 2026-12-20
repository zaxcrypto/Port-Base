import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { formatUnits, type Address, type Hex } from "viem";
import type { Database } from "@/db/client";
import { cryptoTransfers, dailySpend, fazerTransfers, identities, payments, profiles, wallets } from "@/db/schema";
import type { AssetFilter } from "./asset-activity";
import type { CryptoTransferRow } from "./crypto-transfers";
import type { LookupAccount } from "./account-lookup";
import type { Payment } from "./api/contract";
import type { ApprovalFailure } from "./approvals";
import { getActiveOutboundCooldown } from "./approval-password";
import { formatUsdc, usdcAddressForMode } from "./chain";
import { isUsdcPaymentSql } from "./usdc-envelope";
import { REPLY_CLAIM_MIN_USD_UNITS } from "./reply-claim-policy";
import { claimToken, isMultiEscrow, recipientKey, refundDelaySeconds } from "./escrow";
import { escrowTokenAllowed as escrowTokenAllowedOnchain } from "./escrow-allowlist";
import { catalogEntryFor, liveTransferPausedEntry } from "./tokenized-stock-catalog-server";
import { DEFAULT_REFUND_DAYS } from "./refund-days";
import { computeClaimFee, fazerFee, feeWithinContractCap } from "./fees";
import { sha256 } from "./hash";
import { deterministicUuid } from "./ids";
import { log } from "./log";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { isUuid } from "./uuid";
import { PLATFORM_INFO, type Platform } from "./platforms";
import { isTelegramUsernameAccountId } from "./telegram";
import { telegramShareUrl } from "./telegram-claim";
import { invalidateXProfilePublicCacheSafe } from "./x-profile-cache";
import { defaultPetAvatarFor } from "./profiles";
import { findDotsRecipient } from "./recipients";
import { getEffectiveSocialLimit, getSettings } from "./settings";
import { authorizeSpend } from "./spend";
import type { StepUpRp } from "./step-up";

/**
 * Sending a payment. createPayment decides and records it; processPayment submits it to Circle.
 * Recording comes first and is idempotent, and submission uses idempotency keys derived from the
 * payment ID, so a retried request or a crashed worker can never pay twice.
 */

export type PaymentRow = typeof payments.$inferSelect;

/** Moves money. `circle.ts` provides the real one (payThroughEscrow and depositToEscrow). */
export interface PaymentRail {
  pay(p: { walletId: string; to: Address; totalUnits: bigint; feeUnits: bigint; idempotencyKeys: CircleKeys; networkMode?: NetworkMode; tokenAddress?: Address }): Promise<string>;
  deposit(p: { walletId: string; escrow: Address; totalUnits: bigint; feeUnits: bigint; recipient: Hex; refundDelay: bigint; idempotencyKeys: CircleKeys; networkMode?: NetworkMode; tokenAddress?: Address }): Promise<string>;
}

export interface CircleKeys {
  approve: string;
  transfer: string;
}

export interface PaymentDeps {
  /** The escrow new deposits go to; each escrow payment records it. */
  escrow: Address;
  lookup: LookupAccount;
  /** The sender's USDC balance on-chain, in base units. */
  balanceOf(address: Address): Promise<bigint>;
  /**
   * The sender's balance of any asset on-chain (zero address = native ETH), in that token's base
   * units. Required when `input.asset` is set (mainnet multi-asset sends).
   */
  balanceOfAsset?(address: Address, token: Address): Promise<bigint>;
  site: string;
  /** Server secret the claim-link token is derived from; only the token's hash is stored. */
  claimSecret: string;
  rp: StepUpRp;
  now?: () => Date;
  /**
   * Onchain escrow allowlist read, consulted ONLY when a payment would actually escrow a
   * non-USDC asset. Injectable so tests never touch the chain; production defaults to the
   * real FazerMultiEscrow.isTokenAllowed read.
   */
  escrowTokenAllowed?(escrow: Address, token: Address): Promise<boolean>;
  /**
   * Live issuer pause read for a B20 asset (paused_features ordinal 0), injectable for tests.
   * Defaults to the shared single-flight feed lookup with snapshot fallback.
   */
  livePausedEntry?(symbol: string): Promise<unknown | null>;
}

export interface SendInput {
  senderId: string;
  /** Cryptographic network this payment is allowed to use. Missing input is mainnet. */
  networkMode?: NetworkMode;
  /** Where the recipient's account is: X, or Farcaster. */
  platform: Platform;
  handle: string;
  totalUnits: bigint;
  idempotencyKey: string;
  /** For a payment that waits in escrow: days the recipient has to claim before it can come back. */
  refundDays: number;
  /** For a payment to an X account that waits in escrow: the recipient may also claim by replying on X with an address. */
  replyClaim: boolean;
  /** Optional secret password (8-64 chars) the recipient must enter to claim this escrowed payment; hashed with scrypt before saving. */
  claimPassword?: string;
  /** The claim password already scrypt-hashed (same hashPassword as `claimPassword` takes), so plaintext never sits in a caller's session table. Mutually exclusive with `claimPassword`. */
  claimPasswordHash?: string;
  /** When true, hides this payment from public handle searches and unauthenticated claim links until platform OAuth proves ownership. */
  isPrivate?: boolean;
  /** An approval, for payments that need one: a passkey assertion for exactly this payment, or the sender's password. */
  passkeyAssertion?: string;
  password?: string;
  /** Sent from the wallet drawn inside another site's page (the extension's wallet on X): always needs a passkey, and only a passkey. */
  onAnotherSite?: boolean;
  /**
   * The account the sender meant, when it's known by ID (a reply on X names the author it answers). The
   * handle is looked up again before paying, and must still be that account.
   */
  expectedAccountId?: string;
  /** Enforces the tighter dedicated per-post X reply limit (when set) inside the sender lock. */
  enforceXReplyLimit?: boolean;
  /** Server-side verified bot sends: override the approval-free cap with the bot's own approval threshold. */
  approvalThresholdOverride?: bigint;
  /**
   * A 2FA step-up challenge this request already completed (the consumed token's method, derived
   * server-side from `/api/auth/2fa/verify/*`): counts as the approval so a 2FA user verifies once.
   * Inside another site's frame only the action-bound passkey assertion approves.
   */
  verifiedMfaMethod?: "passkey" | "totp" | "pin" | "password";
  /** Optional Arc network gas recovery in USDC units when sender exceeds the 50/day free Arc cap (0% Fazer fee). */
  extraGasFeeUnits?: bigint;
  /**
   * The exact Fazer platform fee already quoted to the user, in `totalUnits`' asset units (it is
   * part of `totalUnits`: the recipient gets `totalUnits - fee`). Absent means
   * `fazerFee(totalUnits, mode)`, the mode-aware rate applied to the total.
   */
  platformFeeUnits?: bigint;
  /**
   * A non-USDC asset to hold in the multi-asset escrow (mainnet only): native ETH (zero token
   * address) or a live B20 tokenized stock. `totalUnits`/`feeUnits` are then in this token's base
   * units. Absent means the USDC path, unchanged.
   */
  asset?: { symbol: string; tokenAddress: Address; decimals: number };
  /**
   * The USDC value of `totalUnits` for the daily-limit/step-up envelope, in USDC base units.
   * Required when `asset` is set; ignored for USDC sends.
   */
  spendEnvelopeUnits?: bigint;
}

export type SendFailure =
  | "non_positive_amount"
  | "idempotency_conflict"
  | "handle_not_found"
  | "lookup_unavailable"
  | "no_wallet"
  | "self_payment"
  | "chain_unavailable"
  | "insufficient_balance"
  | "over_daily_limit"
  | ApprovalFailure["reason"]
  | "reply_claim_on_x_only"
  | "reply_claim_min_amount"
  | "recipient_changed"
  | "username_payment_rules"
  | "claim_password_conflict"
  | "escrow_options_not_applicable"
  | "asset_not_supported"
  | "asset_transfer_paused"
  | "secondary_stock_direct_only"
  | "escrow_token_not_allowed"
  | "escrow_token_check_failed"
  | "outbound_cooldown";

/** Why a payment was refused. An approval that didn't happen says more: a wrong password's tries left, or until when it's locked. */
export type SendRefusal =
  | { ok: false; reason: "outbound_cooldown"; cooldownUntil: Date }
  | { ok: false; reason: Exclude<SendFailure, ApprovalFailure["reason"] | "outbound_cooldown"> }
  | ({ ok: false } & ApprovalFailure);

export type SendResult = { ok: true; payment: PaymentRow; created: boolean } | SendRefusal;

/** The advisory lock that serialises one sender's sends. */
export const sendLockKey = (senderId: string) => `dots-send:${senderId}`;

// X payments keep the format from before other platforms, so a retry across a deploy still matches.
// A different asset is a different payment: a replay swapping the asset conflicts, never double-pays.
const fingerprint = (input: SendInput) => {
  const base = `${input.platform === "x" ? "" : `${input.platform}:`}${input.handle.toLowerCase()}|${input.totalUnits}|${input.refundDays}|${input.replyClaim}`;
  const extras = `${input.asset ? `|asset:${input.asset.symbol.toUpperCase()}` : ""}${!input.claimPassword && !input.claimPasswordHash && !input.isPrivate ? "" : `|pwd:${Boolean(input.claimPassword || input.claimPasswordHash)}|priv:${Boolean(input.isPrivate)}`}`;
  return `${base}${extras}`;
};

export function circleKeys(paymentId: string): CircleKeys {
  return {
    approve: deterministicUuid(`dots-pay:payment:v1:${paymentId}:approve`),
    transfer: deterministicUuid(`dots-pay:payment:v1:${paymentId}:transfer`),
  };
}

export { claimToken } from "./escrow";


async function existingPayment(db: Database, senderId: string, idempotencyKey: string, print: string, inputMode: unknown = "mainnet"): Promise<SendResult | null> {
  const mode = parseNetworkMode(inputMode);
  const [row] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.senderUserId, senderId), eq(payments.networkMode, mode), eq(payments.idempotencyKey, idempotencyKey)));
  if (!row) return null;
  return row.requestFingerprint === print ? { ok: true, payment: row, created: false } : { ok: false, reason: "idempotency_conflict" };
}

/**
 * Whether a resolved recipient is a Telegram @username that isn't on Fazer yet, which alone carries the
 * anti-squatting rules. Telegram's pseudo ID range [2^62, 2^63) overlaps other platforms' account IDs (a
 * Google email ID is any 63-bit number), so the ID shape only counts on Telegram itself.
 */
export function isUsernameBoundRecipient(platform: Platform, user: { usernameBound?: boolean }, accountId: string): boolean {
  return platform === "telegram" && (user.usernameBound === true || isTelegramUsernameAccountId(accountId));
}

/**
 * Reply-claim codes stay inside the live `^[0-9]{7,8}$` CHECK constraint while splitting the
 * 8-digit space by network: Mainnet draws 10,000,000-89,999,999 and Testnet 90,000,000-99,999,999,
 * so the `(network_mode, claim_code)` unique index can never collide across modes.
 */
export function generateClaimCode(networkMode: NetworkMode): string {
  return networkMode === "mainnet"
    ? String(randomInt(10_000_000, 90_000_000))
    : String(randomInt(90_000_000, 100_000_000));
}

export async function createPayment(db: Database, deps: PaymentDeps, input: SendInput): Promise<SendResult> {
  const mode = parseNetworkMode(input.networkMode);
  const now = deps.now?.() ?? new Date();
  if (input.totalUnits <= 0n) return { ok: false, reason: "non_positive_amount" };
  const print = fingerprint(input);

  // Non-USDC assets on Base mainnet: native ETH (zero token address) or any live positive-supply
  // B20 tokenized stock resolved from the stored catalog - all 246 of them, never the 12 legacy
  // seeds. Anything else (testnet, an unlisted or addressless symbol, a tampered contract or
  // decimals) fails closed. The escrow itself only enters the picture AFTER recipient linkage is
  // known, because direct wallet deliveries never touch it.
  let asset: { symbol: string; tokenAddress: Address; decimals: number } | undefined;
  let assetIsPrimary = false;
  if (input.asset) {
    const symbol = input.asset.symbol.trim().toUpperCase();
    const entry = symbol === "ETH" ? null : catalogEntryFor(symbol);
    const expected: { tokenAddress: Address; decimals: number } | null =
      symbol === "ETH"
        ? { tokenAddress: "0x0000000000000000000000000000000000000000" as Address, decimals: 18 }
        : entry
          ? { tokenAddress: entry.contractAddress as Address, decimals: entry.decimals }
          : null;
    const matches = expected && expected.tokenAddress.toLowerCase() === input.asset.tokenAddress.toLowerCase() && expected.decimals === input.asset.decimals;
    if (mode !== "mainnet" || !expected || !matches || input.spendEnvelopeUnits === undefined) {
      return { ok: false, reason: "asset_not_supported" };
    }
    // Issuer pause enforcement covers every live B20 token on every route: a paused asset never
    // moves, escrow or direct. The shared feed is single-flight with a snapshot fallback, so a
    // Coinbase outage degrades to the last synced state rather than blocking money movement.
    if (entry) {
      const pauseLookup = deps.livePausedEntry ?? ((sym: string) => liveTransferPausedEntry(sym));
      const pausedEntry = await pauseLookup(entry.symbol).catch(() => null);
      if (pausedEntry) return { ok: false, reason: "asset_transfer_paused" };
    }
    // Primary status drives the routing policy: primaries (and ETH, which routes like one) may
    // escrow when the onchain owner allowlist permits; every other positive-supply B20 stock is
    // strictly direct-only.
    assetIsPrimary = symbol === "ETH" || entry?.defaultEnabled === true;
    asset = { symbol, tokenAddress: expected.tokenAddress, decimals: expected.decimals };
  }

  const replay = await existingPayment(db, input.senderId, input.idempotencyKey, print, mode);
  if (replay) return replay;

  // The deposit fee is capped on-chain at 1% of the total, so refuse a platform fee it would reject.
  const platformFeeUnits = input.platformFeeUnits ?? fazerFee(input.totalUnits, mode);
  if (mode === "mainnet" && !feeWithinContractCap(input.totalUnits, platformFeeUnits)) {
    return { ok: false, reason: "non_positive_amount" };
  }

  // Claim by reply reads replies on X, so it exists only for X recipients, and never on password/private payments.
  if (input.replyClaim && (!PLATFORM_INFO[input.platform].replyClaims || input.claimPassword || input.claimPasswordHash || input.isPrivate)) {
    return { ok: false, reason: "reply_claim_on_x_only" };
  }
  // Reply claiming polls X search, which bills per read: dust-size escrows never opt in.
  if (input.replyClaim) {
    const usdUnits = input.spendEnvelopeUnits ?? (input.asset ? null : input.totalUnits);
    if (usdUnits === null || usdUnits < REPLY_CLAIM_MIN_USD_UNITS) return { ok: false, reason: "reply_claim_min_amount" };
  }
  // A caller gives either a plaintext claim password or its hash, never both. Platform-neutral on purpose:
  // it is not the Telegram @username rule and must not read like it.
  if (input.claimPassword && input.claimPasswordHash) return { ok: false, reason: "claim_password_conflict" };

  // Hash optional claim password outside the DB transaction so slow scrypt never holds the sender's advisory lock.
  const claimPasswordHash = input.claimPassword ? await hashPassword(input.claimPassword) : (input.claimPasswordHash ?? null);
  const isPrivate = Boolean(input.isPrivate);
  const mustEscrow = Boolean(claimPasswordHash) || isPrivate;

  // The ID the money goes to is read from the recipient's platform now, never from the preview cache.
  const resolved = await deps.lookup(input.platform, input.handle, { fresh: true });
  if (!resolved.ok) return { ok: false, reason: resolved.reason === "not_found" ? "handle_not_found" : "lookup_unavailable" };
  const recipientAccountId = resolved.user.userId;
  if (input.expectedAccountId !== undefined && recipientAccountId !== input.expectedAccountId) return { ok: false, reason: "recipient_changed" };

  // Linkage is resolved before either recipient rule below: the anti-squatting rules exist to
  // protect money sitting in escrow, so they only bind a recipient the payment would escrow to.
  const recipient = await findDotsRecipient(db, input.platform, recipientAccountId);

  // A payment bound to an unlinked Telegram @username must follow the anti-squatting rules so the
  // sender's money can't sit in a public, passwordless, long-lived escrow to a name that can change hands.
  if (!recipient && isUsernameBoundRecipient(input.platform, resolved.user, recipientAccountId)) {
    if (!claimPasswordHash || !isPrivate || input.refundDays !== 1 || input.replyClaim) {
      return { ok: false, reason: "username_payment_rules" };
    }
  }

  const [wallet] = await db.select().from(wallets).where(and(eq(wallets.userId, input.senderId), eq(wallets.networkMode, mode)));
  if (!wallet) return { ok: false, reason: "no_wallet" };

  const settings = await getSettings(db, input.senderId);
  // The sender has a wallet, so their own linked X account resolves to themselves here.
  if (recipient?.userId === input.senderId) return { ok: false, reason: "self_payment" };

  // A linked recipient is paid directly into their wallet, so escrow-only options can never
  // apply: a password or the private flag would silently divert the payment into a manual
  // claim, and claim-by-reply or a non-default expiry would be ignored outright.
  if (
    recipient &&
    (claimPasswordHash || isPrivate || input.replyClaim || input.refundDays !== DEFAULT_REFUND_DAYS)
  ) {
    return { ok: false, reason: "escrow_options_not_applicable" };
  }

  // Route-aware asset policy (Phase 2 locked decision):
  // - Direct deliveries (linked recipient, no escrow-diverting flags) bypass the escrow entirely,
  //   so all 246 live B20 stocks move without any onchain allowlist involvement.
  // - Anything that WOULD escrow (unlinked handle, or flags that force the manual-claim path) is
  //   restricted: secondary stocks are strictly direct-only, and primaries deposit only when the
  //   escrow's owner allowlist already covers them - a deposit the contract would revert is
  //   refused here instead of dying onchain.
  if (asset && !(recipient && !mustEscrow)) {
    if (!isMultiEscrow(deps.escrow)) {
      return { ok: false, reason: "asset_not_supported" };
    }
    if (!assetIsPrimary) {
      return { ok: false, reason: "secondary_stock_direct_only" };
    }
    const allowlistRead = deps.escrowTokenAllowed ?? escrowTokenAllowedOnchain;
    let allowed: boolean;
    try {
      allowed = await allowlistRead(deps.escrow, asset.tokenAddress);
    } catch {
      return { ok: false, reason: "escrow_token_check_failed" };
    }
    if (!allowed) return { ok: false, reason: "escrow_token_not_allowed" };
  }

  let balance: bigint;
  try {
    balance = asset
      ? await (deps.balanceOfAsset?.(wallet.address as Address, asset.tokenAddress) ?? Promise.reject(new Error("asset balance not supported")))
      : await deps.balanceOf(wallet.address as Address);
  } catch {
    return { ok: false, reason: "chain_unavailable" };
  }

  const sendResult = await db.transaction(async (tx): Promise<SendResult> => {
    // One send at a time per sender, so concurrent requests cannot together pass the limit or balance.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${sendLockKey(input.senderId)}))`);

    const raced = await existingPayment(tx, input.senderId, input.idempotencyKey, print, mode);
    if (raced) return raced;

    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const dayUtc = now.toISOString().slice(0, 10);
    const [[{ spent, inFlight }], [outboundRow]] = await Promise.all([
      tx
        .select({
          // The 24h envelope is USDC-denominated, so only USDC rows count here; other assets reserve their USDC
          // value in daily_spend. In-flight money is compared with the balance of the SAME asset.
          spent: sql<string>`coalesce(sum(${payments.amountUnits}) filter (where ${payments.createdAt} > ${dayAgo} and ${payments.status} <> 'failed' and ${isUsdcPaymentSql(mode)}), 0)::text`,
          inFlight: sql<string>`coalesce(sum(${payments.amountUnits}) filter (where ${payments.status} = 'pending' and ${payments.tokenAddress} = ${(asset ? asset.tokenAddress : usdcAddressForMode(mode)).toLowerCase()}), 0)::text`,
        })
        .from(payments)
        // Swap receipts (`buyToken` set) reserve their USDC envelope in daily_spend when limits
        // apply, so counting the row again here double-charged every USDC sell against the
        // unified daily limit.
        .where(and(eq(payments.senderUserId, input.senderId), eq(payments.networkMode, mode), isNull(payments.buyToken))),
      tx
        .select({ spentUnits: dailySpend.spentUnits })
        .from(dailySpend)
        .where(and(eq(dailySpend.userId, input.senderId), eq(dailySpend.networkMode, mode), eq(dailySpend.dayUtc, dayUtc))),
    ]);

    // 24-hour outbound cooldown after a Payment PIN reset blocks all Tier 2 social sends.
    const cooldownUntil = await getActiveOutboundCooldown(tx as unknown as Database, input.senderId, now);
    if (cooldownUntil) return { ok: false, reason: "outbound_cooldown", cooldownUntil };

    // Money still in flight has not left the wallet on-chain yet, so it is counted against the balance.
    if (balance - BigInt(inFlight) < input.totalUnits) return { ok: false, reason: "insufficient_balance" };

    // Every payment a person initiates authenticates, whatever the amount (0 threshold). The only
    // approval-free sends are verified agents inside their own cap: the X replies limit or the bot's
    // server-side threshold override.
    const effectiveThreshold =
      input.approvalThresholdOverride !== undefined
        ? input.approvalThresholdOverride
        : input.enforceXReplyLimit
          ? getEffectiveSocialLimit(settings, "x")
          : 0n;

    const auth = await authorizeSpend(tx, {
      userId: input.senderId,
      policy: { dailyLimit: settings.dailyLimit, passkeyThreshold: effectiveThreshold },
      // The daily envelope is USDC-denominated: an asset send counts its USDC value, while the
      // approval still binds the exact typed amount and symbol.
      amountUnits: asset ? input.spendEnvelopeUnits! : input.totalUnits,
      spentToday: BigInt(spent) + (outboundRow?.spentUnits ?? 0n),
      platform: input.platform,
      handle: input.handle,
      idempotencyKey: input.idempotencyKey,
      actionAmountUnits: input.totalUnits,
      actionToken: asset?.symbol,
      networkMode: mode,
      approval: {
        passkeyAssertion: input.passkeyAssertion,
        password: input.password,
        verifiedMfaMethod: input.verifiedMfaMethod,
      },
      alwaysPasskey: input.onAnotherSite === true,
      rp: deps.rp,
    });
    if (!auth.ok) return auth;

    const id = randomUUID();

    // Unlinked social escrow deposits carry the configurable claim fee: it is deducted from what
    // the recipient receives, the escrow sends it to treasury on claim and returns it to the sender
    // on refund. Pre-linked direct wallet deliveries never pay it, and it is only added while the
    // total fee still fits the contract's MAX_FEE_BPS cap.
    const baseFeeUnits = platformFeeUnits + (input.extraGasFeeUnits ?? 0n);
    const claimFeeUnits =
      !recipient && mode === "mainnet"
        ? computeClaimFee(input.totalUnits - platformFeeUnits, mode, "base").feeUnits
        : 0n;
    const totalFeeUnits =
      baseFeeUnits +
      (claimFeeUnits > 0n && feeWithinContractCap(input.totalUnits, baseFeeUnits + claimFeeUnits) ? claimFeeUnits : 0n);

    const common = {
      id,
      senderUserId: input.senderId,
      networkMode: mode,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: print,
      recipientPlatform: input.platform,
      recipientAccountId,
      recipientHandle: resolved.user.handle,
      status: "pending" as const,
      tokenAddress: (asset ? asset.tokenAddress : usdcAddressForMode(mode)).toLowerCase(),
      tokenSymbol: asset ? asset.symbol : "USDC",
      tokenDecimals: asset ? asset.decimals : 6,
      amountUnits: input.totalUnits,
      feeUnits: totalFeeUnits,
      // Locked-in claim fee (0 when the contract cap forced it out or it does not apply), so claim
      // surfaces always show the rate the deposit actually carries, never today's env.
      claimFeeUnits: totalFeeUnits - baseFeeUnits,
      createdAt: now,
    };

    let row: PaymentRow;
    if (recipient && !mustEscrow) {
      [row] = await tx.insert(payments).values({ ...common, route: "direct", recipientUserId: recipient.userId }).returning();
    } else {
      const salt = `0x${randomBytes(32).toString("hex")}` as Hex;
      const claimTokenHash = sha256(claimToken(id, deps.claimSecret));
      const expiresAt = new Date(now.getTime() + Number(refundDelaySeconds(input.refundDays)) * 1000);
      let inserted: PaymentRow | undefined;
      for (let attempt = 0; attempt < 8; attempt++) {
        const claimCode = generateClaimCode(mode);
        try {
          [inserted] = await tx
            .insert(payments)
            .values({
              ...common,
              route: "escrow",
              escrowSalt: salt,
              escrowRecipientKey: recipientKey(input.platform, recipientAccountId, salt),
              escrowAddress: deps.escrow.toLowerCase(),
              refundDays: input.refundDays,
              replyClaim: mustEscrow ? false : input.replyClaim,
              claimCode,
              claimPasswordHash,
              isPrivate,
              // Provisional: tracking replaces it with the deposit's refundAt once the deposit is mined.
              expiresAt,
              claimTokenHash,
            })
            .returning();
          break;
        } catch (err) {
          const code = (err as { code?: string; constraint?: string })?.code;
          const constraint = (err as { constraint?: string })?.constraint;
          if (code === "23505" && constraint === "payments_mode_claim_code_uidx" && attempt < 7) {
            continue;
          }
          throw err;
        }
      }
      if (!inserted) throw new Error("Failed to allocate unique claim code");
      row = inserted;
    }
    if (asset && input.spendEnvelopeUnits) {
      await tx
        .insert(dailySpend)
        .values({ userId: input.senderId, networkMode: mode, dayUtc, spentUnits: input.spendEnvelopeUnits })
        .onConflictDoUpdate({
          target: [dailySpend.userId, dailySpend.networkMode, dailySpend.dayUtc],
          set: { spentUnits: sql`${dailySpend.spentUnits} + ${input.spendEnvelopeUnits}`, updatedAt: now },
        });
    }
    return { ok: true, payment: row, created: true };
  });

  // A new X escrow changes the recipient's public pending list: drop the cached profile answer.
  if (sendResult.ok && sendResult.created && input.platform === "x" && sendResult.payment.route === "escrow") {
    invalidateXProfilePublicCacheSafe({
      networkMode: mode,
      handle: resolved.user.handle,
      xUserId: recipientAccountId,
    });
  }
  return sendResult;
}

/** How long one worker may hold a payment while submitting it before another may retry. */
const PROCESSING_LEASE_MS = 3 * 60 * 1000;

/**
 * After this many failed submissions the payment is marked failed, so a payment Circle keeps rejecting
 * stops counting against the sender's balance and daily limit. Retries reuse the same idempotency keys,
 * so a submission Circle did accept comes back as success, not as another failure.
 */
export const MAX_SUBMIT_ATTEMPTS = 5;

/**
 * Submission errors a retry can never fix: the state they describe (a missing wallet row, an escrow
 * deployment that predates intent-bound authorizations) does not change on its own. Retrying them for
 * days only leaves the sender staring at a spinner, so they fail the payment on the first attempt.
 * Matched structurally so this module never imports the chains that throw them.
 */
export function isPermanentSubmitError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "IntentBindingUnverifiedError") return true;
  return error.message === "Sender has no wallet" || error.message === "Recipient has no wallet";
}

/**
 * Submit a recorded payment to Circle. Safe to call any number of times and concurrently: one worker
 * takes a short lease, a submitted payment is never submitted again, and the Circle idempotency keys
 * come from the payment ID. On failure the payment stays pending with the error, for a later retry.
 */
export async function processPayment(db: Database, paymentId: string, rail: PaymentRail, now: Date = new Date()): Promise<void> {
  const [leased] = await db
    .update(payments)
    .set({ processingUntil: new Date(now.getTime() + PROCESSING_LEASE_MS) })
    .where(
      and(
        eq(payments.id, paymentId),
        eq(payments.status, "pending"),
        isNull(payments.circleTxId),
        or(isNull(payments.processingUntil), lt(payments.processingUntil, now)),
      ),
    )
    .returning();
  if (!leased) return;

  try {
    const [wallet] = await db.select().from(wallets).where(and(eq(wallets.userId, leased.senderUserId), eq(wallets.networkMode, leased.networkMode)));
    if (!wallet) throw new Error("Sender has no wallet");
    const keys = circleKeys(leased.id);

    let circleTxId: string;
    if (leased.route === "direct") {
      const [to] = await db.select().from(wallets).where(and(eq(wallets.userId, leased.recipientUserId!), eq(wallets.networkMode, leased.networkMode)));
      if (!to) throw new Error("Recipient has no wallet");
      circleTxId = await rail.pay({
        walletId: wallet.circleWalletId,
        to: to.address as Address,
        totalUnits: leased.amountUnits,
        feeUnits: leased.feeUnits,
        idempotencyKeys: keys,
        networkMode: leased.networkMode,
        tokenAddress: leased.tokenAddress as Address,
      });
    } else {
      circleTxId = await rail.deposit({
        walletId: wallet.circleWalletId,
        totalUnits: leased.amountUnits,
        feeUnits: leased.feeUnits,
        // The escrow recorded with the payment, so it is the one the deposit is tracked, claimed and refunded in.
        escrow: leased.escrowAddress as Address,
        recipient: leased.escrowRecipientKey as Hex,
        refundDelay: refundDelaySeconds(leased.refundDays!),
        idempotencyKeys: keys,
        networkMode: leased.networkMode,
        tokenAddress: leased.tokenAddress as Address,
      });
    }
    await db.update(payments).set({ circleTxId, processingUntil: null, failureReason: null }).where(eq(payments.id, leased.id));
  } catch (error) {
    const attempts = leased.submitAttempts + 1;
    const permanent = isPermanentSubmitError(error);
    const message = error instanceof Error ? error.message.slice(0, 500) : "Unknown error";
    // Submission failures were previously only written to the row, invisible to error tracking;
    // logging them is what makes a broken pipeline (bad deployment, Circle outage) surface in minutes.
    log.error("payment submission failed", { paymentId: leased.id, attempt: attempts, permanent, error: message });
    await db
      .update(payments)
      .set({
        processingUntil: null,
        submitAttempts: attempts,
        failureReason: message,
        ...(attempts >= MAX_SUBMIT_ATTEMPTS || permanent ? { status: "failed" as const } : {}),
      })
      .where(eq(payments.id, leased.id));
  }
}

/** Payments that were recorded but not yet submitted, for the retry worker (#14). */
export async function unsubmittedPayments(db: Database, now: Date = new Date(), inputMode?: NetworkMode) {
  const mode = inputMode ? parseNetworkMode(inputMode) : null;
  return db
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(
        eq(payments.status, "pending"),
        ...(mode ? [eq(payments.networkMode, mode)] : []),
        isNull(payments.circleTxId),
        or(isNull(payments.processingUntil), lt(payments.processingUntil, now)),
      ),
    )
    .limit(50);
}

/**
 * A payment as one user sees it; `senderX` is the sender's linked X account, for received payments, and
 * `claimedByViewer` says the money was claimed into this user's own wallet.
 */
export type VisiblePayment = PaymentRow & {
  senderX?: { handle: string; xUserId: string } | null;
  /** The sender's Fazer profile, for showing who a received payment came from. */
  senderProfile?: { username: string; avatarUrl: string | null } | null;
  claimedByViewer?: boolean;
};

/**
 * Non-USDC assets (native ETH: 18 decimals, B20 stocks: 8) are stored in their own base units, so
 * history renders them in native decimals, floored to the 6-place display precision the payment
 * contract allows. Dust below that precision shows as the smallest displayable amount, never 0.
 */
export function displayAssetAmount(units: bigint, decimals: number): string {
  return displayDecimalAmount(formatUnits(units, decimals));
}

function displayDecimalAmount(value: string): string {
  const [whole = "0", frac = ""] = value.replace(/^-/, "").split(".");
  // Asset-native precision, trailing zeros dropped only: a 6-decimal cap misstated ETH (18) and
  // stock (8) amounts - 0.00000902 ETH showed as 0.000009, which is not what moved.
  const trimmed = frac.slice(0, 18).replace(/0+$/, "");
  const out = `${BigInt(whole || "0").toString()}${trimmed ? `.${trimmed}` : ""}`;
  return /[1-9]/.test(out) ? out : "0.000001";
}

/** The API view of a payment for its sender or its recipient. */
export function toPaymentResponse(row: VisiblePayment, view: { viewerId: string; site: string; claimSecret: string }): Payment {
  const sent = view.viewerId === row.senderUserId;
  if (!sent && view.viewerId !== row.recipientUserId && !row.claimedByViewer) throw new Error("This user can't see this payment");
  const nonUsdc = row.tokenSymbol !== "USDC";
  const common = {
    id: row.id,
    direction: sent ? ("sent" as const) : ("received" as const),
    amount: nonUsdc ? displayAssetAmount(row.amountUnits, row.tokenDecimals) : formatUsdc(row.amountUnits),
    ...(nonUsdc ? { token: row.tokenSymbol } : {}),
    fee: nonUsdc ? displayAssetAmount(row.feeUnits, row.tokenDecimals) : formatUsdc(row.feeUnits),
    counterparty: sent
      ? { platform: row.recipientPlatform, handle: row.recipientHandle, accountId: row.recipientAccountId }
      : row.senderX
        ? { platform: "x" as const, handle: row.senderX.handle, accountId: row.senderX.xUserId }
        : null,
    // A received payment came from a Fazer user, their @username and avatar, not a social guess.
    peer:
      sent || !row.senderProfile
        ? null
        : {
            username: row.senderProfile.username,
            avatarUrl: row.senderProfile.avatarUrl ?? defaultPetAvatarFor(row.senderProfile.username),
          },
    createdAt: row.createdAt.toISOString(),
    txHash: row.txHash,
  };
  if (row.route === "direct" && sent && row.buyToken && row.buyAmount) {
    return {
      ...common,
      route: "swap",
      direction: "sent",
      token: row.tokenSymbol,
      status: row.status as "pending" | "completed" | "failed",
      chain: "base",
      buyToken: row.buyToken,
      buyAmount: displayDecimalAmount(row.buyAmount),
      counterparty: null,
      peer: null,
    };
  }
  if (row.route === "direct") {
    return { ...common, route: "direct", status: row.status as "pending" | "completed" | "failed", claimUrl: null, expiresAt: null };
  }
  const claimUrl = sent ? new URL(`/claim/${claimToken(row.id, view.claimSecret)}`, view.site).toString() : null;
  const telegramRecipient = row.recipientPlatform === "telegram";
  return {
    ...common,
    route: "escrow",
    status: row.status as "pending" | "held" | "claimed" | "refunded" | "failed",
    claimUrl,
    expiresAt: row.expiresAt!.toISOString(),
    ...(telegramRecipient ? { recipientDmStatus: row.recipientDmStatus } : {}),
    // The bot couldn't DM the recipient: the sender gets a 1-tap share link to send them the claim URL.
    ...(sent && telegramRecipient && claimUrl && row.recipientDmStatus !== "delivered"
      ? { telegramShareUrl: telegramShareUrl(claimUrl, row.senderProfile?.username ?? "someone", row.amountUnits - row.feeUnits, { symbol: (row.tokenSymbol ?? "USDC").toUpperCase(), decimals: row.tokenDecimals ?? 6 }) }
      : {}),
    ...(row.replyClaim ? { replyClaim: true } : {}),
    ...(row.claimCode ? { claimCode: row.claimCode } : {}),
    ...(row.claimPasswordHash ? { requiresPassword: true } : {}),
    ...(row.isPrivate ? { isPrivate: true } : {}),
    ...(row.claimTxHash ? { claimTxHash: row.claimTxHash } : {}),
    ...(row.claimChain ? { claimChain: row.claimChain } : {}),
    ...(row.claimBridgeTxHash ? { claimBridgeTxHash: row.claimBridgeTxHash } : {}),
  };
}

const senderX = alias(identities, "sender_x");
const senderProfile = alias(profiles, "sender_profile");

/**
 * An escrowed payment claimed into this user's own Fazer wallet. It counts once the claim has landed:
 * until then the money isn't theirs yet, and a claim that lapses is cleared.
 */
const claimedInto = (userId: string, mode: NetworkMode) =>
  sql`(${payments.status} = 'claimed' and ${payments.networkMode} = ${mode} and ${payments.claimedTo} in (select ${wallets.address} from ${wallets} where ${wallets.userId} = ${userId} and ${wallets.networkMode} = ${mode}))`;

/** What a user sees: payments they sent, payments made to them directly, and payments claimed into their wallet. */
const visibleTo = (userId: string, mode: NetworkMode) => and(eq(payments.networkMode, mode), or(eq(payments.senderUserId, userId), eq(payments.recipientUserId, userId), claimedInto(userId, mode)));

function visibleQuery(db: Database, userId: string, mode: NetworkMode = "mainnet") {
  return db
    .select({
      payment: payments,
      handle: senderX.username,
      xUserId: senderX.accountId,
      profileUsername: senderProfile.username,
      profileAvatarUrl: senderProfile.avatarUrl,
      claimedByViewer: sql<boolean>`coalesce(${claimedInto(userId, mode)}, false)`,
    })
    .from(payments)
    .leftJoin(senderX, and(eq(senderX.userId, payments.senderUserId), eq(senderX.platform, "x"), isNull(senderX.unlinkedAt)))
    .leftJoin(senderProfile, eq(senderProfile.userId, payments.senderUserId));
}

const withSender = (r: {
  payment: PaymentRow;
  handle: string | null;
  xUserId: string | null;
  profileUsername: string | null;
  profileAvatarUrl: string | null;
  claimedByViewer: boolean;
}): VisiblePayment => ({
  ...r.payment,
  senderX: r.handle && r.xUserId ? { handle: r.handle, xUserId: r.xUserId } : null,
  senderProfile: r.profileUsername ? { username: r.profileUsername, avatarUrl: r.profileAvatarUrl } : null,
  claimedByViewer: r.claimedByViewer,
});

/** Payments this user sent, received directly, or claimed into their wallet, newest first. */
export async function visiblePayments(db: Database, userId: string, limit = 50, inputMode?: NetworkMode): Promise<VisiblePayment[]> {
  const mode = parseNetworkMode(inputMode);
  const rows = await visibleQuery(db, userId, mode).where(visibleTo(userId, mode)).orderBy(desc(payments.createdAt)).limit(limit);
  return rows.map(withSender);
}

/** One payment, only if this user sent it, received it directly, or claimed it into their wallet. */
export async function visiblePayment(db: Database, userId: string, paymentId: string, inputMode?: NetworkMode): Promise<VisiblePayment | null> {
  const mode = parseNetworkMode(inputMode);
  if (!isUuid(paymentId)) return null;
  const [row] = await visibleQuery(db, userId, mode).where(and(eq(payments.id, paymentId), visibleTo(userId, mode)));
  return row ? withSender(row) : null;
}

/**
 * The newest payment to one of this user's linked accounts that went straight into their wallet, for the
 * Claim page: with nothing waiting there, it says where payments to that account went. Null if none has.
 */
export async function lastDirectPayment(db: Database, userId: string, account: { platform: Platform; accountId: string }, inputMode?: NetworkMode) {
  const mode = parseNetworkMode(inputMode);
  const [row] = await db
    .select({ amountUnits: payments.amountUnits, feeUnits: payments.feeUnits, createdAt: payments.createdAt })
    .from(payments)
    .where(
      and(
        eq(payments.networkMode, mode),
        eq(payments.route, "direct"),
        eq(payments.status, "completed"),
        eq(payments.recipientUserId, userId),
        eq(payments.recipientPlatform, account.platform),
        eq(payments.recipientAccountId, account.accountId),
      ),
    )
    .orderBy(desc(payments.createdAt))
    .limit(1);
  return row ?? null;
}

// --- Payment history: payments + Fazer-ID transfers, one paginated list -------------------------------------

export type FazerTransferRow = typeof fazerTransfers.$inferSelect;

/** A Fazer transfer with both sides' profiles joined, so the viewer sees the other user's @username. */
export type VisibleTransfer = FazerTransferRow & {
  senderProfile: { username: string; avatarUrl: string | null } | null;
  recipientProfile: { username: string; avatarUrl: string | null } | null;
};

/** The API view of a Fazer-ID transfer: the other side is a Fazer profile only, never an address. */
export function toTransferResponse(row: VisibleTransfer, viewerId: string): Payment {
  const sent = viewerId === row.senderUserId;
  if (!sent && viewerId !== row.recipientUserId) throw new Error("This user can't see this transfer");
  const other = sent ? row.recipientProfile : row.senderProfile;
  const username = other?.username ?? row.recipientUsername;
  const nonUsdc = row.tokenSymbol !== "USDC";
  return {
    id: row.id,
    route: "fazer",
    direction: sent ? "sent" : "received",
    amount: nonUsdc ? displayAssetAmount(row.amountUnits, row.tokenDecimals) : formatUsdc(row.amountUnits),
    ...(nonUsdc ? { token: row.tokenSymbol } : {}),
    fee: "0",
    status: row.status,
    chain: row.chain,
    counterparty: null,
    peer: { username, avatarUrl: other?.avatarUrl ?? defaultPetAvatarFor(username) },
    createdAt: row.createdAt.toISOString(),
    txHash: row.txHash,
  };
}

/** A send to a plain wallet address (crypto_transfers): the viewer's own send, so the address is theirs. */
export function toWalletResponse(row: CryptoTransferRow): Payment {
  const nonUsdc = row.tokenSymbol !== "USDC";
  return {
    id: row.id,
    route: "wallet",
    direction: "sent",
    amount: nonUsdc ? displayAssetAmount(row.amountUnits, row.tokenDecimals) : formatUsdc(row.amountUnits),
    ...(nonUsdc ? { token: row.tokenSymbol } : {}),
    fee: "0",
    status: row.status,
    chain: row.chain,
    to: row.toAddress,
    counterparty: null,
    peer: null,
    createdAt: row.createdAt.toISOString(),
    txHash: row.txHash,
  };
}

export interface PagedHistory {
  items: Array<
    | { kind: "payment"; row: VisiblePayment }
    | { kind: "transfer"; row: VisibleTransfer }
    | { kind: "wallet"; row: CryptoTransferRow }
  >;
  total: number;
}

/**
 * One ordered history across the payments, fazer_transfers and crypto_transfers tables: an id-page
 * UNION ALL query (created_at desc, id desc, LIMIT/OFFSET) picks the page, then the full rows load.
 */
export async function pagedHistory(db: Database, userId: string, page: number, pageSize: number, inputMode?: NetworkMode, assetFilter?: AssetFilter): Promise<PagedHistory> {
  const mode = parseNetworkMode(inputMode);

  // Optional asset scoping: one parameterized predicate per table, AND-ed into the same
  // visibility clauses the union and the count share, so a scoped page and its total agree.
  let paymentsAsset = sql`true`;
  let transfersAsset = sql`true`;
  let walletAsset = sql`true`;
  if (assetFilter) {
    const hasVariants = assetFilter.symbolVariants.length > 0;
    const variantList = hasVariants ? sql.join(assetFilter.symbolVariants.map((v) => sql`${v}`), sql`, `) : sql``;
    paymentsAsset = sql`(
      ${hasVariants ? sql`(upper(${payments.tokenSymbol}) in (${variantList}) or upper(coalesce(${payments.buyToken}, '')) in (${variantList}))` : sql`false`}
      or ${assetFilter.contractAddress ? sql`lower(${payments.tokenAddress}) = ${assetFilter.contractAddress}` : sql`false`}
    )`;
    transfersAsset = hasVariants ? sql`upper(${fazerTransfers.tokenSymbol}) in (${variantList})` : sql`false`;
    walletAsset = hasVariants ? sql`upper(${cryptoTransfers.tokenSymbol}) in (${variantList})` : sql`false`;
  }

  const visible = sql`(
    ${payments.senderUserId} = ${userId}
    or ${payments.recipientUserId} = ${userId}
    or (${payments.status} = 'claimed' and ${payments.claimedTo} in (select ${wallets.address} from ${wallets} where ${wallets.userId} = ${userId} and ${wallets.networkMode} = ${mode}))
  ) and ${payments.networkMode} = ${mode} and ${paymentsAsset}`;
  const transferVisible = sql`(${fazerTransfers.senderUserId} = ${userId} or ${fazerTransfers.recipientUserId} = ${userId}) and ${fazerTransfers.networkMode} = ${mode} and ${transfersAsset}`;
  const walletVisible = sql`${cryptoTransfers.userId} = ${userId} and ${cryptoTransfers.networkMode} = ${mode} and ${walletAsset}`;

  const [idPage, countRows] = await Promise.all([
    db.execute(sql`
      select kind, id from (
        select 'p' as kind, ${payments.id} as id, ${payments.createdAt} as created_at
        from ${payments} where ${visible}
        union all
        select 't' as kind, ${fazerTransfers.id} as id, ${fazerTransfers.createdAt} as created_at
        from ${fazerTransfers} where ${transferVisible}
        union all
        select 'w' as kind, ${cryptoTransfers.id} as id, ${cryptoTransfers.createdAt} as created_at
        from ${cryptoTransfers} where ${walletVisible}
      ) u
      order by created_at desc, id desc
      limit ${pageSize} offset ${(page - 1) * pageSize}
    `),
    db.execute(sql`
      select
        (select count(*) from ${payments} where ${visible})
        + (select count(*) from ${fazerTransfers} where ${transferVisible})
        + (select count(*) from ${cryptoTransfers} where ${walletVisible}) as total
    `),
  ]);

  const refs = (idPage.rows as Array<{ kind: string; id: string }>).map((r) => ({
    kind: r.kind === "t" ? ("transfer" as const) : r.kind === "w" ? ("wallet" as const) : ("payment" as const),
    id: r.id,
  }));
  const paymentIds = refs.filter((r) => r.kind === "payment").map((r) => r.id);
  const transferIds = refs.filter((r) => r.kind === "transfer").map((r) => r.id);
  const walletIds = refs.filter((r) => r.kind === "wallet").map((r) => r.id);

  const senderProf = alias(profiles, "transfer_sender_profile");
  const recipientProf = alias(profiles, "transfer_recipient_profile");
  const [paymentRows, transferRows, walletRows] = await Promise.all([
    paymentIds.length === 0
      ? Promise.resolve([] as VisiblePayment[])
      : visibleQuery(db, userId, mode)
          .where(and(inArray(payments.id, paymentIds), visibleTo(userId, mode)))
          .then((rows) => rows.map(withSender)),
    transferIds.length === 0
      ? Promise.resolve([] as VisibleTransfer[])
      : db
          .select({
            transfer: fazerTransfers,
            senderUsername: senderProf.username,
            senderAvatarUrl: senderProf.avatarUrl,
            recipientUsername: recipientProf.username,
            recipientAvatarUrl: recipientProf.avatarUrl,
          })
          .from(fazerTransfers)
          .leftJoin(senderProf, eq(senderProf.userId, fazerTransfers.senderUserId))
          .leftJoin(recipientProf, eq(recipientProf.userId, fazerTransfers.recipientUserId))
          .where(inArray(fazerTransfers.id, transferIds))
          .then((rows) =>
            rows.map((r): VisibleTransfer => ({
              ...r.transfer,
              senderProfile: r.senderUsername ? { username: r.senderUsername, avatarUrl: r.senderAvatarUrl } : null,
              recipientProfile: r.recipientUsername ? { username: r.recipientUsername, avatarUrl: r.recipientAvatarUrl } : null,
            })),
          ),
    walletIds.length === 0
      ? Promise.resolve([] as CryptoTransferRow[])
      : db.select().from(cryptoTransfers).where(inArray(cryptoTransfers.id, walletIds)),
  ]);

  const paymentById = new Map(paymentRows.map((row) => [row.id, row]));
  const transferById = new Map(transferRows.map((row) => [row.id, row]));
  const walletById = new Map(walletRows.map((row) => [row.id, row]));
  const items: PagedHistory["items"] = [];
  for (const ref of refs) {
    if (ref.kind === "payment") {
      const row = paymentById.get(ref.id);
      if (row) items.push({ kind: "payment", row });
    } else if (ref.kind === "wallet") {
      const row = walletById.get(ref.id);
      if (row) items.push({ kind: "wallet", row });
    } else {
      const row = transferById.get(ref.id);
      if (row) items.push({ kind: "transfer", row });
    }
  }
  const total = Number((countRows.rows[0] as { total: string | number } | undefined)?.total ?? 0);
  return { items, total };
}
