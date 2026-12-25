import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { chatKeyBackups, chatParticipants, chatUserKeys } from "@/db/schema";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { publishChatEvent } from "@/lib/chat-events";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const publicKeyJwkSchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string().min(20).max(128),
  y: z.string().min(20).max(128),
  ext: z.boolean().optional(),
});

const backupSchema = z.object({
  encryptedPrivateKey: z.string().min(16).max(4096),
  iv: z.string().min(8).max(64),
  salt: z.string().min(8).max(64),
  iterations: z.number().int().min(100_000).max(2_000_000),
  // 1 = legacy bare-PIN PBKDF2, 2 = PIN + server-peppered KDF input. Absent means 1, so backups
  // written by older clients keep unwrapping exactly as before.
  kdfVersion: z.union([z.literal(1), z.literal(2)]).optional(),
});

const registerSchema = z
  .object({
    publicKeyJwk: publicKeyJwkSchema.optional(),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
    backup: backupSchema.optional(),
  })
  .refine((v) => Boolean(v.backup || (v.publicKeyJwk && v.fingerprint)), {
    message: "Provide backup or publicKeyJwk and fingerprint",
  });

/**
 * GET /api/chat/keys
 * - Without `?userId`: returns caller's active/historical public keys + PIN-wrapped backup.
 * - With `?userId=<id>`: returns peer's public keys map (for E2EE ECDH derivation & safety number).
 */
export async function GET(request: Request) {
  return guarded("chat/keys:get", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-keys-get:${user.id}`, 60);
    if (limited) return limited;

    const targetUserId = new URL(request.url).searchParams.get("userId")?.trim() || user.id;
    const database = db();
    const lockBlock = await requireAppLockReadAccess(database, request, user.id);
    if (lockBlock) return lockBlock;

    const keys = await database
      .select({
        keyVersion: chatUserKeys.keyVersion,
        publicKeyJwk: chatUserKeys.publicKeyJwk,
        fingerprint: chatUserKeys.fingerprint,
        isActive: chatUserKeys.isActive,
      })
      .from(chatUserKeys)
      .where(eq(chatUserKeys.userId, targetUserId))
      .orderBy(desc(chatUserKeys.keyVersion));

    const active = keys.find((k) => k.isActive) ?? keys[0] ?? null;
    const publicKeys: Record<number, JsonWebKey> = {};
    for (const k of keys) publicKeys[k.keyVersion] = k.publicKeyJwk;

    if (targetUserId !== user.id) {
      return Response.json({
        userId: targetUserId,
        activeKeyVersion: active?.keyVersion ?? null,
        fingerprint: active?.fingerprint ?? null,
        publicKeys,
      });
    }

    const [backup] = await database
      .select({
        keyVersion: chatKeyBackups.keyVersion,
        encryptedPrivateKey: chatKeyBackups.encryptedPrivateKey,
        iv: chatKeyBackups.iv,
        salt: chatKeyBackups.salt,
        iterations: chatKeyBackups.iterations,
        kdfVersion: chatKeyBackups.kdfVersion,
      })
      .from(chatKeyBackups)
      .where(eq(chatKeyBackups.userId, user.id))
      .limit(1);

    return Response.json({
      userId: user.id,
      activeKeyVersion: active?.keyVersion ?? null,
      fingerprint: active?.fingerprint ?? null,
      publicKeys,
      backup: backup ?? null,
    });
  });
}

/**
 * POST /api/chat/keys
 * Registers caller's initial ECDH P-256 identity keypair + PIN-wrapped backup, OR updates the
 * PIN-wrapped backup for their existing active keyVersion ("Change Chat PIN").
 */
export async function POST(request: Request) {
  return guarded("chat/keys:post", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-keys-post:${user.id}`, 10);
    if (limited) return limited;

    const database = db();
    const lockBlock = await requireAppLockReadAccess(database, request, user.id);
    if (lockBlock) return lockBlock;

    const raw = await request.json().catch(() => null);
    const parsed = registerSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    const result = await database.transaction(async (tx) => {
      const existingKeys = await tx
        .select({
          keyVersion: chatUserKeys.keyVersion,
          publicKeyJwk: chatUserKeys.publicKeyJwk,
          isActive: chatUserKeys.isActive,
          fingerprint: chatUserKeys.fingerprint,
        })
        .from(chatUserKeys)
        .where(eq(chatUserKeys.userId, user.id))
        .orderBy(desc(chatUserKeys.keyVersion));

      const active = existingKeys.find((k) => k.isActive) ?? existingKeys[0] ?? null;

      if (!active) {
        if (!parsed.data.publicKeyJwk || !parsed.data.fingerprint) {
          return { errorResponse: apiError(400, "BAD_REQUEST", "Initial key registration requires publicKeyJwk and fingerprint") };
        }
        const keyVersion = 1;
        const normalizedFp = parsed.data.fingerprint.toLowerCase();
        const [inserted] = await tx
          .insert(chatUserKeys)
          .values({
            userId: user.id,
            keyVersion,
            publicKeyJwk: parsed.data.publicKeyJwk as JsonWebKey,
            fingerprint: normalizedFp,
            isActive: true,
          })
          .onConflictDoNothing({
            target: [chatUserKeys.userId, chatUserKeys.keyVersion],
          })
          .returning({
            keyVersion: chatUserKeys.keyVersion,
            publicKeyJwk: chatUserKeys.publicKeyJwk,
            fingerprint: chatUserKeys.fingerprint,
          });

        let activeKey = inserted;
        if (!activeKey) {
          const [winner] = await tx
            .select({
              keyVersion: chatUserKeys.keyVersion,
              publicKeyJwk: chatUserKeys.publicKeyJwk,
              fingerprint: chatUserKeys.fingerprint,
            })
            .from(chatUserKeys)
            .where(eq(chatUserKeys.userId, user.id))
            .orderBy(desc(chatUserKeys.keyVersion))
            .limit(1);
          activeKey = winner;
        }

        if (!activeKey) {
          return { errorResponse: apiError(500, "INTERNAL", "Could not persist encryption key") };
        }

        if (parsed.data.backup && activeKey.fingerprint === normalizedFp) {
          await tx
            .insert(chatKeyBackups)
            .values({
              userId: user.id,
              keyVersion: activeKey.keyVersion,
              ...parsed.data.backup,
            })
            .onConflictDoUpdate({
              target: chatKeyBackups.userId,
              set: { keyVersion: activeKey.keyVersion, ...parsed.data.backup, updatedAt: new Date() },
            });
        }

        return {
          created: Boolean(inserted),
          keyVersion: activeKey.keyVersion,
          fingerprint: activeKey.fingerprint,
          publicKeyJwk: activeKey.publicKeyJwk,
        };
      }

      // Existing active key: update PIN-wrapped backup if provided, without rotating keyVersion
      if (parsed.data.backup) {
        await tx
          .insert(chatKeyBackups)
          .values({
            userId: user.id,
            keyVersion: active.keyVersion,
            ...parsed.data.backup,
          })
          .onConflictDoUpdate({
            target: chatKeyBackups.userId,
            set: { keyVersion: active.keyVersion, ...parsed.data.backup, updatedAt: new Date() },
          });
      }

      return {
        created: false,
        keyVersion: active.keyVersion,
        fingerprint: active.fingerprint,
        publicKeyJwk: active.publicKeyJwk,
      };
    });

    if ("errorResponse" in result && result.errorResponse) {
      return result.errorResponse;
    }

    if (result.created) {
      const myParts = await database
        .select({ conversationId: chatParticipants.conversationId })
        .from(chatParticipants)
        .where(eq(chatParticipants.userId, user.id));

      if (myParts.length > 0) {
        const convIds = myParts.map((p) => p.conversationId);
        const peerRows = await database
          .select({ conversationId: chatParticipants.conversationId, userId: chatParticipants.userId })
          .from(chatParticipants)
          .where(and(inArray(chatParticipants.conversationId, convIds), ne(chatParticipants.userId, user.id)));

        for (const peer of peerRows) {
          await publishChatEvent(database, [peer.userId], {
            type: "keys:published",
            conversationId: peer.conversationId,
            userId: user.id,
            data: {
              keyVersion: result.keyVersion,
              fingerprint: result.fingerprint,
              publicKeyJwk: result.publicKeyJwk,
            },
          });
        }
      }
    }

    return Response.json({
      ok: true,
      created: result.created,
      keyVersion: result.keyVersion,
      fingerprint: result.fingerprint,
      publicKeyJwk: result.publicKeyJwk,
    });
  });
}
