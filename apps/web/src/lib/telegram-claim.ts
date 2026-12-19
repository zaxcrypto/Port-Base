import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import type { ApiErrorCode } from "./api/contract";
import { identities, payments, profiles } from "@/db/schema";
import { authEnv } from "./auth";
import { primaryChainIdForMode } from "./chain";
import { claimToken } from "./escrow";
import { txUrl } from "./explorer";
import { log } from "./log";
import { invalidateXProfilePublicCacheSafe } from "./x-profile-cache";
import { notifySafe } from "./notifications";
import { PLATFORM_INFO } from "./platforms";
import {
  isTelegramUsernameAccountId,
  telegramNumericUserId,
  telegramUsernameAccountId,
  telegramBotToken,
  telegramSendMessage,
  telegramEditMessageReplyMarkup,
  escapeHtml,
  sendMessageBody,
  verifiedTelegramUsername,
  verifyTelegramInitData,
  type InlineButton,
} from "./telegram";

/**
 * Telegram escrow claims. Three jobs share this file:
 *
 * 1. The recipient DM the bot sends once a deposit is on-chain (`notifyTelegramRecipientOfEscrow`).
 * 2. The Mini App recipient lock (`telegramRecipientMatch`/`resolveTelegramClaimRequest`): the link is
 *    forwardable, so only the Telegram account the payment was made to may even look at it, proven by
 *    signed initData, a numeric payment matches that ID exactly, a @username payment matches a fresh
 *    verified username and then binds the proven numeric ID so later sign-ins are exact too.
 * 3. The receipt DMs after a claim lands (`notifyTelegramClaimParties`).
 *
 * Passwords are never accepted in a Telegram chat: password-protected payments claim through the HTTPS
 * Mini App, where `claims.ts` verifies the scrypt hash under the payment's row lock (5-try lockout).
 */

export type TelegramRecipientMatch = "numeric" | "username" | "bound";

/** Which way a signed-initData Telegram user owns this payment, or null when it isn't theirs. */
export function telegramRecipientMatch(
  row: { recipientPlatform: string; recipientAccountId: string; boundTelegramUserId: string | null },
  verified: { id: string; username: string },
): TelegramRecipientMatch | null {
  if (row.recipientPlatform !== "telegram") return null;
  if (row.recipientAccountId === verified.id) return "numeric";
  if (row.boundTelegramUserId === verified.id) return "bound";
  // Once a numeric owner is bound the username path closes forever: a recycled username must
  // never again match what another Telegram account already proved ownership of.
  if (row.boundTelegramUserId) return null;
  if (isTelegramUsernameAccountId(row.recipientAccountId)) {
    const username = verifiedTelegramUsername(verified.username, verified.id);
    if (username && telegramUsernameAccountId(username) === row.recipientAccountId) return "username";
  }
  return null;
}

/**
 * The payment a claim-link token points at, when signed initData proves the recipient opened it.
 * Binds a username payment to the proven numeric ID the first time its owner shows up, so a username
 * that later changes hands can't claim what was meant for the person who held it at claim time.
 */
export async function resolveTelegramClaimRequest(
  db: Database,
  p: { token: string; initData: string; botToken: string; now?: Date },
): Promise<
  | { ok: true; row: typeof payments.$inferSelect; telegramUserId: string; match: TelegramRecipientMatch }
  | { ok: false; status: number; code: ApiErrorCode; message: string }
> {
  let verified: { id: string; username: string };
  try {
    verified = verifyTelegramInitData(p.initData, { botToken: p.botToken, now: p.now });
  } catch {
    return { ok: false, status: 401, code: "INIT_DATA_INVALID", message: "Open this claim inside Telegram again, the link expired." };
  }

  if (!/^[A-Za-z0-9_-]{43}$/.test(p.token)) return { ok: false, status: 404, code: "NOT_FOUND", message: "Payment not found" };
  const hash = createHash("sha256").update(p.token).digest("hex");
  const [row] = await db.select().from(payments).where(eq(payments.claimTokenHash, hash)).limit(1);
  if (!row || row.route !== "escrow") return { ok: false, status: 404, code: "NOT_FOUND", message: "Payment not found" };
  if (row.recipientPlatform !== "telegram") {
    return { ok: false, status: 409, code: "NOT_TELEGRAM", message: "This payment isn't for a Telegram account." };
  }

  const match = telegramRecipientMatch(row, verified);
  if (!match) {
    return {
      ok: false,
      status: 403,
      code: "WRONG_TELEGRAM_ACCOUNT",
      message: "This payment is for another Telegram user.",
    };
  }

  if (match === "username") {
    await db
      .update(payments)
      .set({ boundTelegramUserId: verified.id })
      .where(and(eq(payments.id, row.id), isNull(payments.boundTelegramUserId)));
  }
  return { ok: true, row, telegramUserId: verified.id, match };
}

import { assetCommas, rowSymbol } from "./payment-asset";

/** `https://t.me/share/url?...`, the sender's 1-tap fallback when the bot can't reach the recipient. */
export function telegramShareUrl(claimUrl: string, senderHandle: string, receiveUnits: bigint, asset?: { symbol: string; decimals: number }): string {
  const text = `@${senderHandle} sent you ${assetCommas(receiveUnits, asset?.decimals)} ${asset?.symbol ?? "USDC"} on Fazer. Claim it here:`;
  const url = new URL("https://t.me/share/url");
  url.searchParams.set("url", claimUrl);
  url.searchParams.set("text", text);
  return url.toString();
}

/** Who the sender shows up as in bot DMs and claim summaries: Fazer @username, else their platform handle. */
export async function senderHandle(db: Database, row: typeof payments.$inferSelect): Promise<string> {
  const [row0] = await db
    .select({ username: profiles.username })
    .from(profiles)
    .where(eq(profiles.userId, row.senderUserId))
    .limit(1);
  if (row0?.username) return row0.username;
  const [ident] = await db
    .select({ username: identities.username })
    .from(identities)
    .where(
      and(eq(identities.userId, row.senderUserId), eq(identities.platform, row.recipientPlatform), isNull(identities.unlinkedAt)),
    )
    .limit(1);
  return ident?.username ?? "a Fazer user";
}

/**
 * The escrow deposit is on-chain, so the bot DMs the recipient the claim link (Mini App button) and a
 * sign-up button. Only real numeric recipients can be DMed, a @username pseudo ID isn't a chat, and
 * a 403 (never started the bot / blocked) just marks the payment `unreachable` so the sender's success
 * screen falls back to a t.me share link. Never throws and never blocks the payment itself.
 */
export async function notifyTelegramRecipientOfEscrow(
  db: Database,
  row: typeof payments.$inferSelect,
  deps: { botToken: string; site: string; claimSecret: string; fetchImpl?: typeof fetch; now?: Date },
): Promise<void> {
  if (row.recipientPlatform !== "telegram" || row.route !== "escrow") return;
  // A @username pseudo ID is a numeric-looking placeholder, not a real chat, skip straight to unreachable.
  const chatId = isTelegramUsernameAccountId(row.recipientAccountId) ? null : telegramNumericUserId(row.recipientAccountId);
  if (!chatId) {
    await db.update(payments).set({ recipientDmStatus: "unreachable" }).where(eq(payments.id, row.id));
    return;
  }

  const now = deps.now ?? new Date();
  const hours = Math.max(1, Math.round(((row.expiresAt?.getTime() ?? now.getTime()) - now.getTime()) / 3_600_000));
  const sender = await senderHandle(db, row);
  const receive = row.amountUnits - row.feeUnits;
  const claimUrl = new URL(`/claim/${claimToken(row.id, deps.claimSecret)}?source=tg_bot`, deps.site).toString();
  const signupUrl = new URL("/?source=tg_claim_dm", deps.site).toString();
  const buttons: InlineButton[][] = [
    [{ text: `Claim ${assetCommas(receive, row.tokenDecimals)} ${rowSymbol(row)}`, web_app: { url: claimUrl } }],
    [{ text: "Sign up for Fazer", web_app: { url: signupUrl } }],
  ];
  const text =
    `Hey @${row.recipientHandle.replace(/^@/, "")}, @${sender.replace(/^@/, "")} sent you ` +
    `${assetCommas(receive, row.tokenDecimals)} ${rowSymbol(row)} on Fazer. Claim it to your Fazer wallet or an external wallet ` +
    `within ${hours} hours before it auto-refunds.`;
  const result = await telegramSendMessage(deps.botToken, sendMessageBody(chatId, text, { buttons }), deps.fetchImpl);
  await db
    .update(payments)
    .set({
      recipientDmStatus: result.sent ? "delivered" : "unreachable",
      ...(result.messageId !== undefined ? { recipientDmMessageId: result.messageId } : {}),
    })
    .where(eq(payments.id, row.id));
}

/**
 * Drops the inline keyboard from a recipient's claim DM once the payment closes (claimed/refunded),
 * so nobody can tap a dead Claim button. Best-effort: a message too old to edit is simply left.
 */
export async function clearTelegramDmClaimButtons(
  db: Database,
  row: typeof payments.$inferSelect,
  deps: { botToken: string; fetchImpl?: typeof fetch },
): Promise<void> {
  if (row.recipientPlatform !== "telegram" || !row.recipientDmMessageId) return;
  const chatId = isTelegramUsernameAccountId(row.recipientAccountId)
    ? row.boundTelegramUserId
    : telegramNumericUserId(row.recipientAccountId);
  if (!chatId) return;
  await telegramEditMessageReplyMarkup(deps.botToken, chatId, row.recipientDmMessageId, [], deps.fetchImpl);
  await db.update(payments).set({ recipientDmMessageId: null }).where(eq(payments.id, row.id));
}

/**
 * Concise confirmation DMs to both parties once a Telegram escrow is claimed on-chain. The recipient's
 * chat is their numeric ID (direct or bound); the sender's is their linked Telegram identity. Missing
 * chats and 403s are ignored, either party may never have started the bot.
 */
export async function notifyTelegramClaimParties(
  db: Database,
  row: typeof payments.$inferSelect,
  deps: { botToken: string; site: string; fetchImpl?: typeof fetch },
): Promise<void> {
  // A "Claimed" DM may only ever describe an on-chain-confirmed row; anything else stays silent.
  if (row.recipientPlatform !== "telegram" || row.route !== "escrow" || row.status !== "claimed") return;
  const send = deps.fetchImpl ?? fetch;
  const receive = assetCommas(row.amountUnits - row.feeUnits, row.tokenDecimals);
  const symbol = rowSymbol(row);
  const sender = await senderHandle(db, row);
  const txHash = row.claimBridgeTxHash ?? row.claimTxHash;
  const explorerUrl = txHash ? txUrl(txHash, primaryChainIdForMode(row.networkMode), row.networkMode) : null;
  const shortTxHash = txHash ? `${txHash.slice(0, 10)}...${txHash.slice(-6)}` : null;

  // A @username payment's chat is the bound numeric ID; a numeric payment's is the ID itself.
  const recipientChat = isTelegramUsernameAccountId(row.recipientAccountId)
    ? row.boundTelegramUserId
    : telegramNumericUserId(row.recipientAccountId);
  if (recipientChat) {
    const receiptLines = [
      `<b>✅ Claimed ${escapeHtml(receive)} ${escapeHtml(symbol)}</b>`,
      "",
      `From: @${escapeHtml(sender.replace(/^@/, ""))}`,
    ];
    if (row.claimedTo) receiptLines.push(`To: <code>${escapeHtml(row.claimedTo)}</code>`);
    if (txHash && explorerUrl && shortTxHash) {
      receiptLines.push(`Tx: <a href="${escapeHtml(explorerUrl)}">${escapeHtml(shortTxHash)}</a>`);
    } else if (txHash && shortTxHash) {
      receiptLines.push(`Tx: <code>${escapeHtml(shortTxHash)}</code>`);
    }
    const r = await telegramSendMessage(
      deps.botToken,
      sendMessageBody(recipientChat, receiptLines.join("\n"), {
        buttons: [[{ text: "Open Fazer", web_app: { url: deps.site } }]],
        parseMode: "HTML",
      }),
      send,
    );
    if (!r.sent && r.status !== 403) log.warn("claim receipt DM failed", { paymentId: row.id, status: r.status });
  }

  const [ident] = await db
    .select({ accountId: identities.accountId })
    .from(identities)
    .where(
      and(eq(identities.userId, row.senderUserId), eq(identities.platform, "telegram"), isNull(identities.unlinkedAt)),
    )
    .limit(1);
  if (ident?.accountId) {
    await telegramSendMessage(
      deps.botToken,
      sendMessageBody(ident.accountId, `Your ${receive} ${symbol} payment to @${row.recipientHandle.replace(/^@/, "")} was claimed.`, {
        buttons: [[{ text: "Open Fazer", web_app: { url: deps.site } }]],
      }),
      send,
    );
  }
}

/**
 * What the sender sees when their escrow payment refunds: a deduplicated in-app notification (the
 * same dedupeKey every transition path uses, so the indexer, the relay sync and the QStash job
 * can never notify twice), plus a Telegram DM when the sender has a linked Telegram account. The
 * full deposit comes back - amount plus fee - since refund() pays d.sender on-chain.
 */
export type RefundNotificationRow = Pick<
  typeof payments.$inferSelect,
  "id" | "senderUserId" | "networkMode" | "amountUnits" | "feeUnits" | "recipientHandle" | "recipientPlatform" | "recipientAccountId"
> & { tokenSymbol?: string | null; tokenDecimals?: number | null };

export async function notifySenderRefunded(db: Database, row: RefundNotificationRow): Promise<void> {
  // A refunded X escrow leaves the public profile's pending list: drop its cached answer.
  if (row.recipientPlatform === "x") {
    invalidateXProfilePublicCacheSafe({
      networkMode: row.networkMode,
      handle: row.recipientHandle,
      xUserId: row.recipientAccountId,
    });
  }
  const amount = assetCommas(row.amountUnits - row.feeUnits, row.tokenDecimals);
  const recipient = `@${row.recipientHandle.replace(/^@/, "")} on ${PLATFORM_INFO[row.recipientPlatform].name}`;
  const text = `Your ${amount} ${rowSymbol(row)} transfer to ${recipient} expired unclaimed and has been refunded to your wallet.`;
  await notifySafe(db, {
    userId: row.senderUserId,
    networkMode: row.networkMode,
    type: "payment",
    title: "Payment Refunded",
    body: text,
    dedupeKey: `payment:refunded:${row.id}`,
  });

  try {
    const [ident] = await db
      .select({ accountId: identities.accountId })
      .from(identities)
      .where(and(eq(identities.userId, row.senderUserId), eq(identities.platform, "telegram"), isNull(identities.unlinkedAt)))
      .limit(1);
    if (!ident?.accountId) return;
    const r = await telegramSendMessage(
      telegramBotToken(),
      sendMessageBody(ident.accountId, text, { buttons: [[{ text: "Open Fazer", web_app: { url: authEnv().BETTER_AUTH_URL } }]] }),
    );
    if (!r.sent && r.status !== 403) log.warn("refund DM failed", { paymentId: row.id, status: r.status });
  } catch (error) {
    // No linked Telegram or a blocked bot chat must never fail the refund sync.
    log.warn("refund sender telegram push skipped", { paymentId: row.id, error: error instanceof Error ? error.message : String(error) });
  }
}
