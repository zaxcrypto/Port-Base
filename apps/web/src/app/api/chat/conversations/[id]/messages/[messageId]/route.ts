import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { chatBookmarks, chatMessageDeletions, chatMessages } from "@/db/schema";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { publishChatEvent } from "@/lib/chat-events";
import { getConversationParticipants, isBlockedBetween } from "@/lib/chat-server";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const uuidSchema = z.string().uuid();

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("edit"),
    ciphertext: z.string().min(4).max(32_768),
    iv: z.string().min(8).max(64),
  }),
  z.object({
    action: z.literal("pin"),
    isPinned: z.boolean(),
  }),
  z.object({
    action: z.literal("bookmark"),
    isBookmarked: z.boolean(),
  }),
]);

/**
 * PATCH /api/chat/conversations/[id]/messages/[messageId]
 * Supports editing ciphertext (sender only), pinning/unpinning, and per-user bookmarking.
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string; messageId: string }> }) {
  return guarded("chat/message:patch", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-msg-patch:${user.id}`, 60);
    if (limited) return limited;

    const { id: conversationId, messageId } = await context.params;
    if (!uuidSchema.safeParse(conversationId).success || !uuidSchema.safeParse(messageId).success) {
      return apiError(400, "BAD_REQUEST", "Invalid ID");
    }

    const raw = await request.json().catch(() => null);
    const parsed = patchSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    const database = db();
    const lockBlock = await requireAppLockReadAccess(database, request, user.id);
    if (lockBlock) return lockBlock;
    const partRows = await getConversationParticipants(database, conversationId);
    if (!partRows.some((r) => r.userId === user.id)) {
      return apiError(403, "UNAUTHORIZED", "Not a participant");
    }

    const [msg] = await database
      .select()
      .from(chatMessages)
      .where(and(eq(chatMessages.id, messageId), eq(chatMessages.conversationId, conversationId)))
      .limit(1);
    if (!msg) return apiError(404, "NOT_FOUND", "Message not found");

    const peerId = partRows.find((r) => r.userId !== user.id)?.userId ?? null;
    const targets = peerId ? [user.id, peerId] : [user.id];

    if (parsed.data.action === "edit") {
      if (peerId && (await isBlockedBetween(database, user.id, peerId))) {
        return apiError(403, "UNAUTHORIZED", "You cannot edit messages in a blocked conversation");
      }
      if (msg.senderId !== user.id) return apiError(403, "UNAUTHORIZED", "Only the sender can edit a message");
      if (msg.deletedAt) return apiError(400, "BAD_REQUEST", "Cannot edit a deleted message");
      const now = new Date();
      await database
        .update(chatMessages)
        .set({ ciphertext: parsed.data.ciphertext, iv: parsed.data.iv, editedAt: now })
        .where(eq(chatMessages.id, messageId));

      await publishChatEvent(database, targets, {
        type: "message:edit",
        conversationId,
        messageId,
        userId: user.id,
        data: {
          ciphertext: parsed.data.ciphertext,
          iv: parsed.data.iv,
          editedAt: now.toISOString(),
        },
      });
      return Response.json({ ok: true, editedAt: now.toISOString() });
    }

    if (parsed.data.action === "pin") {
      if (peerId && (await isBlockedBetween(database, user.id, peerId))) {
        return apiError(403, "UNAUTHORIZED", "You cannot pin messages in a blocked conversation");
      }
      await database.update(chatMessages).set({ isPinned: parsed.data.isPinned }).where(eq(chatMessages.id, messageId));
      await publishChatEvent(database, targets, {
        type: "message:pin",
        conversationId,
        messageId,
        userId: user.id,
        data: { isPinned: parsed.data.isPinned },
      });
      return Response.json({ ok: true, isPinned: parsed.data.isPinned });
    }

    // Bookmark (per-user only)
    if (parsed.data.isBookmarked) {
      await database.insert(chatBookmarks).values({ userId: user.id, messageId }).onConflictDoNothing();
    } else {
      await database
        .delete(chatBookmarks)
        .where(and(eq(chatBookmarks.userId, user.id), eq(chatBookmarks.messageId, messageId)));
    }
    return Response.json({ ok: true, isBookmarked: parsed.data.isBookmarked });
  });
}

/**
 * DELETE /api/chat/conversations/[id]/messages/[messageId]?scope=me|everyone
 * - `everyone` (sender only): permanently wipes ciphertext & iv in Postgres and broadcasts delete.
 * - `me`: inserts a per-user tombstone so only caller hides it.
 */
export async function DELETE(request: Request, context: { params: Promise<{ id: string; messageId: string }> }) {
  return guarded("chat/message:delete", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`chat-msg-delete:${user.id}`, 60);
    if (limited) return limited;

    const { id: conversationId, messageId } = await context.params;
    if (!uuidSchema.safeParse(conversationId).success || !uuidSchema.safeParse(messageId).success) {
      return apiError(400, "BAD_REQUEST", "Invalid ID");
    }

    const scope = new URL(request.url).searchParams.get("scope") === "everyone" ? "everyone" : "me";
    const database = db();
    const lockBlock = await requireAppLockReadAccess(database, request, user.id);
    if (lockBlock) return lockBlock;
    const partRows = await getConversationParticipants(database, conversationId);
    if (!partRows.some((r) => r.userId === user.id)) {
      return apiError(403, "UNAUTHORIZED", "Not a participant");
    }

    const [msg] = await database
      .select()
      .from(chatMessages)
      .where(and(eq(chatMessages.id, messageId), eq(chatMessages.conversationId, conversationId)))
      .limit(1);
    if (!msg) return apiError(404, "NOT_FOUND", "Message not found");

    if (scope === "everyone") {
      if (msg.senderId !== user.id) return apiError(403, "UNAUTHORIZED", "Only the sender can delete for everyone");
      const now = new Date();
      await database
        .update(chatMessages)
        .set({ ciphertext: null, iv: null, deletedAt: now, isPinned: false })
        .where(eq(chatMessages.id, messageId));

      const peerId = partRows.find((r) => r.userId !== user.id)?.userId ?? null;
      await publishChatEvent(database, peerId ? [user.id, peerId] : [user.id], {
        type: "message:delete",
        conversationId,
        messageId,
        userId: user.id,
        data: { scope: "everyone", deletedAt: now.toISOString() },
      });
      return Response.json({ ok: true, scope: "everyone" });
    }

    await database.insert(chatMessageDeletions).values({ messageId, userId: user.id }).onConflictDoNothing();
    await publishChatEvent(database, [user.id], {
      type: "message:delete",
      conversationId,
      messageId,
      userId: user.id,
      data: { scope: "me" },
    });
    return Response.json({ ok: true, scope: "me" });
  });
}
