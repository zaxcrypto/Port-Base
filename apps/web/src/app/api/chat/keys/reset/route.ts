import { and, desc, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import {
  chatBookmarks,
  chatConversations,
  chatKeyBackups,
  chatMessages,
  chatParticipants,
  chatSettings,
  chatUserKeys,
} from "@/db/schema";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { verifyLockPin } from "@/lib/chat-server";
import { publishChatEvent } from "@/lib/chat-events";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const resetSchema = z.object({
  publicKeyJwk: z.object({
    kty: z.literal("EC"),
    crv: z.literal("P-256"),
    x: z.string().min(20).max(128),
    y: z.string().min(20).max(128),
    ext: z.boolean().optional(),
  }),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/i),
  backup: z.object({
    encryptedPrivateKey: z.string().min(16).max(4096),
    iv: z.string().min(8).max(64),
    salt: z.string().min(8).max(64),
    iterations: z.number().int().min(100_000).max(2_000_000),
    // Same versioning as the primary keys route: absent means legacy v1.
    kdfVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  }),
});

/**
 * POST /api/chat/keys/reset
 * Forgot Chat PIN flow: rotates the user's E2EE identity keypair (`keyVersion + 1`),
 * wipes their own view of all previous encrypted chats/bookmarks/lock PIN cleanly,
 * keeps historical public keys so peers can still read pre-reset messages, and emits
 * a system notice + real-time `keys:rotated` event to active peers.
 */
export async function POST(request: Request) {
  return guarded("chat/keys/reset", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-keys-reset:${user.id}`, 5);
    if (limited) return limited;

    const raw = await request.json().catch(() => null);
    const parsed = resetSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    const database = db();
    const lockBlock = await requireAppLockReadAccess(database, request, user.id);
    if (lockBlock) return lockBlock;

    // Require current Chat Lock PIN before resetting keys when Chat Lock is enabled,
    // and never wipe chatLockPinHash here (removing Chat Lock stays in /api/chat/settings/lock-pin).
    const [existingSettings] = await database
      .select({ chatLockPinHash: chatSettings.chatLockPinHash })
      .from(chatSettings)
      .where(eq(chatSettings.userId, user.id))
      .limit(1);
    if (existingSettings?.chatLockPinHash) {
      const currentPin =
        raw && typeof raw === "object" && "currentPin" in raw && typeof (raw as { currentPin?: unknown }).currentPin === "string"
          ? (raw as { currentPin: string }).currentPin
          : null;
      if (!currentPin || !verifyLockPin(currentPin, existingSettings.chatLockPinHash)) {
        return apiError(423, "CHAT_LOCK_PIN_REQUIRED", "Verify your current Chat Lock PIN before resetting chat keys");
      }
    }
    const now = new Date();
    const fingerprint = parsed.data.fingerprint.toLowerCase();

    const { nextVersion, peerNotifications } = await database.transaction(async (tx) => {
      const existing = await tx
        .select({ keyVersion: chatUserKeys.keyVersion })
        .from(chatUserKeys)
        .where(eq(chatUserKeys.userId, user.id))
        .orderBy(desc(chatUserKeys.keyVersion))
        .limit(1);

      const nextVer = (existing[0]?.keyVersion ?? 0) + 1;

      await tx.update(chatUserKeys).set({ isActive: false }).where(eq(chatUserKeys.userId, user.id));
      await tx.insert(chatUserKeys).values({
        userId: user.id,
        keyVersion: nextVer,
        publicKeyJwk: parsed.data.publicKeyJwk as JsonWebKey,
        fingerprint,
        isActive: true,
      });

      await tx
        .insert(chatKeyBackups)
        .values({
          userId: user.id,
          keyVersion: nextVer,
          ...parsed.data.backup,
        })
        .onConflictDoUpdate({
          target: chatKeyBackups.userId,
          set: { keyVersion: nextVer, ...parsed.data.backup, updatedAt: now },
        });

      const myParticipations = await tx
        .select({ conversationId: chatParticipants.conversationId })
        .from(chatParticipants)
        .where(eq(chatParticipants.userId, user.id));

      const notifications: Array<{ conversationId: string; peerId: string }> = [];

      for (const part of myParticipations) {
        const allParts = await tx
          .select({ userId: chatParticipants.userId })
          .from(chatParticipants)
          .where(eq(chatParticipants.conversationId, part.conversationId));
        const peer = allParts.find((p) => p.userId !== user.id);
        if (peer) {
          notifications.push({ conversationId: part.conversationId, peerId: peer.userId });
          const [latestMsg] = await tx
            .select({
              kind: chatMessages.kind,
              senderId: chatMessages.senderId,
              callId: chatMessages.callId,
              paymentTransferId: chatMessages.paymentTransferId,
              createdAt: chatMessages.createdAt,
            })
            .from(chatMessages)
            .where(and(eq(chatMessages.conversationId, part.conversationId), eq(chatMessages.kind, "system"), eq(chatMessages.senderId, user.id)))
            .orderBy(desc(chatMessages.createdAt))
            .limit(1);
          // Anti-spam: at most one security-code notice per user per conversation per
          // 15 minutes, however many resets or retries fire in that window. The notice
          // is a hint, not a ledger - peers can always compare fingerprints manually.
          const alreadyLatestNotice =
            latestMsg &&
            !latestMsg.callId &&
            !latestMsg.paymentTransferId &&
            now.getTime() - new Date(latestMsg.createdAt).getTime() < 15 * 60 * 1000;
          if (!alreadyLatestNotice) {
            await tx.insert(chatMessages).values({
              conversationId: part.conversationId,
              senderId: user.id,
              kind: "system",
              ciphertext: null,
              iv: null,
              senderKeyVersion: nextVer,
              recipientKeyVersion: 1,
              createdAt: now,
            });
            await tx
              .update(chatConversations)
              .set({ lastMessageAt: now, updatedAt: now })
              .where(eq(chatConversations.id, part.conversationId));
          }
        }
      }

      // Clear & hide all old conversations for the resetting user (timestamp slightly after system notice so their inbox starts completely clean)
      const clearAt = new Date(now.getTime() + 10);
      await tx
        .update(chatParticipants)
        .set({
          clearedAt: clearAt,
          hiddenAt: clearAt,
          isPinned: false,
          isArchived: false,
          lastReadAt: clearAt,
          updatedAt: clearAt,
        })
        .where(eq(chatParticipants.userId, user.id));

      await tx.delete(chatBookmarks).where(eq(chatBookmarks.userId, user.id));

      return { nextVersion: nextVer, peerNotifications: notifications };
    });

    await publishChatEvent(database, [user.id], {
      type: "keys:rotated",
      userId: user.id,
      data: { keyVersion: nextVersion, fingerprint },
    });

    for (const n of peerNotifications) {
      await publishChatEvent(database, [n.peerId], {
        type: "keys:rotated",
        conversationId: n.conversationId,
        userId: user.id,
        data: { keyVersion: nextVersion, fingerprint, publicKeyJwk: parsed.data.publicKeyJwk },
      });
    }

    return Response.json({ ok: true, keyVersion: nextVersion, fingerprint });
  });
}
