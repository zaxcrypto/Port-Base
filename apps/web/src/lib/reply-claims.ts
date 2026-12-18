import { and, asc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import { formatUnits, isAddress, type Address } from "viem";
import type { Database } from "@/db/client";
import { identities, indexerCursors, payments, xClaimMentions, xMentions } from "@/db/schema";
import { shortAddress } from "./address";
import { formatUsdc } from "./chain";
import { CLAIM_SAFETY_MARGIN_MS, requestClaim, type ClaimDeps } from "./claims";
import { log } from "./log";
import { claimToken } from "./payments";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { rateLimit } from "./rate-limit";
import { XRateLimitError, type XMention } from "./x-bot";

/**
 * Claim by X reply (off by default, #9). The sender switches it on for one payment. Recipients can claim:
 * 1) Directly by tagging `@usefazer [claim] [#6473874] [usdc] <0xAddress>` anywhere on X (1 poll covers all users), or
 * 2) By replying with `<0xAddress>` inside the payment thread / claim-link conversation.
 *
 * Every claim is keyed by X's numeric user ID (`authorId`), rejects edits/quotes/reposts, enforces single-address
 * discipline, and goes through the same EIP-712 claim signer + X account-age policy + relayer.
 */

export interface XPost {
  id: string;
  /** X's own record of who wrote the post: the only identity that counts. */
  authorId: string;
  text: string;
  conversationId: string;
  createdAt: string;
  /** When the author's X account was made, from X's user data; null if X didn't say. */
  authorCreatedAt: string | null;
}

export interface ReplyClaimDeps {
  networkMode?: NetworkMode;
  /** X recent search (GET /2/tweets/search/recent). */
  search(query: string): Promise<XPost[]>;
  claim: Omit<ClaimDeps, "now">;
  site: string;
  claimSecret: string;
  now?: () => Date;
}

export interface ClaimMentionDeps {
  networkMode?: NetworkMode;
  claim: Omit<ClaimDeps, "now">;
  fetchUser?: (userId: string) => Promise<{ id: string; username: string | null; createdAt: string | null } | null>;
  now?: () => Date;
}

export interface ClaimReplyDeps {
  networkMode?: NetworkMode;
  reply: (inReplyTo: string, text: string) => Promise<string>;
  now?: () => Date;
}

const CLAIM_MENTION_BATCH = 25;
const CLAIM_MENTION_DAILY_CAP = 20;
const CLAIM_REPLY_DAILY_CAP = 5;
/** Bot-wide ceiling on confirmation replies per day, env-overridable for incident tuning. */
export const CLAIM_REPLY_GLOBAL_DAILY_CAP_DEFAULT = 100;
export function claimReplyGlobalDailyCap(env: Record<string, string | undefined> = process.env): number {
  const raw = env.X_CLAIM_REPLY_GLOBAL_DAILY_CAP;
  const parsed = raw ? Number(raw) : CLAIM_REPLY_GLOBAL_DAILY_CAP_DEFAULT;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : CLAIM_REPLY_GLOBAL_DAILY_CAP_DEFAULT;
}

/** indexer_cursors rows holding the search watermark and the persisted 429 backoff. */
export const X_CLAIM_SEARCH_CURSOR_NAME = "x-claim-search:since-id";
export const X_CLAIM_BACKOFF_CURSOR_NAME = "x-claim-search:backoff-until";

export async function readCursor(db: Database, name: string): Promise<bigint> {
  const [row] = await db.select({ block: indexerCursors.block }).from(indexerCursors).where(eq(indexerCursors.name, name)).limit(1);
  return row?.block ?? 0n;
}

export async function writeCursor(db: Database, name: string, value: bigint): Promise<void> {
  await db
    .insert(indexerCursors)
    .values({ name, block: value })
    .onConflictDoUpdate({ target: indexerCursors.name, set: { block: value } });
}
const UNSUPPORTED_TICKER_RE = /\b(?:eth|weth|sol|btc|wbtc|usdt|eurc|dai|matic|pol|avax|arb|op|bnb)\b/i;

/** The one address in a reply, lowercased; null if there is none or more than one. */
export function parseReplyAddress(text: string): Address | null {
  // Exactly 40 hex digits with a boundary after, so a 64-digit transaction hash never matches.
  const found = new Set((text.match(/\b0x[0-9a-fA-F]{40}\b/g) ?? []).map((a) => a.toLowerCase()));
  if (found.size !== 1) return null;
  const [address] = found;
  return isAddress(address, { strict: false }) ? (address as Address) : null;
}

/** Extracts an optional single 7-8 digit claim code (`#6473874`). Returns `"ambiguous"` when >1 distinct codes appear. */
export function parseClaimCode(text: string): string | null | "ambiguous" {
  const codes = new Set([...text.matchAll(/(?:^|[^\w#])#([0-9]{7,8})\b/g)].map((m) => m[1]));
  if (codes.size === 0) return null;
  if (codes.size > 1) return "ambiguous";
  return [...codes][0]!;
}

export interface ClaimMentionAsk {
  destination: Address;
  claimCode: string;
  token: "USDC";
  explicitAll: boolean;
}

/**
 * Parses `@<bot> [claim] [#6473874] [usdc] <0xAddress>` from a live X mention.
 * Rejects edits, quotes/reposts, `send` commands, unsupported tickers, multiple addresses, or multiple `#code`s.
 */
export function parseClaimMention(post: XMention, bot: { userId: string; username: string }): ClaimMentionAsk | null {
  if (post.authorId === bot.userId || !post.mentionIds.includes(bot.userId)) return null;
  if (post.referencedTypes.some((type) => type !== "replied_to")) return null;
  if (post.editHistoryIds.length > 0 && post.editHistoryIds[0] !== post.id) return null;

  const botPattern = new RegExp(`(?:^|[^\\w@])@${bot.username}(?!\\w)`, "gi");
  const matches = [...post.text.matchAll(botPattern)];
  if (matches.length !== 1) return null;

  const destination = parseReplyAddress(post.text);
  if (!destination) return null;

  // Never treat a `@bot send ...` command containing a stray address as a claim.
  const afterBot = post.text.slice(matches[0].index! + matches[0][0].length);
  if (/^\s*send\b/i.test(afterBot)) return null;
  if (UNSUPPORTED_TICKER_RE.test(afterBot)) return null;

  // A single #code is mandatory: without it the mention would be a blanket "claim
  // everything", which sweeps unrelated escrows to whatever address the tweet carries.
  const code = parseClaimCode(post.text);
  if (code === null || code === "ambiguous") return null;

  return {
    destination,
    claimCode: code,
    token: "USDC",
    explicitAll: /\bclaim\b/i.test(afterBot),
  };
}

/**
 * Stores valid `@bot` claim mentions only for X user IDs that currently have at least one eligible
 * `replyClaim` escrow payment in the DB. Strangers/bots spamming mentions are dropped in memory with zero DB writes.
 */
export async function ingestClaimMentions(
  db: Database,
  posts: XMention[],
  bot: { userId: string; username: string },
  now: Date = new Date(),
): Promise<number> {
  const candidates: Array<{ post: XMention; ask: ClaimMentionAsk }> = [];
  for (const post of posts) {
    const ask = parseClaimMention(post, bot);
    if (ask) candidates.push({ post, ask });
  }
  if (candidates.length === 0) return 0;

  const uniqueAuthors = [...new Set(candidates.map((c) => c.post.authorId))];
  const eligibleRows = await db
    .select({ accountId: payments.recipientAccountId, handle: payments.recipientHandle, networkMode: payments.networkMode })
    .from(payments)
    .where(
      and(
        inArray(payments.recipientAccountId, uniqueAuthors),
        eq(payments.route, "escrow"),
        eq(payments.status, "held"),
        eq(payments.recipientPlatform, "x"),
        eq(payments.replyClaim, true),
        isNull(payments.claimPasswordHash),
        eq(payments.isPrivate, false),
        gt(payments.expiresAt, new Date(now.getTime() + CLAIM_SAFETY_MARGIN_MS)),
      ),
    );
  // Eligibility is per (accountId, networkMode): a mention queued for one mode must never
  // settle against the other mode's escrow rows.
  const eligibleHandles = new Map<string, string>();
  const eligibleModes = new Map<string, Set<NetworkMode>>();
  // A mention naming a claim code settles only on the mode that code belongs to.
  const codeModes = new Map<string, Set<NetworkMode>>();
  for (const r of eligibleRows) {
    if (!eligibleHandles.has(r.accountId) && r.handle) eligibleHandles.set(r.accountId, r.handle);
    const modes = eligibleModes.get(r.accountId) ?? new Set<NetworkMode>();
    modes.add(r.networkMode);
    eligibleModes.set(r.accountId, modes);
  }
  if (eligibleModes.size === 0) return 0;
  const codedHandles = [...new Set(candidates.map((c) => c.ask.claimCode))];
  if (codedHandles.length > 0) {
    const codeRows = await db
      .select({ accountId: payments.recipientAccountId, claimCode: payments.claimCode, networkMode: payments.networkMode })
      .from(payments)
      .where(
        and(
          inArray(payments.recipientAccountId, uniqueAuthors),
          inArray(payments.claimCode, codedHandles),
          eq(payments.route, "escrow"),
          eq(payments.status, "held"),
          eq(payments.replyClaim, true),
        ),
      );
    for (const r of codeRows) {
      if (!r.claimCode) continue;
      const key = `${r.accountId}:${r.claimCode}`;
      const modes = codeModes.get(key) ?? new Set<NetworkMode>();
      modes.add(r.networkMode);
      codeModes.set(key, modes);
    }
  }

  let queued = 0;
  for (const { post, ask } of candidates) {
    if (!eligibleHandles.has(post.authorId)) continue;
    // #code is required, so a mention queues only on the network mode that owns
    // (authorId, claimCode); a code naming a nonexistent or ineligible payment queues nothing.
    const modes = [...(codeModes.get(`${post.authorId}:${ask.claimCode}`) ?? [])];
    for (const networkMode of modes) {
      const inserted = await db
        .insert(xClaimMentions)
        .values({
          postId: post.id,
          networkMode,
          authorAccountId: post.authorId,
          authorHandle: post.authorUsername ?? eligibleHandles.get(post.authorId) ?? post.authorId,
          authorCreatedAt: post.authorCreatedAt && !Number.isNaN(Date.parse(post.authorCreatedAt)) ? new Date(post.authorCreatedAt) : null,
          destination: ask.destination,
          claimCode: ask.claimCode,
          token: ask.token,
          conversationId: post.conversationId,
          postedAt: new Date(post.createdAt),
        })
        .onConflictDoNothing()
        .returning({ postId: xClaimMentions.postId });
      queued += inserted.length;
    }
  }
  return queued;
}

const TX_HASH_RE = /^0x[0-9a-f]{64}$/i;

/** Confirmation tweet after on-chain settlement on Arc (zero links, <= 280 chars). */
export function claimedMentionText(p: {
  recipientHandle: string;
  destination: string;
  claimedCount: number;
  totalReceiveUnits: bigint;
  claimCode?: string | null;
  txHashes?: string[];
  /** The chain the claim settled on: @arc on testnet, @base on mainnet. */
  networkMode?: NetworkMode;
  /** Per-token totals when the batch isn't a plain USDC one; falls back to USDC + totalReceiveUnits. */
  tokenTotals?: Array<{ symbol: string; units: bigint; decimals: number }>;
}): string {
  const dest = shortAddress(p.destination);
  const amtText = p.tokenTotals
    ? p.tokenTotals.map((t) => `${t.decimals === 6 ? formatUsdc(t.units) : formatUnits(t.units, t.decimals)} ${t.symbol}`).join(" + ")
    : `${formatUsdc(p.totalReceiveUnits)} USDC`;
  const label = p.claimedCount === 1 ? "payment" : "payments";
  const chainTag = p.networkMode === "mainnet" ? "@base" : "@arc";
  const header =
    p.claimedCount === 1 && p.claimCode
      ? `Claimed #${p.claimCode} (${amtText}) to ${dest} on ${chainTag}`
      : `Claimed ${p.claimedCount} ${label} (${amtText}) to ${dest} on ${chainTag}`;
  const hashes = [...new Set((p.txHashes ?? []).filter((h) => TX_HASH_RE.test(h)).map((h) => h.toLowerCase()))];
  if (hashes.length === 1) return `${header}\nClaim Hash: ${hashes[0]}`;
  if (hashes.length === 2) return `${header}\nClaim Hashes:\n${hashes[0]}\n${hashes[1]}`;
  if (hashes.length >= 3) return `${header}\nClaim Hash: ${hashes[0]} (+${hashes.length - 1} more)`;
  return header;
}

/** Processes queued `@bot claim` / `#code` mentions with per-account anti-spam caps. */
export async function runClaimMentions(
  db: Database,
  deps: ClaimMentionDeps,
): Promise<{ checked: number; claimed: string[]; errors: number }> {
  const now = deps.now?.() ?? new Date();
  const mode = deps.networkMode ? parseNetworkMode(deps.networkMode) : null;
  const queue = await db
    .select()
    .from(xClaimMentions)
    .where(and(eq(xClaimMentions.status, "pending"), ...(mode ? [eq(xClaimMentions.networkMode, mode)] : [])))
    .orderBy(asc(xClaimMentions.createdAt))
    .limit(CLAIM_MENTION_BATCH);

  const claimed: string[] = [];
  let errors = 0;

  for (const row of queue) {
    try {
      const allowed = await rateLimit(db, `x-reply-claim:${row.authorAccountId}`, {
        limit: CLAIM_MENTION_DAILY_CAP,
        windowMs: 24 * 60 * 60 * 1000,
        now,
      });
      if (!allowed.ok) {
        await db.update(xClaimMentions).set({ status: "refused", reason: "rate_limited" }).where(and(eq(xClaimMentions.postId, row.postId), eq(xClaimMentions.networkMode, row.networkMode)));
        continue;
      }

      if (!row.claimCode) {
        await db.update(xClaimMentions).set({ status: "ignored", reason: "claim_code_required" }).where(and(eq(xClaimMentions.postId, row.postId), eq(xClaimMentions.networkMode, row.networkMode)));
        continue;
      }

      const eligibleRows = await db
        .select({
          id: payments.id,
          claimCode: payments.claimCode,
          tokenSymbol: payments.tokenSymbol,
          amountUnits: payments.amountUnits,
          feeUnits: payments.feeUnits,
          createdAt: payments.createdAt,
          accountCreatedAt: identities.accountCreatedAt,
        })
        .from(payments)
        .leftJoin(
          identities,
          and(eq(identities.platform, "x"), eq(identities.accountId, payments.recipientAccountId), isNull(identities.unlinkedAt)),
        )
        .where(
          and(
            eq(payments.networkMode, row.networkMode),
            eq(payments.route, "escrow"),
            eq(payments.status, "held"),
            eq(payments.recipientPlatform, "x"),
            eq(payments.recipientAccountId, row.authorAccountId),
            eq(payments.replyClaim, true),
            isNull(payments.claimPasswordHash),
            eq(payments.isPrivate, false),
            gt(payments.expiresAt, new Date(now.getTime() + CLAIM_SAFETY_MARGIN_MS)),
            or(isNull(payments.claimDeadline), lte(payments.claimDeadline, now)),
          ),
        );

      const candidatesAfterTime = eligibleRows.filter((p) => p.createdAt.getTime() < row.postedAt.getTime());
      const targets = candidatesAfterTime.filter((p) => p.claimCode === row.claimCode);

      if (targets.length === 0) {
        await db.update(xClaimMentions).set({ status: "ignored", reason: "none_eligible" }).where(and(eq(xClaimMentions.postId, row.postId), eq(xClaimMentions.networkMode, row.networkMode)));
        continue;
      }

      const claimedIds: string[] = [];
      let totalReceiveUnits = 0n;
      let lastFailure: string | null = null;
      let resolvedAuthorCreatedAt = row.authorCreatedAt ?? null;
      let userLookedUp = false;

      for (const p of targets) {
        if (!p.accountCreatedAt && !resolvedAuthorCreatedAt && !userLookedUp && deps.fetchUser) {
          userLookedUp = true;
          const user = await deps.fetchUser(row.authorAccountId);
          if (user) {
            const parsedCreatedAt = user.createdAt && !Number.isNaN(Date.parse(user.createdAt)) ? new Date(user.createdAt) : null;
            if (parsedCreatedAt) resolvedAuthorCreatedAt = parsedCreatedAt;
            if (parsedCreatedAt || user.username) {
              await db
                .update(xClaimMentions)
                .set({
                  ...(parsedCreatedAt ? { authorCreatedAt: parsedCreatedAt } : {}),
                  ...(user.username ? { authorHandle: user.username } : {}),
                })
                .where(and(eq(xClaimMentions.postId, row.postId), eq(xClaimMentions.networkMode, row.networkMode)));
            }
          }
        }
        if ((p.tokenSymbol ?? "USDC").toUpperCase() !== (row.token ?? "USDC").toUpperCase()) {
          lastFailure = "token_mismatch";
          continue;
        }
        const accountCreatedAt = p.accountCreatedAt ?? resolvedAuthorCreatedAt;
        const res = await requestClaim(
          db,
          { ...deps.claim, now: () => now },
          {
            platform: "x",
            accountId: row.authorAccountId,
            paymentId: p.id,
            to: row.destination as Address,
            accountCreatedAt,
            networkMode: row.networkMode,
          },
        );
        if (res.ok) {
          claimed.push(p.id);
          claimedIds.push(p.id);
          totalReceiveUnits += p.amountUnits - p.feeUnits;
        } else {
          lastFailure = res.reason;
        }
      }

      if (claimedIds.length === 0) {
        await db
          .update(xClaimMentions)
          .set({ status: "refused", reason: lastFailure ?? "not_claimable" })
          .where(and(eq(xClaimMentions.postId, row.postId), eq(xClaimMentions.networkMode, row.networkMode)));
        continue;
      }

      await db
        .update(xClaimMentions)
        .set({
          status: "claiming",
          reason: null,
          claimedCount: claimedIds.length,
          claimedTotalUnits: totalReceiveUnits,
          claimedPaymentIds: claimedIds,
        })
        .where(and(eq(xClaimMentions.postId, row.postId), eq(xClaimMentions.networkMode, row.networkMode)));
    } catch (error) {
      errors++;
      log.error("claim mention failed", { postId: row.postId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { checked: queue.length, claimed, errors };
}

/** Fast check for any claim-mention awaiting on-chain relay finality before posting a public confirmation. */
export async function hasClaimingMentions(db: Database): Promise<boolean> {
  const rows = await db.select({ postId: xClaimMentions.postId }).from(xClaimMentions).where(eq(xClaimMentions.status, "claiming")).limit(1);
  return rows.length > 0;
}

/**
 * Phase 2 of X mention claims: only posts a confirmation reply with verified Arc tx hash(es) after
 * `syncClaim()` confirms the mined receipt and on-chain `Claimed` event (`payments.status === "claimed"`).
 */
export async function sendConfirmedClaimReplies(
  db: Database,
  deps: ClaimReplyDeps,
): Promise<{ checked: number; replied: number; refused: number; pending: number; errors: number }> {
  const now = deps.now?.() ?? new Date();
  const mode = deps.networkMode ? parseNetworkMode(deps.networkMode) : null;
  const queue = await db
    .select()
    .from(xClaimMentions)
    .where(mode ? and(eq(xClaimMentions.status, "claiming"), eq(xClaimMentions.networkMode, mode)) : eq(xClaimMentions.status, "claiming"))
    .orderBy(asc(xClaimMentions.createdAt))
    .limit(CLAIM_MENTION_BATCH);

  let replied = 0;
  let refused = 0;
  let pending = 0;
  let errors = 0;

  for (const row of queue) {
    try {
      const paymentIds = Array.isArray(row.claimedPaymentIds) ? row.claimedPaymentIds : [];
      if (paymentIds.length === 0) {
        await db.update(xClaimMentions).set({ status: "refused", reason: "no_linked_payments" }).where(and(eq(xClaimMentions.postId, row.postId), eq(xClaimMentions.networkMode, row.networkMode)));
        refused++;
        continue;
      }

      const linked = await db
        .select({
          id: payments.id,
          status: payments.status,
          claimCode: payments.claimCode,
          amountUnits: payments.amountUnits,
          feeUnits: payments.feeUnits,
          tokenSymbol: payments.tokenSymbol,
          tokenDecimals: payments.tokenDecimals,
          claimTxHash: payments.claimTxHash,
          claimSignature: payments.claimSignature,
          claimCircleTxId: payments.claimCircleTxId,
        })
        .from(payments)
        .where(inArray(payments.id, paymentIds));

      const confirmed = linked.filter((p) => p.status === "claimed" && typeof p.claimTxHash === "string" && TX_HASH_RE.test(p.claimTxHash));
      const inFlight = linked.filter((p) => p.status === "held" && (p.claimSignature !== null || p.claimCircleTxId !== null));

      if (inFlight.length > 0) {
        pending++;
        continue;
      }

      if (confirmed.length === 0) {
        await db.update(xClaimMentions).set({ status: "refused", reason: "claim_relay_failed" }).where(and(eq(xClaimMentions.postId, row.postId), eq(xClaimMentions.networkMode, row.networkMode)));
        refused++;
        continue;
      }

      const confirmedTotalUnits = confirmed.reduce((sum, p) => sum + (p.amountUnits - p.feeUnits), 0n);
      // A confirmed batch only mislabels money if it holds more than plain USDC.
      const nonUsdc = confirmed.some((p) => (p.tokenSymbol ?? "USDC").toUpperCase() !== "USDC");
      const tokenTotals = nonUsdc
        ? [...confirmed.reduce((m, p) => {
            const symbol = (p.tokenSymbol ?? "USDC").toUpperCase();
            const e = m.get(symbol) ?? { symbol, units: 0n, decimals: p.tokenDecimals ?? 6 };
            e.units += p.amountUnits - p.feeUnits;
            return m.set(symbol, e);
          }, new Map<string, { symbol: string; units: bigint; decimals: number }>()).values()]
        : undefined;
      const singleCode = confirmed.length === 1 ? (confirmed[0].claimCode ?? null) : null;
      const txHashes = [...new Set(confirmed.map((p) => p.claimTxHash!.toLowerCase()))];

      let replyPostId = row.replyPostId;
      let replyErrored = false;
      if (!replyPostId) {
        // Per-author cap and a bot-wide daily ceiling: a busy day of claims must never run the
        // bot's reply quota into the ground.
        const [replyAllowed, globalAllowed] = await Promise.all([
          rateLimit(db, `x-claim-reply:${row.authorAccountId}`, {
            limit: CLAIM_REPLY_DAILY_CAP,
            windowMs: 24 * 60 * 60 * 1000,
            now,
          }),
          rateLimit(db, "x-claim-reply:global", {
            limit: claimReplyGlobalDailyCap(),
            windowMs: 24 * 60 * 60 * 1000,
            now,
          }),
        ]);
        if (replyAllowed.ok && globalAllowed.ok) {
          try {
            replyPostId = await deps.reply(
              row.postId,
              claimedMentionText({
                recipientHandle: row.authorHandle,
                destination: row.destination,
                claimedCount: confirmed.length,
                totalReceiveUnits: confirmedTotalUnits,
                tokenTotals,
                claimCode: singleCode,
                txHashes,
                networkMode: row.networkMode,
              }),
            );
            replied++;
          } catch (error) {
            replyErrored = true;
            errors++;
            // A 429 pauses every later run until X's window resets, instead of retrying blindly.
            if (error instanceof XRateLimitError) {
              await writeCursor(db, X_CLAIM_BACKOFF_CURSOR_NAME, BigInt(error.resetAtMs)).catch(() => undefined);
            }
            log.error("X claim verified reply failed", { postId: row.postId, error: error instanceof Error ? error.message : String(error) });
          }
        }
      }

      if (replyErrored && now.getTime() - row.createdAt.getTime() < 60 * 60 * 1000) {
        continue;
      }

      await db
        .update(xClaimMentions)
        .set({
          status: "claimed",
          reason: null,
          claimedCount: confirmed.length,
          claimedTotalUnits: confirmedTotalUnits,
          ...(replyPostId ? { replyPostId } : {}),
        })
        .where(and(eq(xClaimMentions.postId, row.postId), eq(xClaimMentions.networkMode, row.networkMode)));
    } catch (error) {
      errors++;
      log.error("sending confirmed claim reply failed", { postId: row.postId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { checked: queue.length, replied, refused, pending, errors };
}

/** Held payments to X accounts whose sender allowed claim by reply and that have no live claim. */
async function eligible(db: Database, now: Date, inputMode?: NetworkMode) {
  const mode = inputMode ? parseNetworkMode(inputMode) : null;
  return db
    .select({
      id: payments.id,
      xUserId: payments.recipientAccountId,
      claimCode: payments.claimCode,
      createdAt: payments.createdAt,
      accountCreatedAt: identities.accountCreatedAt,
      // Set for a payment sent by an X reply: the thread it was sent in.
      replyThread: xMentions.conversationId,
    })
    .from(payments)
    .leftJoin(
      identities,
      and(eq(identities.platform, "x"), eq(identities.accountId, payments.recipientAccountId), isNull(identities.unlinkedAt)),
    )
    .leftJoin(xMentions, eq(xMentions.paymentId, payments.id))
    .where(
      and(
        ...(mode ? [eq(payments.networkMode, mode)] : []),
        eq(payments.route, "escrow"),
        eq(payments.status, "held"),
        // Replies are read on X; the database also refuses reply claims for anyone else.
        eq(payments.recipientPlatform, "x"),
        eq(payments.replyClaim, true),
        isNull(payments.claimPasswordHash),
        eq(payments.isPrivate, false),
        or(isNull(payments.claimDeadline), lte(payments.claimDeadline, now)),
      ),
    );
}

export async function runReplyClaims(db: Database, deps: ReplyClaimDeps): Promise<{ checked: number; claimed: string[]; errors: number }> {
  const now = deps.now?.() ?? new Date();
  const rows = await eligible(db, now, deps.networkMode);
  const claimed: string[] = [];
  let errors = 0;

  for (const row of rows) {
    try {
      const claimUrl = new URL(`/claim/${claimToken(row.id, deps.claimSecret)}`, deps.site).toString();
      const sharing = await deps.search(`url:"${claimUrl}"`);
      const threads = [...(row.replyThread ? [row.replyThread] : []), ...sharing.map((p) => p.conversationId)];
      let to: Address | null = null;
      let authorCreatedAt: string | null = null;
      for (const conversation of new Set(threads.filter((id) => /^\d+$/.test(id)))) {
        // Only the recipient's replies: a busy thread has more than one page of others', and X bills each post read.
        const replies = await deps.search(`conversation_id:${conversation} is:reply from:${row.xUserId}`);
        const reply = replies
          .filter((r) => r.authorId === row.xUserId && Date.parse(r.createdAt) > row.createdAt.getTime())
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
          .map((r) => {
            const code = parseClaimCode(r.text);
            if (code === "ambiguous") return { address: null, authorCreatedAt: r.authorCreatedAt };
            if (code !== null && code !== row.claimCode) return { address: null, authorCreatedAt: r.authorCreatedAt };
            return { address: parseReplyAddress(r.text), authorCreatedAt: r.authorCreatedAt };
          })
          .find((r) => r.address !== null);
        if (reply?.address) {
          to = reply.address;
          authorCreatedAt = reply.authorCreatedAt;
          break;
        }
      }
      if (!to) continue;
      // Most recipients aren't on Fazer yet, so their account age comes from X's data on the reply's author.
      const accountCreatedAt = row.accountCreatedAt ?? (authorCreatedAt ? new Date(authorCreatedAt) : null);
      const result = await requestClaim(
        db,
        { ...deps.claim, now: () => now },
        { platform: "x", accountId: row.xUserId, paymentId: row.id, to, accountCreatedAt },
      );
      if (result.ok) claimed.push(row.id);
    } catch (error) {
      errors++;
      log.error("reply claim failed", { paymentId: row.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { checked: rows.length, claimed, errors };
}

/** X search caps a query at 512 characters; batches stay strictly under it. */
export const X_SEARCH_MAX_QUERY_LEN = 512;
const X_HANDLE_CHARS = /^[A-Za-z0-9_]{1,15}$/;

/**
 * Waitlist-targeted recent-search queries: `(from:a OR from:b ...) @<bot> -is:retweet -is:quote`
 * batched so every query fits the 512-char cap. Handles normalize, dedupe and validate to X's
 * username grammar, so a garbage handle can never inject operators into the query.
 */
export function buildWaitlistSearchQueries(handles: string[], botUsername: string, maxLen = X_SEARCH_MAX_QUERY_LEN): string[] {
  const bot = botUsername.replace(/^@/, "");
  const clean = [...new Set(handles.map((h) => h.trim().replace(/^@/, "").toLowerCase()).filter((h) => X_HANDLE_CHARS.test(h)))];
  const queries: string[] = [];
  let batch: string[] = [];
  const render = (hs: string[]) => `(${hs.map((h) => `from:${h}`).join(" OR ")}) @${bot} -is:retweet -is:quote`;
  for (const handle of clean) {
    const candidate = [...batch, handle];
    if (batch.length > 0 && render(candidate).length > maxLen) {
      queries.push(render(batch));
      batch = [handle];
    } else {
      batch = candidate;
    }
  }
  if (batch.length > 0) queries.push(render(batch));
  return queries;
}

export interface WaitlistPollDeps {
  bot: { userId: string; username: string };
  /** Recent search for one query batch; throws XRateLimitError on HTTP 429. */
  search: (query: string, sinceId: string | null) => Promise<{ posts: XMention[]; newestId: string | null; truncated: boolean }>;
  now?: Date;
  /** Lookback start when no cursor exists yet (recent search clamps it to ~7 days itself). */
  startTime?: Date;
}

export interface WaitlistPollResult {
  skipped?: "rate_limited" | "no_eligible_payments";
  backoffUntilMs?: number;
  queries: number;
  fetched: number;
  queued: number;
  truncated?: boolean;
  newestId?: string | null;
}

/**
 * Polls X recent search for claim mentions, but only from authors with eligible replyClaim
 * escrows. The since_id watermark and 429 backoff live in indexer_cursors so a deploy or restart
 * never double-fetches or keeps hammering a limited app. The watermark only advances once every
 * batch completed untruncated - a partial pass can never skip tweets.
 */
export async function pollWaitlistClaimMentions(db: Database, deps: WaitlistPollDeps): Promise<WaitlistPollResult> {
  const now = deps.now ?? new Date();

  const backoffUntil = await readCursor(db, X_CLAIM_BACKOFF_CURSOR_NAME);
  if (backoffUntil > BigInt(now.getTime())) {
    return { skipped: "rate_limited", backoffUntilMs: Number(backoffUntil), queries: 0, fetched: 0, queued: 0 };
  }

  // Waitlist: every (accountId, handle) with an eligible replyClaim escrow, both modes at once.
  // The search-side handle just narrows the X query; ingest re-checks eligibility per mode anyway.
  const eligibleRows = await db
    .select({ recipientHandle: payments.recipientHandle, accountId: payments.recipientAccountId, networkMode: payments.networkMode })
    .from(payments)
    .where(
      and(
        eq(payments.route, "escrow"),
        eq(payments.status, "held"),
        eq(payments.recipientPlatform, "x"),
        eq(payments.replyClaim, true),
        isNull(payments.claimPasswordHash),
        eq(payments.isPrivate, false),
        gt(payments.expiresAt, new Date(now.getTime() + CLAIM_SAFETY_MARGIN_MS)),
      ),
    );
  if (eligibleRows.length === 0) {
    return { skipped: "no_eligible_payments", queries: 0, fetched: 0, queued: 0 };
  }

  const handles = [...new Set(eligibleRows.map((r) => r.recipientHandle).filter((h): h is string => typeof h === "string" && h.length > 0))];
  const queries = buildWaitlistSearchQueries(handles, deps.bot.username);
  const sinceIdRaw = await readCursor(db, X_CLAIM_SEARCH_CURSOR_NAME);
  const sinceId = sinceIdRaw > 0n ? sinceIdRaw.toString() : null;

  const posts: XMention[] = [];
  let newestId: string | null = null;
  let truncated = false;
  let rateLimited = false;
  let backoffUntilMs: number | undefined;
  for (const query of queries) {
    try {
      const page = await deps.search(query, sinceId);
      posts.push(...page.posts);
      truncated ||= page.truncated;
      if (page.newestId && (!newestId || BigInt(page.newestId) > BigInt(newestId))) newestId = page.newestId;
    } catch (error) {
      if (error instanceof XRateLimitError) {
        // Whatever already fetched still ingests; the watermark stays put so nothing is skipped.
        rateLimited = true;
        backoffUntilMs = error.resetAtMs;
        await writeCursor(db, X_CLAIM_BACKOFF_CURSOR_NAME, BigInt(error.resetAtMs)).catch(() => undefined);
        break;
      }
      throw error;
    }
  }

  const queued = await ingestClaimMentions(db, posts, deps.bot, now);

  if (!rateLimited && !truncated && newestId) {
    await writeCursor(db, X_CLAIM_SEARCH_CURSOR_NAME, BigInt(newestId));
  }

  return {
    ...(rateLimited ? { skipped: "rate_limited" as const, backoffUntilMs } : {}),
    queries: queries.length,
    fetched: posts.length,
    queued,
    ...(truncated ? { truncated } : {}),
    newestId,
  };
}
