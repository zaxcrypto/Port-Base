import { and, count, desc, eq, gt, gte, isNull, or, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { chatCalls, notifications, profiles, type NotificationType } from "@/db/schema";
import type { NotificationFilter, NotificationMetadataDto } from "./api/contract";
import { publishChatEvent } from "./chat-events";
import { log } from "./log";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { notificationAssetAmount, notificationAssetSymbol } from "./notification-assets";
import { sendPushToUser } from "./push-notifications";
import { emitWalletNotificationEvent } from "./wallet-events";

export const MAX_NOTIFICATIONS_PER_USER = 100;
export const MAX_NOTIFICATIONS_PER_PAGE = 10;

export function notificationFilterToType(filter?: NotificationFilter | null): NotificationType | undefined {
  switch (filter) {
    case "payments":
      return "payment";
    case "security":
      return "security";
    case "people":
      return "system";
    default:
      return undefined;
  }
}

export interface NotificationDto {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  metadata: NotificationMetadataDto | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotifyInput {
  userId: string;
  networkMode?: NetworkMode;
  type: NotificationType;
  title: string;
  body: string;
  dedupeKey: string;
  metadata?: NotificationMetadataDto;
  /** Replaces an existing deduped row as unread instead of creating a duplicate burst row. */
  replaceOnConflict?: boolean;
  /** Optional Web Push tag lets a later push replace this notification (used by call lifecycle). */
  pushTag?: string;
  /** The call lifecycle already sends a replacement OS notification. */
  skipPush?: boolean;
  pushRenotify?: boolean;
  pushUrl?: string;
  pushTopic?: string;
  pushUrgency?: "very-low" | "low" | "normal" | "high";
  pushTtlSeconds?: number;
  pushSuppressWhenVisible?: boolean;
  createdAt?: Date;
}

export interface LatestNotificationItem {
  id: string;
  type: NotificationType;
  category: string;
  title: string;
  body: string;
  summary: string;
  createdAt: string;
  url: string;
  amount: string | null;
  assetSymbol: string | null;
  chain: string | null;
  handle: string | null;
  preview: string | null;
  route: string;
  callId?: string | null;
  avatar?: string | null;
}

const ORB_AVATAR_SLUG_REGEX = /^\/ai-avatars\/([a-z0-9-]+)\.svg$/i;

/** Extracts the preset avatar slug from `/ai-avatars/<slug>.svg` so the orb renders inline without external fetches. */
export function extractOrbAvatarToken(avatarUrl: string | null | undefined): string | null {
  if (!avatarUrl || typeof avatarUrl !== "string") return null;
  const match = ORB_AVATAR_SLUG_REGEX.exec(avatarUrl.trim());
  return match ? match[1]!.toLowerCase() : null;
}

export interface LatestNotificationsResult {
  items: LatestNotificationItem[];
  cursor: string | null;
  unreadCount: number;
  etag: string;
  activeCallId?: string | null;
  /** Ringing or accepted live call used by the extension as server truth for terminal cleanup. */
  liveCallId?: string | null;
}

export interface NotifyResult {
  created: boolean;
  id: string | null;
  unreadCount?: number;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function notificationPushUrl(type: NotificationType, metadata?: NotificationMetadataDto | null): string {
  if (metadata?.actionUrl?.startsWith("/")) return metadata.actionUrl;
  switch (type) {
    case "payment":
      return "/activity";
    case "security":
      return "/profile?section=security";
    case "system":
      return "/chat";
  }
}

export function encodeNotificationCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, "utf8").toString("base64url");
}

export function decodeNotificationCursor(cursor: string): { createdAt: Date; id: string } | null {
  if (!cursor || cursor.length > 200) return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const sep = raw.indexOf("|");
    if (sep <= 0) return null;
    const iso = raw.slice(0, sep);
    const id = raw.slice(sep + 1);
    const createdAt = new Date(iso);
    if (Number.isNaN(createdAt.getTime()) || !UUID_REGEX.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

export async function countUnreadNotifications(database: Database, userId: string, inputMode: unknown = "mainnet"): Promise<number> {
  const mode = parseNetworkMode(inputMode);
  const [row] = await database
    .select({ unread: count() })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.networkMode, mode), isNull(notifications.readAt)));
  return Number(row?.unread ?? 0);
}

/**
 * Enforces the rolling per-user notification cap by permanently deleting any rows beyond
 * the newest `cap` entries (FIFO). Mirrors the Postgres trigger so the invariant holds
 * regardless of how rows are inserted.
 */
export async function pruneUserNotifications(
  database: Database,
  userId: string,
  cap: number = MAX_NOTIFICATIONS_PER_USER,
  inputMode: unknown = "mainnet",
): Promise<void> {
  const safeCap = Math.max(1, Math.floor(cap));
  const mode = parseNetworkMode(inputMode);
  await database.execute(sql`
    delete from ${notifications}
    where ${notifications.id} in (
      select ${notifications.id}
      from ${notifications}
      where ${notifications.userId} = ${userId} and ${notifications.networkMode} = ${mode}
      order by ${notifications.createdAt} desc, ${notifications.id} desc
      offset ${safeCap}
    )
  `);
}

/**
 * Persists a user notification idempotently by `dedupeKey`. If the key already exists,
 * nothing is inserted and no duplicate SSE event is emitted.
 */
export async function notify(database: Database, input: NotifyInput): Promise<NotifyResult> {
  // Peer-to-peer events must never notify the actor about their own action: a chat
  // or call notification whose sender is the recipient can only come from a routing
  // bug, so refuse to persist it (and skip SSE/push) rather than store a self-attack.
  const actorId = input.metadata?.sender?.userId;
  if (actorId && actorId === input.userId && (input.metadata?.category === "chat" || input.metadata?.category === "call")) {
    log.warn("self-notification blocked", { dedupeKey: input.dedupeKey, userId: input.userId });
    return { created: false, id: null };
  }

  const inferredAssetSymbol = notificationAssetSymbol({ title: input.title, body: input.body, metadata: input.metadata });
  const metadata = input.metadata || inferredAssetSymbol
    ? {
        ...(input.metadata ?? {}),
        ...(inferredAssetSymbol && !input.metadata?.assetSymbol ? { assetSymbol: inferredAssetSymbol } : {}),
      }
    : undefined;
  const effectiveCreatedAt = input.createdAt ?? new Date();
  const mode = parseNetworkMode(input.networkMode);
  const values = {
    userId: input.userId,
    networkMode: mode,
    type: input.type,
    title: input.title,
    body: input.body,
    metadata: metadata ?? null,
    dedupeKey: input.dedupeKey,
    createdAt: effectiveCreatedAt,
  };
  const [row] = input.replaceOnConflict
    ? await database
        .insert(notifications)
        .values(values)
        .onConflictDoUpdate({
          target: [notifications.networkMode, notifications.dedupeKey],
          set: {
            title: input.title,
            body: input.body,
            metadata: metadata ?? null,
            readAt: null,
            createdAt: effectiveCreatedAt,
          },
        })
        .returning({ id: notifications.id, userId: notifications.userId })
    : await database
        .insert(notifications)
        .values(values)
        .onConflictDoNothing({ target: [notifications.networkMode, notifications.dedupeKey] })
        .returning({ id: notifications.id, userId: notifications.userId });

  if (!row) {
    return { created: false, id: null };
  }

  // Always prune, emit SSE, and push against the row's actual owner. If a future
  // dedupe-key collision ever rewrote another user's row, realtime events and the
  // unread badge stay consistent with whoever the stored row belongs to.
  const ownerId = row.userId;
  if (ownerId !== input.userId) {
    log.warn("notification dedupe key collided across users", {
      dedupeKey: input.dedupeKey,
      intendedUserId: input.userId,
      ownerUserId: ownerId,
    });
  }

  await pruneUserNotifications(database, ownerId, MAX_NOTIFICATIONS_PER_USER, mode);

  const unreadCount = await countUnreadNotifications(database, ownerId, mode);
  // Awaited so the cross-instance fan-out completes before the request ends: this is what
  // makes deposit popups and the unread bell appear live even when the notifying request
  // (e.g. the Circle webhook) ran on a different instance than the user's SSE stream.
  await emitWalletNotificationEvent(ownerId, {
    unreadCount,
    notificationId: row.id,
    createdAt: effectiveCreatedAt.toISOString(),
    category: metadata?.category,
    networkMode: mode,
  });

  // Mirror the durable in-app notification to every enabled device. Push failures are
  // logged but never make the already-persisted notification look like it failed.
  try {
    const category = metadata?.category;
    const defaultUrgency =
      input.type === "payment" || input.type === "security" || category === "chat" || category === "call"
        ? "high"
        : "normal";
    // A durable row may be backfilled or replayed long after creation. It still belongs in
    // the notification list, but an old row must never arrive as a live OS push.
    if (!input.skipPush && Date.now() - effectiveCreatedAt.getTime() <= 90_000) {
      await sendPushToUser(
        database,
        ownerId,
        {
          kind: "notification",
          title: input.title,
          body: input.body,
          url: input.pushUrl ?? notificationPushUrl(input.type, metadata),
          tag: input.pushTag ?? `notification-${row.id}`,
          renotify: input.pushRenotify ?? Boolean(input.pushTag),
          icon: metadata?.sender?.avatarUrl ?? "/apple-icon.png",
          badge: "/icon.svg",
          conversationId: metadata?.conversationId,
          notificationId: row.id,
          createdAt: effectiveCreatedAt.toISOString(),
          category: metadata?.category,
          assetSymbol: metadata?.assetSymbol,
          chain: metadata?.chain,
          suppressWhenVisible: input.pushSuppressWhenVisible,
        },
        {
          urgency: input.pushUrgency ?? defaultUrgency,
          ttlSeconds: input.pushTtlSeconds ?? 3600,
          ...(input.pushTopic ? { topic: input.pushTopic } : {}),
        },
      );
    }
  } catch (error) {
    log.warn("notification push failed", {
      dedupeKey: input.dedupeKey,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return { created: true, id: row.id, unreadCount };
}

/**
 * Non-throwing wrapper around `notify()` for payment, relay, bridge, gateway, webhook,
 * and security hooks so notification failures never abort primary operations.
 */
export async function notifySafe(database: Database, input: NotifyInput): Promise<void> {
  try {
    await notify(database, input);
  } catch (error) {
    log.warn("notification insert failed", {
      dedupeKey: input.dedupeKey,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function cleanOneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

const SHORT_CHAIN_NAMES: Record<string, string> = {
  arc: "Arc",
  "arc testnet": "Arc",
  "arc-testnet": "Arc",
  base: "Base",
  "base sepolia": "Base",
  "base-sepolia": "Base",
  arbitrum: "Arbitrum",
  "arbitrum sepolia": "Arbitrum",
  "arb sepolia": "Arbitrum",
  "arbitrum-sepolia": "Arbitrum",
  optimism: "Optimism",
  "op sepolia": "Optimism",
  "optimism sepolia": "Optimism",
  "op-sepolia": "Optimism",
  polygon: "Polygon",
  "polygon amoy": "Polygon",
  "polygon-amoy": "Polygon",
  avalanche: "Avalanche",
  "avalanche fuji": "Avalanche",
  "avax fuji": "Avalanche",
  unichain: "Unichain",
  "unichain sepolia": "Unichain",
  monad: "Monad",
  "monad testnet": "Monad",
  solana: "Solana",
  "solana devnet": "Solana",
  "sol-devnet": "Solana",
  ethereum: "Ethereum",
  eth: "Ethereum",
  sepolia: "Ethereum",
  "ethereum sepolia": "Ethereum",
};

function shortChainName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = cleanOneLine(raw).replace(/\.$/, "");
  if (!cleaned) return null;
  const mapped = SHORT_CHAIN_NAMES[cleaned.toLowerCase()];
  if (mapped) return mapped;
  return cleaned.replace(/\s+(Testnet|Sepolia|Amoy|Fuji|Devnet|Mainnet)$/i, "").trim() || null;
}

function senderLabel(metadata: NotificationMetadataDto | null | undefined, fallbackTitle: string): string {
  const handle = metadata?.sender?.username?.replace(/^@+/, "").trim();
  if (handle) return `@${handle}`;
  const titleHandle = fallbackTitle.match(/@([A-Za-z0-9_.-]+)/)?.[1];
  if (titleHandle) return `@${titleHandle}`;
  const name = metadata?.sender?.name?.trim();
  if (name) return name;
  return fallbackTitle.trim() || "someone";
}

function truncatePreviewText(raw: string, maxLen = 28): string {
  const clean = cleanOneLine(raw);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

const ORB_NOISY_PATTERNS = [
  "settings saved",
  "setting saved",
  "preferences saved",
  "address copied",
  "copied to clipboard",
  "link copied",
  "send initiated",
  "transfer initiated",
  "bridge initiated",
  "payment initiated",
  "profile updated",
  "avatar updated",
];

function isActionableOrbRow(row: { title: string; body: string }): boolean {
  const combined = cleanOneLine(`${row.title} ${row.body}`).toLowerCase();
  if (!combined) return false;
  return !ORB_NOISY_PATTERNS.some((p) => combined.includes(p));
}

function extractStructuredFields(row: {
  type: NotificationType;
  title: string;
  body: string;
  metadata?: NotificationMetadataDto | null;
}) {
  const metadata = row.metadata ?? null;
  const titleLower = row.title.toLowerCase();
  const bodyLower = row.body.toLowerCase();
  const category =
    metadata?.category ??
    (titleLower.includes("call")
      ? "call"
      : titleLower.includes("bridge")
        ? "bridge"
        : titleLower.includes("gateway")
          ? "gateway"
          : row.type);

  const assetInput = { title: row.title, body: row.body, metadata };
  const amount = notificationAssetAmount(assetInput);
  const assetSymbol = notificationAssetSymbol(assetInput);
  const chainMatch = row.body.match(/\bon\s+([A-Za-z0-9 .-]+?)(?:\.|$)/i);
  const chain = shortChainName(metadata?.destChain ?? metadata?.chain ?? chainMatch?.[1] ?? null);
  const bodyHandle = row.body.match(/(@[A-Za-z0-9_.-]+)/)?.[1] ?? null;
  const senderHandle = metadata?.sender?.username ? `@${metadata.sender.username.replace(/^@+/, "")}` : bodyHandle;
  const preview =
    metadata?.preview ??
    (category === "chat" && bodyLower !== "sent you a message" && !bodyLower.startsWith("message from ")
      ? cleanOneLine(row.body)
      : null);
  const route = notificationPushUrl(row.type, metadata);

  return { metadata, titleLower, bodyLower, category, amount, assetSymbol, chain, senderHandle, preview, route };
}

/**
 * Formats a concise single-line summary for compact UI surfaces (such as the extension orb pill),
 * using plain ASCII hyphens and zero emojis.
 */
export function formatNotificationSummary(row: {
  type: NotificationType;
  title: string;
  body: string;
  metadata?: NotificationMetadataDto | null;
}): string {
  const { metadata, titleLower, bodyLower, category, amount, assetSymbol, chain, senderHandle, preview } = extractStructuredFields(row);
  const assetLabel = amount ? `${amount}${assetSymbol ? ` ${assetSymbol}` : ""}` : assetSymbol;

  if (category === "call" || titleLower.includes("call")) {
    const who = senderHandle ?? senderLabel(metadata, row.title);
    if (titleLower.includes("missed") || bodyLower.includes("missed")) {
      return cleanOneLine(who === row.title && titleLower.includes("missed") ? "Missed call" : `Missed call from ${who}`);
    }
    return cleanOneLine(`Incoming call from ${who}`);
  }

  if (category === "chat" || titleLower.includes("message") || bodyLower === "sent you a message") {
    const who = senderHandle ?? senderLabel(metadata, row.title);
    if (preview) {
      return cleanOneLine(`Message from ${who}: ${truncatePreviewText(preview, 28)}`);
    }
    return cleanOneLine(`Message from ${who}`);
  }

  if (titleLower.includes("request") || bodyLower.includes("requested")) {
    const who = senderHandle ?? (metadata?.sender ? senderLabel(metadata, row.title) : null);
    if (who && assetLabel) return cleanOneLine(`${who} requested ${assetLabel}`);
    if (assetLabel) return cleanOneLine(`Payment request: ${assetLabel}`);
    return cleanOneLine(who ? `${who} requested ${assetSymbol ?? "a payment"}` : "Payment request");
  }

  if (titleLower === "payment sent" || titleLower.startsWith("payment sent")) {
    const who = senderHandle ?? row.body.match(/(@[A-Za-z0-9_.-]+)/)?.[1] ?? null;
    if (assetLabel && who) return cleanOneLine(`${assetLabel} Sent To ${who}`);
    if (assetLabel) return cleanOneLine(`Sent ${assetLabel}`);
    if (who) return cleanOneLine(`Sent payment to ${who}`);
    return "Payment sent";
  }

  if (titleLower.includes("claimed") || bodyLower.includes(" claimed ")) {
    const who = senderHandle ?? (metadata?.sender ? senderLabel(metadata, row.title) : null);
    if (who && assetLabel) return cleanOneLine(`${who} claimed your ${assetLabel}`);
    if (assetLabel) return cleanOneLine(`Claimed ${assetLabel}`);
    return cleanOneLine(who ? `${who} claimed your ${assetSymbol ?? "payment"}` : "Payment claimed");
  }

  if (titleLower.includes("refund") || bodyLower.includes("refunded")) {
    return cleanOneLine(assetLabel ? `Refunded ${assetLabel}` : `Refunded ${assetSymbol ?? "payment"}`);
  }

  if (category === "bridge" || category === "gateway" || titleLower.includes("bridge") || titleLower.includes("gateway")) {
    if (titleLower.includes("failed") || titleLower.includes("needs your action") || bodyLower.includes("couldn't finish")) {
      return "Bridge failed - funds safe";
    }
    if (assetLabel && chain) return cleanOneLine(`${assetLabel} arrived on ${chain}`);
    if (assetLabel) return cleanOneLine(`${assetLabel} arrived`);
    return cleanOneLine(chain ? `${assetSymbol ?? "Funds"} arrived on ${chain}` : "Bridge completed");
  }

  if (titleLower.includes("failed") || bodyLower.includes("transfer failed")) {
    return "Transfer failed - funds safe";
  }

  if (category === "security" || row.type === "security" || titleLower.includes("sign-in") || bodyLower.includes("signed in")) {
    const deviceMatch = row.body.match(/\bon\s+([^.]+?)(?:\.|$)/i) ?? row.title.match(/\bon\s+([^.]+?)(?:\.|$)/i);
    const device = deviceMatch?.[1]?.trim();
    if (titleLower.includes("sign-in") || bodyLower.includes("signed in")) {
      return cleanOneLine(device ? `New sign-in on ${device}` : "New sign-in detected");
    }
    return truncatePreviewText(cleanOneLine(row.title || row.body || "Security alert"), 44);
  }

  if (titleLower === "usdc received" || titleLower.includes("received") || bodyLower.startsWith("received ")) {
    if (assetLabel && chain && !senderHandle) return cleanOneLine(`${assetLabel} received on ${chain}`);
    if (assetLabel && senderHandle) return cleanOneLine(`${assetLabel} received from ${senderHandle}`);
    if (assetLabel) return cleanOneLine(`${assetLabel} received`);
  }

  const combined = row.body ? `${row.title} - ${row.body}` : row.title;
  return truncatePreviewText(cleanOneLine(combined), 48);
}

const BOOTSTRAP_RECENT_WINDOW_MS = 120_000;
const ACTIVE_CALL_RING_WINDOW_MS = 45_000;
const LIVE_ACCEPTED_CALL_SIGNAL_WINDOW_MS = 5 * 60 * 1000;

function latestNotificationsEtag(cursor: string | null, unreadCount: number, activeCallId: string | null, liveCallId: string | null): string {
  return `W/"${cursor ?? "empty"}:${unreadCount}:${activeCallId ?? "no-ringing"}:${liveCallId ?? "no-live"}"`;
}

/** Returns the newest still-live ringing/accepted call involving this user, without exposing expired rings. */
async function findLiveCallSignalId(database: Database, userId: string): Promise<string | null> {
  try {
    const nowMs = Date.now();
    const ringingCutoff = new Date(nowMs - ACTIVE_CALL_RING_WINDOW_MS);
    const acceptedCutoff = new Date(nowMs - LIVE_ACCEPTED_CALL_SIGNAL_WINDOW_MS);
    const [row] = await database
      .select({
        id: chatCalls.id,
        status: chatCalls.status,
      })
      .from(chatCalls)
      .where(
        and(
          or(eq(chatCalls.callerId, userId), eq(chatCalls.calleeId, userId)),
          or(
            and(eq(chatCalls.status, "ringing"), gte(chatCalls.createdAt, ringingCutoff)),
            and(eq(chatCalls.status, "accepted"), gte(chatCalls.answeredAt, acceptedCutoff)),
          ),
        ),
      )
      .orderBy(desc(chatCalls.createdAt))
      .limit(1);
    if (!row || typeof row.id !== "string" || (row.status !== "ringing" && row.status !== "accepted")) return null;
    return row.id;
  } catch {
    // Minimal fake databases in notification tests do not model chat_calls; notification delivery must continue.
    return null;
  }
}

async function findActiveIncomingCallItem(
  database: Database,
  userId: string,
): Promise<{ item: LatestNotificationItem; callId: string } | null> {
  try {
    const cutoff = new Date(Date.now() - ACTIVE_CALL_RING_WINDOW_MS);
    const [row] = await database
      .select({
        id: chatCalls.id,
        conversationId: chatCalls.conversationId,
        callerId: chatCalls.callerId,
        createdAt: chatCalls.createdAt,
        callerUsername: profiles.username,
        callerName: profiles.displayName,
        callerAvatarUrl: profiles.avatarUrl,
      })
      .from(chatCalls)
      .leftJoin(profiles, eq(profiles.userId, chatCalls.callerId))
      .where(
        and(
          eq(chatCalls.calleeId, userId),
          eq(chatCalls.status, "ringing"),
          gte(chatCalls.createdAt, cutoff),
        ),
      )
      .orderBy(desc(chatCalls.createdAt))
      .limit(1);
    if (!row) return null;

    // Best-effort ringing acknowledgment so the caller exits "Waiting" when the orb/client sees the live call.
    void publishChatEvent(database, [row.callerId], {
      type: "call:delivered",
      conversationId: row.conversationId,
      data: { callId: row.id },
    }).catch(() => {});

    const cleanHandle = row.callerUsername ? `@${row.callerUsername.replace(/^@+/, "")}` : null;
    const who = cleanHandle ?? (row.callerName?.trim() || "Fazer user");
    const route = `/chat?conversation=${row.conversationId}&callId=${row.id}&callAction=accept&answerCall=${row.id}`;
    const avatarToken = extractOrbAvatarToken(row.callerAvatarUrl);
    return {
      callId: row.id,
      item: {
        id: `incoming-call:${row.id}`,
        type: "system",
        category: "call",
        title: "Incoming call",
        body: `Incoming call from ${who}`,
        summary: `Incoming call from ${who}`,
        createdAt: row.createdAt.toISOString(),
        url: route,
        amount: null,
        assetSymbol: null,
        chain: null,
        handle: cleanHandle ?? who,
        preview: null,
        route,
        callId: row.id,
        ...(avatarToken ? { avatar: avatarToken } : {}),
      },
    };
  } catch {
    // Graceful fallback for unit tests with minimal fake DB clients without chatCalls joins.
    return null;
  }
}

function toLatestNotificationItem(r: {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  metadata: unknown;
  createdAt: Date;
}): LatestNotificationItem {
  const metadata = (r.metadata as NotificationMetadataDto | null) ?? null;
  const fields = extractStructuredFields({
    type: r.type,
    title: r.title,
    body: r.body,
    metadata,
  });
  const avatarToken = extractOrbAvatarToken(metadata?.sender?.avatarUrl);
  return {
    id: r.id,
    type: r.type,
    category: fields.category,
    title: r.title,
    body: r.body,
    summary: formatNotificationSummary({
      type: r.type,
      title: r.title,
      body: r.body,
      metadata,
    }),
    createdAt: r.createdAt.toISOString(),
    url: fields.route,
    amount: fields.amount,
    assetSymbol: fields.assetSymbol,
    chain: fields.chain,
    handle: fields.senderHandle,
    preview: fields.preview,
    route: fields.route,
    ...(avatarToken ? { avatar: avatarToken } : {}),
  };
}

export async function listLatestNotifications(
  database: Database,
  p: {
    userId: string;
    since?: string | null;
    limit?: number;
    networkMode?: NetworkMode;
  },
): Promise<LatestNotificationsResult> {
  const mode = parseNetworkMode(p.networkMode);
  const safeLimit = Math.min(MAX_NOTIFICATIONS_PER_PAGE, Math.max(1, Math.floor(p.limit ?? 5)));
  const parsedCursor = p.since ? decodeNotificationCursor(p.since) : null;

  if (!parsedCursor) {
    const [[newest], unreadCount, activeCall, liveCallId] = await Promise.all([
      database
        .select({
          id: notifications.id,
          type: notifications.type,
          title: notifications.title,
          body: notifications.body,
          metadata: notifications.metadata,
          readAt: notifications.readAt,
          createdAt: notifications.createdAt,
        })
        .from(notifications)
        .where(and(eq(notifications.userId, p.userId), eq(notifications.networkMode, mode)))
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(1),
      countUnreadNotifications(database, p.userId, mode),
      findActiveIncomingCallItem(database, p.userId),
      findLiveCallSignalId(database, p.userId),
    ]);
    const cursor = newest ? encodeNotificationCursor(newest.createdAt, newest.id) : null;
    const isFreshUnread =
      Boolean(newest) &&
      !newest!.readAt &&
      Date.now() - newest!.createdAt.getTime() <= BOOTSTRAP_RECENT_WINDOW_MS;
    const items: LatestNotificationItem[] = [
      ...(activeCall ? [activeCall.item] : []),
      ...(newest && isFreshUnread && isActionableOrbRow(newest) ? [toLatestNotificationItem(newest)] : []),
    ];
    const activeCallId = activeCall?.callId ?? null;
    const liveCallSignalId = liveCallId ?? activeCallId;
    return {
      items,
      cursor,
      unreadCount,
      activeCallId,
      liveCallId: liveCallSignalId,
      etag: latestNotificationsEtag(cursor, unreadCount, activeCallId, liveCallSignalId),
    };
  }

  const [rowsDesc, unreadCount, activeCall, liveCallId] = await Promise.all([
    database
      .select({
        id: notifications.id,
        type: notifications.type,
        title: notifications.title,
        body: notifications.body,
        metadata: notifications.metadata,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, p.userId),
          eq(notifications.networkMode, mode),
          // The tuple comparison itself excludes the exact cursor row. Do not exclude its id
          // outright: chat burst rows are intentionally updated in place, and a newer createdAt
          // on the same row is a genuinely new notification occurrence.
          or(
            gt(notifications.createdAt, parsedCursor.createdAt),
            and(eq(notifications.createdAt, parsedCursor.createdAt), gt(notifications.id, parsedCursor.id)),
          ),
        ),
      )
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(safeLimit),
    countUnreadNotifications(database, p.userId, mode),
    findActiveIncomingCallItem(database, p.userId),
    findLiveCallSignalId(database, p.userId),
  ]);

  const newest = rowsDesc[0];
  const cursor = newest ? encodeNotificationCursor(newest.createdAt, newest.id) : (p.since ?? null);
  const activeCallId = activeCall?.callId ?? null;
  const liveCallSignalId = liveCallId ?? activeCallId;
  const items: LatestNotificationItem[] = [
    ...(activeCall ? [activeCall.item] : []),
    ...[...rowsDesc]
      .reverse()
      .filter(isActionableOrbRow)
      .map(toLatestNotificationItem),
  ];

  return {
    items,
    cursor,
    unreadCount,
    activeCallId,
    liveCallId: liveCallSignalId,
    etag: latestNotificationsEtag(cursor, unreadCount, activeCallId, liveCallSignalId),
  };
}

export async function listNotifications(
  database: Database,
  p: {
    userId: string;
    page?: number;
    limit?: number;
    filter?: NotificationFilter;
    type?: NotificationType;
    networkMode?: NetworkMode;
  },
): Promise<{
  items: NotificationDto[];
  notifications: NotificationDto[];
  unreadCount: number;
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  hasPrevious: boolean;
  hasNext: boolean;
}> {
  const pageSize = Math.min(MAX_NOTIFICATIONS_PER_PAGE, Math.max(1, Math.floor(p.limit ?? MAX_NOTIFICATIONS_PER_PAGE)));
  const page = Math.max(1, Math.floor(p.page ?? 1));
  const offset = (page - 1) * pageSize;
  const resolvedType = p.type ?? notificationFilterToType(p.filter);
  const mode = parseNetworkMode(p.networkMode);

  const whereClause = and(
    eq(notifications.userId, p.userId),
    eq(notifications.networkMode, mode),
    ...(resolvedType ? [eq(notifications.type, resolvedType)] : []),
  );

  const [rows, totalRow, unreadCount] = await Promise.all([
    database
      .select({
        notification: notifications,
        senderName: profiles.displayName,
        senderUsername: profiles.username,
        senderAvatarUrl: profiles.avatarUrl,
        conversationId: chatCalls.conversationId,
        senderUserId: chatCalls.callerId,
      })
      .from(notifications)
      .leftJoin(
        chatCalls,
        sql`${chatCalls.id} = case when ${notifications.dedupeKey} like 'call:missed:%' then substring(${notifications.dedupeKey} from 13)::uuid else null end`,
      )
      .leftJoin(
        profiles,
        eq(
          profiles.userId,
          sql`coalesce(${notifications.metadata}->>'senderUserId', ${notifications.metadata}->'sender'->>'userId', ${chatCalls.callerId})`,
        ),
      )
      .where(whereClause)
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(pageSize)
      .offset(offset),
    database
      .select({ total: count() })
      .from(notifications)
      .where(whereClause),
    countUnreadNotifications(database, p.userId, mode),
  ]);

  const totalCount = Number(totalRow[0]?.total ?? 0);
  const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / pageSize);

  const items: NotificationDto[] = rows.map(({ notification: r, senderName, senderUsername, senderAvatarUrl, conversationId, senderUserId }) => {
      const stored = (r.metadata as NotificationMetadataDto | null) ?? {};
      const metadata: NotificationMetadataDto = { ...stored };
      const title = r.title.toLowerCase();
      const amountMatch = r.body.match(/([0-9][0-9,]*(?:\.[0-9]+)?)\s*([A-Z0-9]{1,12})/);
      const chainMatch = r.body.match(/ on ([^.]+?)\.?$/i);

      if (!metadata.category) {
        metadata.category = title.includes("call")
          ? "call"
          : title.includes("bridge")
            ? "bridge"
            : title.includes("gateway")
              ? "gateway"
              : r.type;
      }
      if (!metadata.actionUrl) {
        metadata.actionUrl = metadata.category === "call" && conversationId
          ? `/chat?conversation=${conversationId}`
          : metadata.category === "bridge"
            ? "/bridge?tab=history"
            : metadata.category === "gateway"
              ? "/gateway?tab=history"
              : r.type === "payment"
                ? "/activity"
                : r.type === "security"
                  ? "/profile?section=security"
                  : "/chat";
      }
      if (!metadata.actionLabel) {
        metadata.actionLabel = metadata.category === "call"
          ? "Call Back"
          : metadata.category === "chat"
            ? "Open Chat"
            : metadata.category === "bridge"
              ? "View Bridge"
              : metadata.category === "gateway"
                ? "View Gateway"
                : r.type === "payment"
                  ? "View Activity"
                  : "Open";
      }
      if (!metadata.sender && (senderName || senderUsername || senderAvatarUrl)) {
        metadata.sender = {
          userId: senderUserId ?? undefined,
          name: senderName ?? senderUsername ?? "Fazer user",
          username: senderUsername ?? undefined,
          avatarUrl: senderAvatarUrl,
        };
      }
      if (!metadata.conversationId && conversationId) metadata.conversationId = conversationId;
      if (!metadata.destChain && metadata.category === "bridge" && chainMatch?.[1]) {
        metadata.destChain = chainMatch[1];
      }
      if (!metadata.chain && metadata.category === "payment" && chainMatch?.[1]) {
        metadata.chain = chainMatch[1];
      }
      if (!metadata.amountUsdc && amountMatch?.[1]) metadata.amountUsdc = amountMatch[1];
      if (!metadata.assetSymbol && amountMatch?.[2]) metadata.assetSymbol = amountMatch[2].toUpperCase() as NotificationMetadataDto["assetSymbol"];
      if (!metadata.status) metadata.status = title.includes("missed") ? "Missed call" : "Completed";

      return {
        id: r.id,
        type: r.type,
        title: r.title,
        body: r.body,
        metadata,
        readAt: r.readAt ? r.readAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      };
    });

  return {
    items,
    notifications: items,
    unreadCount,
    page,
    pageSize,
    totalCount,
    totalPages,
    hasPrevious: page > 1,
    hasNext: page < totalPages,
  };
}

/**
 * Permanently deletes all notifications belonging to the authenticated user.
 */
export async function deleteAllNotifications(
  database: Database,
  userId: string,
  inputMode?: NetworkMode,
): Promise<{ deletedCount: number; unreadCount: number }> {
  const mode = parseNetworkMode(inputMode);
  const deleted = await database
    .delete(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.networkMode, mode)))
    .returning({ id: notifications.id });

  await emitWalletNotificationEvent(userId, { unreadCount: 0, networkMode: mode, cleared: true });
  return { deletedCount: deleted.length, unreadCount: 0 };
}

export async function markNotificationsRead(
  database: Database,
  p: {
    userId: string;
    target: { id: string } | { all: true };
    now?: Date;
    networkMode?: NetworkMode;
  },
): Promise<{ unreadCount: number }> {
  const now = p.now ?? new Date();
  const mode = parseNetworkMode(p.networkMode);
  if ("all" in p.target) {
    await database
      .update(notifications)
      .set({ readAt: now })
      .where(and(eq(notifications.userId, p.userId), eq(notifications.networkMode, mode), isNull(notifications.readAt)));
  } else if (UUID_REGEX.test(p.target.id)) {
    await database
      .update(notifications)
      .set({ readAt: now })
      .where(
        and(
          eq(notifications.userId, p.userId),
          eq(notifications.networkMode, mode),
          eq(notifications.id, p.target.id),
          isNull(notifications.readAt),
        ),
      );
  }

  const unreadCount = await countUnreadNotifications(database, p.userId, mode);
  emitWalletNotificationEvent(p.userId, { unreadCount, networkMode: mode });
  return { unreadCount };
}
