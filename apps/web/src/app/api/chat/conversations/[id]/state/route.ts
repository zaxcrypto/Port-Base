import { and, eq, isNull, ne } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { chatConversations, chatMessages, chatParticipants, chatSettings, CHAT_AUTO_DELETE_OPTIONS } from "@/db/schema";
import { publishChatEvent } from "@/lib/chat-events";
import { AUTO_DELETE_SECONDS, getConversationParticipants, getOrDefaultChatSettings, verifyLockPin } from "@/lib/chat-server";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const uuidSchema = z.string().uuid();

const stateSchema = z.object({
  action: z.enum(["clear", "delete", "read", "delivered"]).optional(),
  isPinned: z.boolean().optional(),
  isMuted: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  isLocked: z.boolean().optional(),
  /** Required inline when unlocking a conversation or deleting a locked one: the Chat Lock PIN. */
  lockPin: z.string().regex(/^\d{4,8}$/).optional(),
  autoDeleteTime: z.enum(CHAT_AUTO_DELETE_OPTIONS).optional(),
});

/**
 * PATCH /api/chat/conversations/[id]/state
 * Updates folder/privacy flags (pin, mute, archive, lock, disappearing timer), clears/deletes chat
 * for caller, or records read/delivered receipts (respecting reciprocal `sendReadReceipts`).
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  return guarded("chat/state:patch", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-state:${user.id}`, 120);
    if (limited) return limited;

    const { id: conversationId } = await context.params;
    if (!uuidSchema.safeParse(conversationId).success) {
      return apiError(400, "BAD_REQUEST", "Invalid conversation ID");
    }

    const raw = await request.json().catch(() => null);
    const parsed = stateSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    const database = db();
    const partRows = await getConversationParticipants(database, conversationId);
    const selfRow = partRows.find((r) => r.userId === user.id);
    if (!selfRow) {
      return apiError(403, "UNAUTHORIZED", "Not a participant");
    }
    const data = parsed.data;

    // Locking a chat only makes sense behind a Chat Lock PIN; without one the folder could never
    // be re-opened and the flag would orphan the conversation server-side.
    if (data.isLocked === true && !selfRow.isLocked) {
      const [settingsRow] = await database
        .select({ chatLockPinHash: chatSettings.chatLockPinHash })
        .from(chatSettings)
        .where(eq(chatSettings.userId, user.id))
        .limit(1);
      if (!settingsRow?.chatLockPinHash) {
        return apiError(400, "CHAT_LOCK_PIN_REQUIRED", "Set up a Chat Lock PIN in Chat Settings before locking chats");
      }
    }

    // Unlocking a conversation - or deleting a locked one, which would otherwise be the same thing
    // with extra steps - proves the Chat Lock PIN server-side. Without this gate the folder lock is
    // a client-side suggestion any session holder can flip off with one request.
    const needsLockPin =
      (data.isLocked === false && selfRow.isLocked) || (data.action === "delete" && selfRow.isLocked);
    if (needsLockPin) {
      const pinLimited = await limitRequest(`chat-lock-pin:${user.id}`, 5, 15 * 60_000);
      if (pinLimited) return pinLimited;
      const [settingsRow] = await database
        .select({ chatLockPinHash: chatSettings.chatLockPinHash })
        .from(chatSettings)
        .where(eq(chatSettings.userId, user.id))
        .limit(1);
      // No PIN hash means the account never armed Chat Lock, so there is nothing to verify against.
      if (settingsRow?.chatLockPinHash) {
        if (!data.lockPin || !verifyLockPin(data.lockPin, settingsRow.chatLockPinHash)) {
          return apiError(403, "PASSWORD_INVALID", "Incorrect Chat Lock PIN");
        }
      }
    }

    const peerId = partRows.find((r) => r.userId !== user.id)?.userId ?? null;
    const now = new Date();

    if (data.action === "clear") {
      await database
        .update(chatParticipants)
        .set({ clearedAt: now, lastReadAt: now, updatedAt: now })
        .where(and(eq(chatParticipants.conversationId, conversationId), eq(chatParticipants.userId, user.id)));
      await publishChatEvent(database, [user.id], {
        type: "conversation:state",
        conversationId,
        userId: user.id,
        data: { action: "clear" },
      });
      return Response.json({ ok: true, clearedAt: now.toISOString() });
    }

    if (data.action === "delete") {
      await database
        .update(chatParticipants)
        .set({ clearedAt: now, hiddenAt: now, isPinned: false, isArchived: false, isLocked: false, updatedAt: now })
        .where(and(eq(chatParticipants.conversationId, conversationId), eq(chatParticipants.userId, user.id)));
      await publishChatEvent(database, [user.id], {
        type: "conversation:state",
        conversationId,
        userId: user.id,
        data: { action: "delete" },
      });
      return Response.json({ ok: true });
    }

    if (data.action === "read") {
      await database
        .update(chatParticipants)
        .set({ lastReadAt: now, updatedAt: now })
        .where(and(eq(chatParticipants.conversationId, conversationId), eq(chatParticipants.userId, user.id)));

      if (peerId) {
        const [mySettings, peerSettings] = await Promise.all([
          getOrDefaultChatSettings(database, user.id),
          getOrDefaultChatSettings(database, peerId),
        ]);
        if (mySettings.sendReadReceipts && peerSettings.sendReadReceipts) {
          await database
            .update(chatMessages)
            .set({ readAt: now, deliveredAt: now })
            .where(
              and(
                eq(chatMessages.conversationId, conversationId),
                ne(chatMessages.senderId, user.id),
                isNull(chatMessages.readAt),
              ),
            );
          await publishChatEvent(database, [peerId], {
            type: "receipt:read",
            conversationId,
            userId: user.id,
            data: { readAt: now.toISOString() },
          });
        }
      }
      return Response.json({ ok: true, readAt: now.toISOString() });
    }

    if (data.action === "delivered") {
      await database
        .update(chatMessages)
        .set({ deliveredAt: now })
        .where(
          and(
            eq(chatMessages.conversationId, conversationId),
            ne(chatMessages.senderId, user.id),
            isNull(chatMessages.deliveredAt),
          ),
        );
      if (peerId) {
        await publishChatEvent(database, [peerId], {
          type: "receipt:delivered",
          conversationId,
          userId: user.id,
          data: { deliveredAt: now.toISOString() },
        });
      }
      return Response.json({ ok: true });
    }

    const patch: Partial<typeof chatParticipants.$inferInsert> = { updatedAt: now };
    if (typeof data.isPinned === "boolean") patch.isPinned = data.isPinned;
    if (typeof data.isMuted === "boolean") patch.isMuted = data.isMuted;
    if (typeof data.isArchived === "boolean") patch.isArchived = data.isArchived;
    if (typeof data.isLocked === "boolean") patch.isLocked = data.isLocked;

    if (Object.keys(patch).length > 1) {
      await database
        .update(chatParticipants)
        .set(patch)
        .where(and(eq(chatParticipants.conversationId, conversationId), eq(chatParticipants.userId, user.id)));
    }

    if (data.autoDeleteTime !== undefined) {
      const seconds = AUTO_DELETE_SECONDS[data.autoDeleteTime];
      await database
        .update(chatConversations)
        .set({ autoDeleteSeconds: seconds, updatedAt: now })
        .where(eq(chatConversations.id, conversationId));
      await publishChatEvent(database, peerId ? [user.id, peerId] : [user.id], {
        type: "conversation:update",
        conversationId,
        userId: user.id,
        data: { autoDeleteSeconds: seconds },
      });
    }

    return Response.json({ ok: true });
  });
}
