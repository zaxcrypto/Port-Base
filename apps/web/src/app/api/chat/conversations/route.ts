export const maxDuration = 10;

import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import {
  chatCalls,
  chatConversations,
  chatMessageDeletions,
  chatMessages,
  chatParticipants,
  chatSettings,
  fazerTransfers,
  profiles,
  users,
} from "@/db/schema";
import { callInfo } from "@/lib/chat-calls";
import {
  directConversationKey,
  getBlockedUserIds,
  getOrDefaultChatSettings,
  hydrateChatPeers,
  isBlockedBetween,
} from "@/lib/chat-server";
import { apiError, badRequest, guarded } from "@/lib/http";
import { displayAssetAmount } from "@/lib/payments";
import { normalizeUsername } from "@/lib/profiles";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { readChatLockCookie, verifyChatLockCookie } from "@/lib/chat-lock-cookie";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const createSchema = z
  .object({
    peerUserId: z.string().min(1).max(128).optional(),
    peerUsername: z.string().min(1).max(40).optional(),
  })
  .refine((v) => Boolean(v.peerUserId || v.peerUsername), {
    message: "Provide peerUserId or peerUsername",
  });

/**
 * GET /api/chat/conversations
 * Lists all visible E2EE 1-on-1 conversations for the signed-in user with peer public keys,
 * reciprocal online status, unread count, and latest encrypted message envelope.
 */
export async function GET(request: Request) {
  return guarded("chat/conversations:get", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`chat-convs-list:${user.id}`, 60);
    if (limited) return limited;

    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const database = db();
    const now = new Date();
    const [mySettings, blockedIds, myParts] = await Promise.all([
      getOrDefaultChatSettings(database, user.id),
      getBlockedUserIds(database, user.id),
      database.select().from(chatParticipants).where(eq(chatParticipants.userId, user.id)),
    ]);

    if (myParts.length === 0) {
      return Response.json({ conversations: [] });
    }

    const convIds = myParts.map((p) => p.conversationId);
    const [convRows, allParts] = await Promise.all([
      database.select().from(chatConversations).where(inArray(chatConversations.id, convIds)),
      database.select().from(chatParticipants).where(inArray(chatParticipants.conversationId, convIds)),
    ]);

    const convById = new Map(convRows.map((c) => [c.id, c]));
    const peerIdByConv = new Map<string, string>();
    for (const p of allParts) {
      if (p.userId !== user.id) peerIdByConv.set(p.conversationId, p.userId);
    }

    const peerMap = await hydrateChatPeers(database, [...peerIdByConv.values()], mySettings.showOnlineStatus);
    const blockedSet = new Set(blockedIds);

    // Keep only visible conversations: known peer + not hidden without a newer message.
    const visible = myParts.flatMap((part) => {
      const conv = convById.get(part.conversationId);
      const peerId = peerIdByConv.get(part.conversationId);
      const peer = peerId ? peerMap.get(peerId) : undefined;
      if (!conv || !peerId || !peer) return [];
      if (part.hiddenAt && (!conv.lastMessageAt || conv.lastMessageAt <= part.hiddenAt)) return [];
      return [{ part, conv, peerId, peer }];
    });
    if (visible.length === 0) {
      return Response.json({ conversations: [] });
    }

    // Batched hydration (was 2-3 queries per conversation, N+1 on every inbox refresh):
    //  - latest visible message per conv: one DISTINCT ON scan
    //  - unread counts per conv: one grouped scan
    //  - payment previews for latest messages: one IN-list lookup
    const notDeletedForMe = sql`not exists (
      select 1 from ${chatMessageDeletions} d
      where d.message_id = ${chatMessages.id} and d.user_id = ${user.id}
    )`;
    const notExpired = or(isNull(chatMessages.expiresAt), gt(chatMessages.expiresAt, now));
    const visibleConvFilter = (cutoff: (part: (typeof visible)[number]["part"]) => Date | null) =>
      or(
        ...visible.map(({ part, conv }) => {
          const at = cutoff(part);
          return at
            ? and(eq(chatMessages.conversationId, conv.id), gt(chatMessages.createdAt, at))
            : eq(chatMessages.conversationId, conv.id);
        }),
      );

    const [latestRows, unreadRows] = await Promise.all([
      database
        .selectDistinctOn([chatMessages.conversationId], {
          conversationId: chatMessages.conversationId,
          id: chatMessages.id,
          senderId: chatMessages.senderId,
          kind: chatMessages.kind,
          ciphertext: chatMessages.ciphertext,
          iv: chatMessages.iv,
          senderKeyVersion: chatMessages.senderKeyVersion,
          recipientKeyVersion: chatMessages.recipientKeyVersion,
          deletedAt: chatMessages.deletedAt,
          editedAt: chatMessages.editedAt,
          createdAt: chatMessages.createdAt,
          paymentTransferId: chatMessages.paymentTransferId,
          callId: chatMessages.callId,
        })
        .from(chatMessages)
        .where(and(visibleConvFilter((part) => part.clearedAt ?? null), notExpired, notDeletedForMe))
        .orderBy(chatMessages.conversationId, desc(chatMessages.createdAt), desc(chatMessages.id)),
      database
        .select({ conversationId: chatMessages.conversationId, count: sql<number>`count(*)::int` })
        .from(chatMessages)
        .where(
          and(
            // unread honours both clearedAt and lastReadAt, i.e. createdAt > the later of the two
            visibleConvFilter((part) => {
              const cleared = part.clearedAt?.getTime() ?? -Infinity;
              const read = part.lastReadAt?.getTime() ?? -Infinity;
              const cutoff = Math.max(cleared, read);
              return Number.isFinite(cutoff) ? new Date(cutoff) : null;
            }),
            ne(chatMessages.senderId, user.id),
            isNull(chatMessages.deletedAt),
            notExpired,
            notDeletedForMe,
          ),
        )
        .groupBy(chatMessages.conversationId),
    ]);

    const latestByConv = new Map(latestRows.map((r) => [r.conversationId, r]));
    const unreadByConv = new Map(unreadRows.map((r) => [r.conversationId, r.count]));

    const paymentTransferIds = [
      ...new Set(latestRows.map((r) => r.paymentTransferId).filter((id): id is string => Boolean(id))),
    ];
    const callIds = [
      ...new Set(latestRows.map((r) => r.callId).filter((id): id is string => Boolean(id))),
    ];
    const [transferRows, callRows] = await Promise.all([
      paymentTransferIds.length > 0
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
            })
            .from(fazerTransfers)
            .where(inArray(fazerTransfers.id, paymentTransferIds))
        : Promise.resolve([]),
      callIds.length > 0
        ? database.select().from(chatCalls).where(inArray(chatCalls.id, callIds))
        : Promise.resolve([]),
    ]);
    const transferById = new Map(transferRows.map((tr) => [tr.id, tr]));
    const callById = new Map(callRows.map((c) => [c.id, c]));

    // Locked chats hide their previews until the Chat Lock PIN cookie proves this session unlocked.
    const chatLockUnlocked = !mySettings.hasLockPin || verifyChatLockCookie(readChatLockCookie(request), user.id);

    const conversations = visible
      .map(({ part, conv, peer }) => {
        const latest = latestByConv.get(conv.id);
        const tr = latest?.paymentTransferId ? transferById.get(latest.paymentTransferId) : undefined;
        const latestPayment = tr
          ? {
              amount:
                tr.tokenSymbol === "USDC"
                  ? (Number(tr.amountUnits) / 1_000_000).toFixed(2)
                  : displayAssetAmount(tr.amountUnits, tr.tokenDecimals),
              token: tr.tokenSymbol,
              network: tr.networkMode === "testnet" ? "Arc Testnet" : "Base",
              networkMode: tr.networkMode,
              status: tr.status === "completed" ? ("completed" as const) : ("pending" as const),
              txRef: tr.txHash ?? "",
              transferId: tr.id,
            }
          : null;

        return {
          id: conv.id,
          friend: {
            ...peer,
            isBlocked: blockedSet.has(peer.userId),
          },
          isPinned: part.isPinned,
          isMuted: part.isMuted,
          isArchived: part.isArchived,
          isLocked: part.isLocked,
          autoDeleteSeconds: conv.autoDeleteSeconds,
          unreadCount: unreadByConv.get(conv.id) ?? 0,
          lastMessageAt: (latest?.createdAt ?? conv.lastMessageAt ?? conv.createdAt).toISOString(),
          latestMessage: part.isLocked && !chatLockUnlocked
            ? null
            : latest
            ? {
                id: latest.id,
                senderId: latest.senderId,
                kind: latest.kind,
                ciphertext: latest.ciphertext,
                iv: latest.iv,
                senderKeyVersion: latest.senderKeyVersion,
                recipientKeyVersion: latest.recipientKeyVersion,
                deletedAt: latest.deletedAt?.toISOString() ?? null,
                editedAt: latest.editedAt?.toISOString() ?? null,
                createdAt: latest.createdAt.toISOString(),
                payment: latestPayment,
                call: latest.callId && callById.has(latest.callId) ? callInfo(callById.get(latest.callId)!) : null,
              }
            : null,
        };
      })
      .sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt);
      });

    return Response.json({ conversations });
  });
}

/**
 * POST /api/chat/conversations
 * Creates or retrieves a 1-on-1 E2EE conversation with another Fazer user.
 */
export async function POST(request: Request) {
  return guarded("chat/conversations:post", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-conv-create:${user.id}`, 30);
    if (limited) return limited;

    const raw = await request.json().catch(() => null);
    const parsed = createSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    const database = db();
    let peerUserId = parsed.data.peerUserId;

    if (!peerUserId && parsed.data.peerUsername) {
      const normalized = normalizeUsername(parsed.data.peerUsername);
      const [prof] = await database
        .select({ userId: profiles.userId })
        .from(profiles)
        .where(sql`lower(${profiles.username}) = ${normalized}`)
        .limit(1);
      if (!prof) return apiError(404, "NOT_FOUND", "Fazer user not found");
      peerUserId = prof.userId;
    }

    if (!peerUserId) return apiError(400, "BAD_REQUEST", "Invalid recipient");
    if (peerUserId === user.id) return apiError(400, "BAD_REQUEST", "You cannot start a chat with yourself");

    const [peerUser] = await database.select({ id: users.id }).from(users).where(eq(users.id, peerUserId)).limit(1);
    if (!peerUser) return apiError(404, "NOT_FOUND", "Fazer user not found");

    if (await isBlockedBetween(database, user.id, peerUserId)) {
      return apiError(403, "UNAUTHORIZED", "You cannot message this user");
    }

    const directKey = directConversationKey(user.id, peerUserId);
    const now = new Date();

    const result = await database.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(chatConversations)
        .where(eq(chatConversations.directKey, directKey))
        .limit(1);

      let conv = existing;
      if (!conv) {
        // A brand-new conversation honours the peer's "New chats" privacy setting;
        // re-opening an existing direct conversation is idempotent and unaffected.
        const [peerPrivacy] = await tx
          .select({ newChatsFrom: chatSettings.newChatsFrom })
          .from(chatSettings)
          .where(eq(chatSettings.userId, peerUserId!))
          .limit(1);
        if ((peerPrivacy?.newChatsFrom ?? "everyone") === "nobody") {
          return { conv: null as typeof conv, blockedByPrivacy: true };
        }
        const [inserted] = await tx
          .insert(chatConversations)
          .values({ directKey, lastMessageAt: now })
          .onConflictDoNothing()
          .returning();
        conv =
          inserted ??
          (await tx.select().from(chatConversations).where(eq(chatConversations.directKey, directKey)).limit(1))[0]!;
      }

      await tx
        .insert(chatParticipants)
        .values([
          { conversationId: conv.id, userId: user.id },
          { conversationId: conv.id, userId: peerUserId! },
        ])
        .onConflictDoNothing();

      await tx
        .update(chatParticipants)
        .set({ hiddenAt: null, updatedAt: now })
        .where(and(eq(chatParticipants.conversationId, conv.id), eq(chatParticipants.userId, user.id)));

      return { conv, blockedByPrivacy: false };
    });

    if (result.blockedByPrivacy) {
      return apiError(403, "UNAUTHORIZED", "This user isn't accepting new chats");
    }
    const conversation = result.conv!;

    const mySettings = await getOrDefaultChatSettings(database, user.id);
    const peerMap = await hydrateChatPeers(database, [peerUserId], mySettings.showOnlineStatus);
    const peer = peerMap.get(peerUserId)!;

    return Response.json({
      conversation: {
        id: conversation.id,
        friend: { ...peer, isBlocked: false },
        isPinned: false,
        isMuted: false,
        isArchived: false,
        isLocked: false,
        autoDeleteSeconds: conversation.autoDeleteSeconds,
        unreadCount: 0,
        lastMessageAt: (conversation.lastMessageAt ?? conversation.createdAt).toISOString(),
        latestMessage: null,
      },
    });
  });
}
