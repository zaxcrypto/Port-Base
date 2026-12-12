import { and, asc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import { formatUnits, isAddress, type Address } from "viem";
import type { Database } from "@/db/client";
import { identities, payments, xClaimMentions, xMentions } from "@/db/schema";
import { shortAddress } from "./address";
import { formatUsdc } from "./chain";
import { CLAIM_SAFETY_MARGIN_MS, requestClaim, type ClaimDeps } from "./claims";
import { log } from "./log";
import { claimToken } from "./payments";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { rateLimit } from "./rate-limit";
import type { XMention } from "./x-bot";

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
  claimCode: string | null;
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

  const code = parseClaimCode(post.text);
  if (code === "ambiguous") return null;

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
    .select({ accountId: payments.recipientAccountId, handle: payments.recipientHandle })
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
  const eligibleHandles = new Map<string, string>();
  for (const r of eligibleRows) {
    if (!eligibleHandles.has(r.accountId) && r.handle) eligibleHandles.set(r.accountId, r.handle);
  }
  if (eligibleHandles.size === 0) return 0;

  let queued = 0;
  for (const { post, ask } of candidates) {
    if (!eligibleHandles.has(post.authorId)) continue;
    const inserted = await db
      .insert(xClaimMentions)
      .values({
        postId: post.id,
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
  /** Per-token totals when the batch isn't a plain USDC one; falls back to USDC + totalReceiveUnits. */
  tokenTotals?: Array<{ symbol: string; units: bigint; decimals: number }>;
}): string {
  const dest = shortAddress(p.destination);
  const amtText = p.tokenTotals
    ? p.tokenTotals.map((t) => `${t.decimals === 6 ? formatUsdc(t.units) : formatUnits(t.units, t.decimals)} ${t.symbol}`).join(" + ")
    : `${formatUsdc(p.totalReceiveUnits)} USDC`;
  const label = p.claimedCount === 1 ? "payment" : "payments";
  const header =
    p.claimedCount === 1 && p.claimCode
      ? `Claimed #${p.claimCode} (${amtText}) to ${dest} on @arc`
      : `Claimed ${p.claimedCount} ${label} (${amtText}) to ${dest} on @arc`;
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

      const eligibleRows = await db
        .select({
          id: payments.id,
          claimCode: payments.claimCode,
          amountUnits: payments.amountUnits,
          feeUnits: payments.feeUnits,
          createdAt: payments.createdAt,
          accountCreatedAt: identities.accountCreatedAt,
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
      let targets = candidatesAfterTime;
      if (row.claimCode) {
        targets = candidatesAfterTime.filter((p) => p.claimCode === row.claimCode);
      } else {
        const sameThread = candidatesAfterTime.filter((p) => p.replyThread === row.conversationId);
        if (sameThread.length > 0) {
          targets = sameThread;
        }
      }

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
        const replyAllowed = await rateLimit(db, `x-claim-reply:${row.authorAccountId}`, {
          limit: CLAIM_REPLY_DAILY_CAP,
          windowMs: 24 * 60 * 60 * 1000,
          now,
        });
        if (replyAllowed.ok) {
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
              }),
            );
            replied++;
          } catch (error) {
            replyErrored = true;
            errors++;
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
