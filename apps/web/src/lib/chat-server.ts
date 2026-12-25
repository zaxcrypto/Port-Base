import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray, lt, or } from "drizzle-orm";
import type { Database } from "@/db/client";
import {
  chatBlocks,
  chatMessages,
  chatParticipants,
  chatSettings,
  chatUserKeys,
  profiles,
  users,
  type ChatAutoDeleteOption,
} from "@/db/schema";
import { isUserOnline } from "./chat-events";
import { defaultPetAvatarFor } from "./profiles";

export const AUTO_DELETE_SECONDS: Record<ChatAutoDeleteOption, number | null> = {
  off: null,
  "24h": 24 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
  "30d": 30 * 24 * 60 * 60,
  "90d": 90 * 24 * 60 * 60,
};

export function directConversationKey(userA: string, userB: string): string {
  return [userA, userB].sort().join(":");
}

/** Hashes a Chat Lock PIN with scrypt + 16-byte random salt (never stored in plaintext). */
export function hashLockPin(pin: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(pin, salt, 32).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyLockPin(pin: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(pin, salt, 32);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export interface SanitizedChatSettings {
  chatNotifications: boolean;
  callNotifications: boolean;
  paymentNotifications: boolean;
  receiveAudioCalls: boolean;
  allowedCallersOnly: boolean;
  allowedCallerHandles: string[];
  showOnlineStatus: boolean;
  sendReadReceipts: boolean;
  autoDeleteTime: ChatAutoDeleteOption;
  newChatsFrom: "everyone" | "nobody";
  hasLockPin: boolean;
}

export async function getOrDefaultChatSettings(db: Database, userId: string): Promise<SanitizedChatSettings> {
  const [row] = await db.select().from(chatSettings).where(eq(chatSettings.userId, userId)).limit(1);
  if (!row) {
    return {
      chatNotifications: true,
      callNotifications: true,
      paymentNotifications: true,
      receiveAudioCalls: true,
      allowedCallersOnly: false,
      allowedCallerHandles: [],
      showOnlineStatus: true,
      sendReadReceipts: true,
      autoDeleteTime: "off",
      newChatsFrom: "everyone",
      hasLockPin: false,
    };
  }
  return {
    chatNotifications: row.chatNotifications,
    callNotifications: row.callNotifications,
    paymentNotifications: row.paymentNotifications,
    receiveAudioCalls: row.receiveAudioCalls,
    allowedCallersOnly: row.allowedCallersOnly,
    allowedCallerHandles: Array.isArray(row.allowedCallerHandles) ? row.allowedCallerHandles : [],
    showOnlineStatus: row.showOnlineStatus,
    sendReadReceipts: row.sendReadReceipts,
    autoDeleteTime: row.autoDeleteTime,
    newChatsFrom: row.newChatsFrom === "nobody" ? "nobody" : "everyone",
    hasLockPin: Boolean(row.chatLockPinHash),
  };
}

/** True when the peer has opted out of receiving brand-new conversations (existing ones still work). */
export async function peerRejectsNewChats(db: Database, peerUserId: string): Promise<boolean> {
  const settings = await getOrDefaultChatSettings(db, peerUserId);
  return settings.newChatsFrom === "nobody";
}

export async function isBlockedBetween(db: Database, userA: string, userB: string): Promise<boolean> {
  const rows = await db
    .select({ blockerId: chatBlocks.blockerId })
    .from(chatBlocks)
    .where(
      or(
        and(eq(chatBlocks.blockerId, userA), eq(chatBlocks.blockedId, userB)),
        and(eq(chatBlocks.blockerId, userB), eq(chatBlocks.blockedId, userA)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function getBlockedUserIds(db: Database, userId: string): Promise<string[]> {
  const rows = await db
    .select({ blockedId: chatBlocks.blockedId })
    .from(chatBlocks)
    .where(eq(chatBlocks.blockerId, userId));
  return rows.map((r) => r.blockedId);
}

export async function assertParticipant(db: Database, conversationId: string, userId: string) {
  const [participant] = await db
    .select()
    .from(chatParticipants)
    .where(and(eq(chatParticipants.conversationId, conversationId), eq(chatParticipants.userId, userId)))
    .limit(1);
  return participant ?? null;
}

export async function getPeerUserId(db: Database, conversationId: string, userId: string): Promise<string | null> {
  const rows = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(eq(chatParticipants.conversationId, conversationId));
  const peer = rows.find((r) => r.userId !== userId);
  return peer?.userId ?? null;
}

/**
 * All participant rows of a conversation in one read, folds the usual
 * `assertParticipant` + `getPeerUserId` pair into a single roundtrip.
 */
export async function getConversationParticipants(db: Database, conversationId: string) {
  return db.select().from(chatParticipants).where(eq(chatParticipants.conversationId, conversationId));
}

export interface HydratedChatPeer {
  id: string;
  userId: string;
  name: string;
  handle: string;
  avatar: string;
  isVerified: boolean;
  isOnline: boolean;
  lastSeenAt: string | null;
  activeKeyVersion: number | null;
  fingerprint: string | null;
  publicKeys: Record<number, JsonWebKey>;
  bio: string | null;
}

export async function hydrateChatPeers(
  db: Database,
  peerUserIds: string[],
  viewerShowOnline: boolean,
): Promise<Map<string, HydratedChatPeer>> {
  const unique = [...new Set(peerUserIds.filter(Boolean))];
  const map = new Map<string, HydratedChatPeer>();
  if (unique.length === 0) return map;

  const [userRows, profileRows, settingRows, keyRows] = await Promise.all([
    db.select({ id: users.id }).from(users).where(inArray(users.id, unique)),
    db
      .select({
        userId: profiles.userId,
        username: profiles.username,
        displayName: profiles.displayName,
        avatarUrl: profiles.avatarUrl,
        bio: profiles.bio,
        isPrivate: profiles.isPrivate,
      })
      .from(profiles)
      .where(inArray(profiles.userId, unique)),
    db
      .select({ userId: chatSettings.userId, showOnlineStatus: chatSettings.showOnlineStatus, lastSeenAt: chatSettings.lastSeenAt })
      .from(chatSettings)
      .where(inArray(chatSettings.userId, unique)),
    db
      .select({
        userId: chatUserKeys.userId,
        keyVersion: chatUserKeys.keyVersion,
        publicKeyJwk: chatUserKeys.publicKeyJwk,
        fingerprint: chatUserKeys.fingerprint,
        isActive: chatUserKeys.isActive,
      })
      .from(chatUserKeys)
      .where(inArray(chatUserKeys.userId, unique))
      .orderBy(desc(chatUserKeys.keyVersion)),
  ]);

  const profileByUser = new Map(profileRows.map((p) => [p.userId, p]));
  const settingByUser = new Map(settingRows.map((s) => [s.userId, s]));
  const keysByUser = new Map<string, typeof keyRows>();
  for (const k of keyRows) {
    const arr = keysByUser.get(k.userId) ?? [];
    arr.push(k);
    keysByUser.set(k.userId, arr);
  }

  for (const u of userRows) {
    const prof = profileByUser.get(u.id);
    const st = settingByUser.get(u.id);
    const peerShowOnline = st?.showOnlineStatus ?? true;
    const canSeeOnline = viewerShowOnline && peerShowOnline;
    const keys = keysByUser.get(u.id) ?? [];
    const active = keys.find((k) => k.isActive) ?? keys[0] ?? null;
    const publicKeys: Record<number, JsonWebKey> = {};
    for (const k of keys) publicKeys[k.keyVersion] = k.publicKeyJwk;

    const handle = prof?.username ? `@${prof.username}` : `@user_${u.id.slice(0, 6)}`;
    const isPrivateProfile = prof?.isPrivate === true;
    // Authentication-provider names are private and can differ from the Fazer identity.
    // Private profiles also mask displayName, custom avatar, and bio from peer chat hydration.
    const name = isPrivateProfile ? handle : (prof?.displayName?.trim() || (prof?.username ? handle : "Fazer user"));
    // Fazer-assigned avatars only: `users.image` is the Google account picture, which is never shown.
    const avatar = isPrivateProfile
      ? defaultPetAvatarFor(prof?.username || u.id)
      : (prof?.avatarUrl || defaultPetAvatarFor(prof?.username || u.id));

    map.set(u.id, {
      id: u.id,
      userId: u.id,
      name,
      handle,
      avatar,
      isVerified: Boolean(prof?.username),
      isOnline: canSeeOnline ? isUserOnline(u.id) : false,
      lastSeenAt: canSeeOnline && st?.lastSeenAt ? st.lastSeenAt.toISOString() : null,
      activeKeyVersion: active?.keyVersion ?? null,
      fingerprint: active?.fingerprint ?? null,
      publicKeys,
      bio: isPrivateProfile ? null : (prof?.bio ?? null),
    });
  }

  return map;
}

const MESSAGE_CURSOR_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keyset cursor for chat message pagination: base64url of `${createdAt ISO}|${id}`. */
export function encodeMessageCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, "utf8").toString("base64url");
}

export function decodeMessageCursor(cursor: string): { createdAt: Date; id: string } | null {
  if (!cursor || cursor.length > 200) return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const sep = raw.indexOf("|");
    if (sep <= 0) return null;
    const createdAt = new Date(raw.slice(0, sep));
    const id = raw.slice(sep + 1);
    if (Number.isNaN(createdAt.getTime()) || !MESSAGE_CURSOR_ID_REGEX.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

/** Permanently purges expired disappearing chat messages from Postgres. */
export async function purgeExpiredChatMessages(db: Database, now: Date = new Date()): Promise<number> {
  const deleted = await db
    .delete(chatMessages)
    .where(lt(chatMessages.expiresAt, now))
    .returning({ id: chatMessages.id });
  return deleted.length;
}
