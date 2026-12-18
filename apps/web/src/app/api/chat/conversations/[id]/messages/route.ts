import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import {
  chatBookmarks,
  chatCalls,
  chatConversations,
  chatMessageDeletions,
  chatMessages,
  chatParticipants,
  fazerTransfers,
  profiles,
} from "@/db/schema";
import { isUserOnline, publishChatEvent } from "@/lib/chat-events";
import {
  AUTO_DELETE_SECONDS,
  decodeMessageCursor,
  encodeMessageCursor,
  getConversationParticipants,
  getOrDefaultChatSettings,
  isBlockedBetween,
} from "@/lib/chat-server";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { callInfo } from "@/lib/chat-calls";
import { readChatLockCookie, verifyChatLockCookie } from "@/lib/chat-lock-cookie";
import { txUrl } from "@/lib/explorer";
import { displayAssetAmount } from "@/lib/payments";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { notifySafe } from "@/lib/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const uuidSchema = z.string().uuid();
const MESSAGES_PAGE_SIZE = 20;
const MESSAGES_MAX_LIMIT = 50;

const messagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MESSAGES_MAX_LIMIT).optional(),
  before: z.string().max(200).optional(),
});

/** Validates ?limit/&before=, returns the decoded keyset cursor or an error message for a 400. */
export function parseMessagesQuery(
  searchParams: URLSearchParams,
): { limit: number; decoded: { createdAt: Date; id: string } | null } | { error: string } {
  const query = messagesQuerySchema.safeParse({
    limit: searchParams.get("limit") ?? undefined,
    before: searchParams.get("before") ?? undefined,
  });
  if (!query.success) {
    return { error: `limit must be between 1 and ${MESSAGES_MAX_LIMIT}` };
  }
  const decoded = query.data.before ? decodeMessageCursor(query.data.before) : null;
  if (query.data.before && !decoded) return { error: "Invalid message cursor" };
  return { limit: query.data.limit ?? MESSAGES_PAGE_SIZE, decoded };
}

const sendSchema = z.object({
  kind: z.enum(["text", "payment"]).optional().default("text"),
  ciphertext: z.string().min(4).max(32_768),
  iv: z.string().min(8).max(64),
  senderKeyVersion: z.number().int().min(1),
  recipientKeyVersion: z.number().int().min(1),
  clientId: z.string().min(4).max(128).optional(),
  replyToId: z.string().uuid().optional().nullable(),
  paymentTransferId: z.string().uuid().optional().nullable(),
});

/**
 * GET /api/chat/conversations/[id]/messages
 * Returns encrypted messages visible to caller (respecting clearedAt, per-user deletions,
 * disappearing message expiry, bookmarks, and reciprocal read receipts).
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return guarded("chat/messages:get", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-msg-get:${user.id}`, 120);
    if (limited) return limited;

    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const { id: conversationId } = await context.params;
    if (!uuidSchema.safeParse(conversationId).success) {
      return apiError(400, "BAD_REQUEST", "Invalid conversation ID");
    }

    const parsed = parseMessagesQuery(new URL(request.url).searchParams);
    if ("error" in parsed) return apiError(400, "BAD_REQUEST", parsed.error);
    const { limit, decoded } = parsed;

    const database = db();
    const partRows = await getConversationParticipants(database, conversationId);
    const participant = partRows.find((r) => r.userId === user.id) ?? null;
    if (!participant) return apiError(403, "UNAUTHORIZED", "Not a participant of this conversation");

    const peerId = partRows.find((r) => r.userId !== user.id)?.userId ?? null;
    const [mySettings, peerSettings] = await Promise.all([
      getOrDefaultChatSettings(database, user.id),
      peerId ? getOrDefaultChatSettings(database, peerId) : Promise.resolve(null),
    ]);
    if (participant.isLocked && mySettings.hasLockPin && !verifyChatLockCookie(readChatLockCookie(request), user.id)) {
      return apiError(423, "CHAT_LOCKED", "Unlock Locked Chats with your Chat Lock PIN");
    }
    const showReadReceipts = mySettings.sendReadReceipts && (peerSettings?.sendReadReceipts ?? true);

    const now = new Date();
    const filters = [
      eq(chatMessages.conversationId, conversationId),
      or(isNull(chatMessages.expiresAt), gt(chatMessages.expiresAt, now)),
      sql`not exists (
        select 1 from ${chatMessageDeletions} d
        where d.message_id = ${chatMessages.id} and d.user_id = ${user.id}
      )`,
    ];
    if (participant.clearedAt) {
      filters.push(gt(chatMessages.createdAt, participant.clearedAt));
    }
    if (decoded) {
      // Keyset: rows strictly older than (cursorTs, cursorId).
      filters.push(
        or(
          lt(chatMessages.createdAt, decoded.createdAt),
          and(eq(chatMessages.createdAt, decoded.createdAt), lt(chatMessages.id, decoded.id)),
        )!,
      );
    }

    // Fetch one extra row so we know whether an older page exists.
    const rows = await database
      .select()
      .from(chatMessages)
      .where(and(...filters))
      .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const oldest = page[page.length - 1];
    const nextCursor = hasMore && oldest ? encodeMessageCursor(oldest.createdAt, oldest.id) : null;
    const chronological = page.reverse();
    const msgIds = chronological.map((m) => m.id);
    const transferIds = chronological
      .map((m) => m.paymentTransferId)
      .filter((tid): tid is string => Boolean(tid));
    const callIds = chronological
      .map((m) => m.callId)
      .filter((cid): cid is string => Boolean(cid));

    const [bookmarkRows, transferRows, callRows] = await Promise.all([
      msgIds.length > 0
        ? database
            .select({ messageId: chatBookmarks.messageId })
            .from(chatBookmarks)
            .where(and(eq(chatBookmarks.userId, user.id), inArray(chatBookmarks.messageId, msgIds)))
        : Promise.resolve([]),
      transferIds.length > 0
        ? database
            .select({
              id: fazerTransfers.id,
              amountUnits: fazerTransfers.amountUnits,
              chain: fazerTransfers.chain,
              networkMode: fazerTransfers.networkMode,
              status: fazerTransfers.status,
              txHash: fazerTransfers.txHash,
              tokenSymbol: fazerTransfers.tokenSymbol,
              tokenDecimals: fazerTransfers.tokenDecimals,
              senderUserId: fazerTransfers.senderUserId,
              recipientUserId: fazerTransfers.recipientUserId,
            })
            .from(fazerTransfers)
            .where(inArray(fazerTransfers.id, transferIds))
        : Promise.resolve([]),
      callIds.length > 0
        ? database.select().from(chatCalls).where(inArray(chatCalls.id, callIds))
        : Promise.resolve([]),
    ]);

    const bookmarkedSet = new Set(bookmarkRows.map((b) => b.messageId));
    const transferMap = new Map(transferRows.map((t) => [t.id, t]));
    const callMap = new Map(callRows.map((c) => [c.id, c]));

    return Response.json({
      messages: chronological.map((m) => {
        const rawTr = m.paymentTransferId ? transferMap.get(m.paymentTransferId) : undefined;
        // A payment card renders only when the transfer is the message sender paying exactly the
        // other participant of this 1:1 conversation - anything else is a spoofed reference.
        const otherParty = partRows.find((r) => r.userId !== m.senderId)?.userId ?? null;
        const tr = rawTr && rawTr.senderUserId === m.senderId && rawTr.recipientUserId === otherParty ? rawTr : undefined;
        const verifiedTx = tr?.txHash && /^0x[0-9a-fA-F]{64}$/.test(tr.txHash) ? tr.txHash : "";
        return {
          id: m.id,
          conversationId: m.conversationId,
          senderId: m.senderId,
          kind: m.kind,
          ciphertext: m.deletedAt ? null : m.ciphertext,
          iv: m.deletedAt ? null : m.iv,
          senderKeyVersion: m.senderKeyVersion,
          recipientKeyVersion: m.recipientKeyVersion,
          clientId: m.clientId,
          replyToId: m.replyToId,
          isPinned: m.isPinned,
          isBookmarked: bookmarkedSet.has(m.id),
          deliveredAt: m.deliveredAt?.toISOString() ?? null,
          readAt: showReadReceipts ? (m.readAt?.toISOString() ?? null) : null,
          editedAt: m.editedAt?.toISOString() ?? null,
          deletedAt: m.deletedAt?.toISOString() ?? null,
          expiresAt: m.expiresAt?.toISOString() ?? null,
          createdAt: m.createdAt.toISOString(),
          call: m.callId && callMap.has(m.callId) ? callInfo(callMap.get(m.callId)!) : null,
          payment: tr
            ? {
                amount:
                  tr.tokenSymbol === "USDC"
                    ? (Number(tr.amountUnits) / 1_000_000).toFixed(2)
                    : displayAssetAmount(tr.amountUnits, tr.tokenDecimals),
                token: tr.tokenSymbol,
                network: tr.networkMode === "testnet" ? "Arc Testnet" : "Base",
                networkMode: tr.networkMode,
                status: tr.status === "completed" ? "completed" : "pending",
                txRef: tr.txHash ?? "",
                explorerUrl: verifiedTx ? txUrl(verifiedTx, tr.chain, tr.networkMode) : null,
                transferId: tr.id,
              }
            : null,
        };
      }),
      nextCursor,
    });
  });
}

/**
 * POST /api/chat/conversations/[id]/messages
 * Persists an E2EE ciphertext envelope and pushes it in real time via PG LISTEN/NOTIFY + SSE.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return guarded("chat/messages:post", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-msg-send:${user.id}`, 120);
    if (limited) return limited;

    const { id: conversationId } = await context.params;
    if (!uuidSchema.safeParse(conversationId).success) {
      return apiError(400, "BAD_REQUEST", "Invalid conversation ID");
    }

    const raw = await request.json().catch(() => null);
    const parsed = sendSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    const database = db();
    const partRows = await getConversationParticipants(database, conversationId);
    const participant = partRows.find((r) => r.userId === user.id) ?? null;
    if (!participant) return apiError(403, "UNAUTHORIZED", "Not a participant of this conversation");

    const peerId = partRows.find((r) => r.userId !== user.id)?.userId ?? null;
    if (!peerId) return apiError(404, "NOT_FOUND", "Conversation peer not found");

    if (await isBlockedBetween(database, user.id, peerId)) {
      return apiError(403, "UNAUTHORIZED", "You cannot send messages to this user");
    }

    // A payment card is a claim that money moved inside THIS conversation: the transfer must be
    // from the sender to exactly this peer, in this network mode - anything less lets a dust
    // transfer to anyone pose as a payment to the person reading the card.
    let paymentPayload: {
      amount: string;
      token: "USDC" | "EURC";
      network: string;
      status: "completed" | "pending";
      txRef: string;
    } | null = null;
    if (parsed.data.paymentTransferId) {
      const networkMode = networkModeFromRequest(request);
      const [tr] = await database
        .select()
        .from(fazerTransfers)
        .where(
          and(
            eq(fazerTransfers.id, parsed.data.paymentTransferId),
            eq(fazerTransfers.senderUserId, user.id),
            eq(fazerTransfers.recipientUserId, peerId),
            eq(fazerTransfers.networkMode, networkMode),
          ),
        )
        .limit(1);
      if (!tr) return apiError(400, "BAD_REQUEST", "Invalid payment transfer reference");
      paymentPayload = {
        amount: (Number(tr.amountUnits) / 1_000_000).toFixed(2),
        token: "USDC",
        network: tr.chain,
        status: tr.status === "completed" ? "completed" : "pending",
        txRef: tr.txHash ?? "",
      };
    }

    const now = new Date();
    const [conv] = await database
      .select({ autoDeleteSeconds: chatConversations.autoDeleteSeconds })
      .from(chatConversations)
      .where(eq(chatConversations.id, conversationId))
      .limit(1);
    const [mySettings, peerSettings, senderProfile] = await Promise.all([
      getOrDefaultChatSettings(database, user.id),
      getOrDefaultChatSettings(database, peerId),
      database
        .select({ displayName: profiles.displayName, username: profiles.username, avatarUrl: profiles.avatarUrl })
        .from(profiles)
        .where(eq(profiles.userId, user.id))
        .limit(1)
        .then((rows) => rows[0]),
    ]);

    // Effective disappearing timer: shortest active timer among conversation, sender, or recipient
    const candidateTimers = [
      conv?.autoDeleteSeconds ?? null,
      AUTO_DELETE_SECONDS[mySettings.autoDeleteTime],
      AUTO_DELETE_SECONDS[peerSettings.autoDeleteTime],
    ].filter((v): v is number => typeof v === "number" && v > 0);
    const effectiveSeconds = candidateTimers.length > 0 ? Math.min(...candidateTimers) : null;
    const expiresAt = effectiveSeconds ? new Date(now.getTime() + effectiveSeconds * 1000) : null;
    const deliveredAt = isUserOnline(peerId) ? now : null;

    // Idempotent insert if clientId already exists
    if (parsed.data.clientId) {
      const [existing] = await database
        .select()
        .from(chatMessages)
        .where(and(eq(chatMessages.conversationId, conversationId), eq(chatMessages.clientId, parsed.data.clientId)))
        .limit(1);
      if (existing) {
        return Response.json({
          message: {
            id: existing.id,
            conversationId: existing.conversationId,
            senderId: existing.senderId,
            kind: existing.kind,
            ciphertext: existing.ciphertext,
            iv: existing.iv,
            senderKeyVersion: existing.senderKeyVersion,
            recipientKeyVersion: existing.recipientKeyVersion,
            clientId: existing.clientId,
            replyToId: existing.replyToId,
            isPinned: existing.isPinned,
            isBookmarked: false,
            deliveredAt: existing.deliveredAt?.toISOString() ?? null,
            readAt: existing.readAt?.toISOString() ?? null,
            editedAt: existing.editedAt?.toISOString() ?? null,
            deletedAt: existing.deletedAt?.toISOString() ?? null,
            expiresAt: existing.expiresAt?.toISOString() ?? null,
            createdAt: existing.createdAt.toISOString(),
            payment: paymentPayload,
          },
        });
      }
    }

    const [inserted] = await database
      .insert(chatMessages)
      .values({
        conversationId,
        senderId: user.id,
        kind: parsed.data.kind,
        ciphertext: parsed.data.ciphertext,
        iv: parsed.data.iv,
        senderKeyVersion: parsed.data.senderKeyVersion,
        recipientKeyVersion: parsed.data.recipientKeyVersion,
        clientId: parsed.data.clientId ?? null,
        replyToId: parsed.data.replyToId ?? null,
        paymentTransferId: parsed.data.paymentTransferId ?? null,
        deliveredAt,
        expiresAt,
        createdAt: now,
      })
      .returning();

    await Promise.all([
      database
        .update(chatConversations)
        .set({ lastMessageAt: now, updatedAt: now })
        .where(eq(chatConversations.id, conversationId)),
      database
        .update(chatParticipants)
        .set({ hiddenAt: null, updatedAt: now })
        .where(eq(chatParticipants.conversationId, conversationId)),
      database
        .update(chatParticipants)
        .set({ lastReadAt: now, updatedAt: now })
        .where(and(eq(chatParticipants.conversationId, conversationId), eq(chatParticipants.userId, user.id))),
    ]);

    const messageDto = {
      id: inserted.id,
      conversationId: inserted.conversationId,
      senderId: inserted.senderId,
      kind: inserted.kind,
      ciphertext: inserted.ciphertext,
      iv: inserted.iv,
      senderKeyVersion: inserted.senderKeyVersion,
      recipientKeyVersion: inserted.recipientKeyVersion,
      clientId: inserted.clientId,
      replyToId: inserted.replyToId,
      isPinned: inserted.isPinned,
      isBookmarked: false,
      deliveredAt: inserted.deliveredAt?.toISOString() ?? null,
      readAt: null,
      editedAt: null,
      deletedAt: null,
      expiresAt: inserted.expiresAt?.toISOString() ?? null,
      createdAt: inserted.createdAt.toISOString(),
      payment: paymentPayload,
    };

    const senderName = senderProfile?.displayName || senderProfile?.username || "Fazer user";
    await publishChatEvent(database, [user.id, peerId], {
      type: "message:new",
      conversationId,
      messageId: inserted.id,
      userId: user.id,
      data: {
        message: messageDto,
        sender: { id: user.id, name: senderName, avatar: senderProfile?.avatarUrl ?? null },
      },
    });

    const peerRow = partRows.find((r) => r.userId === peerId) ?? null;
    const peerNotifEnabled =
      parsed.data.kind === "payment"
        ? peerSettings.paymentNotifications !== false
        : peerSettings.chatNotifications !== false;
    if (peerNotifEnabled && !peerRow?.isMuted) {
      const lockedForPeer = Boolean(peerRow?.isLocked);
      await notifySafe(database, {
        userId: peerId,
        type: "system",
        title: lockedForPeer ? "Fazer" : senderName,
        body: lockedForPeer ? "New locked message" : "sent you a message",
        dedupeKey: `chat-message:${conversationId}:${peerId}`,
        replaceOnConflict: true,
        metadata: {
          category: "chat",
          actionUrl: `/chat?conversation=${conversationId}`,
          actionLabel: "Open Chat",
          conversationId,
          sender: lockedForPeer
            ? { userId: "", name: "", username: "", avatarUrl: null }
            : {
                userId: user.id,
                name: senderName,
                username: senderProfile?.username,
                avatarUrl: senderProfile?.avatarUrl ?? null,
              },
          status: "New message",
        },
        pushTag: `chat-${conversationId}`,
        pushTopic: `chat-${conversationId}`,
        pushUrgency: "high",
        pushTtlSeconds: 300,
        pushSuppressWhenVisible: true,
      });
    }

    return Response.json({ message: messageDto }, { status: 201 });
  });
}
