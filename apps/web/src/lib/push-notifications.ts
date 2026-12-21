import { createHash } from "node:crypto";
import { sendNotification, setVapidDetails } from "web-push";
import { and, eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { pushSubscriptions } from "@/db/schema";
import { pushEnv } from "./env";
import { log } from "./log";
import { isAllowedPushEndpoint } from "./ssrf-guard";

export interface PushNotificationPayload {
  kind: "notification" | "call" | "call-ended" | "call-answered";
  title: string;
  body: string;
  url?: string;
  tag?: string;
  icon?: string;
  badge?: string;
  requireInteraction?: boolean;
  renotify?: boolean;
  actions?: { action: "accept" | "decline"; title: string }[];
  callId?: string;
  conversationId?: string;
  callStatus?: string;
  notificationId?: string;
  /** Creation timestamp used by the service worker to suppress delayed stale replays. */
  createdAt?: string;
  category?: string;
  assetSymbol?: string;
  chain?: string;
  callerHandle?: string | null;
  /** Routine chat pushes are redundant while the recipient is visibly in that exact thread. */
  suppressWhenVisible?: boolean;
}

interface PushDispatchOptions {
  urgency?: "very-low" | "low" | "normal" | "high";
  ttlSeconds?: number;
  topic?: string;
}

let vapidConfigured = false;

function configureVapid() {
  if (vapidConfigured) return;
  const env = pushEnv();
  setVapidDetails(env.VAPID_SUBJECT, env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  vapidConfigured = true;
}

/** Upserts a browser push subscription for the signed-in user/device endpoint. */
export async function savePushSubscription(
  database: Database,
  p: { userId: string; endpoint: string; p256dh: string; auth: string; userAgent?: string | null },
) {
  const now = new Date();
  const [row] = await database
    .insert(pushSubscriptions)
    .values({
      userId: p.userId,
      endpoint: p.endpoint,
      p256dh: p.p256dh,
      auth: p.auth,
      userAgent: p.userAgent ?? null,
      enabled: true,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId: p.userId,
        p256dh: p.p256dh,
        auth: p.auth,
        userAgent: p.userAgent ?? null,
        enabled: true,
        updatedAt: now,
      },
    })
    .returning({ id: pushSubscriptions.id });
  return row;
}

/** Disables/removes the current device's endpoint without touching the user's other devices. */
export async function disablePushSubscription(database: Database, p: { userId: string; endpoint: string }) {
  await database
    .update(pushSubscriptions)
    .set({ enabled: false, updatedAt: new Date() })
    .where(and(eq(pushSubscriptions.userId, p.userId), eq(pushSubscriptions.endpoint, p.endpoint)));
}

export async function isPushEndpointEnabled(database: Database, p: { userId: string; endpoint: string }) {
  const [row] = await database
    .select({ enabled: pushSubscriptions.enabled })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, p.userId), eq(pushSubscriptions.endpoint, p.endpoint)))
    .limit(1);
  return row?.enabled === true;
}

async function pruneEndpoint(database: Database, endpoint: string) {
  await database.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
}

const SAFE_PUSH_TOPIC_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * Normalizes an RFC 8030 `Topic` header to at most 32 URL-safe base64 characters.
 * `web-push` throws on topics longer than 32 chars (such as `chat-<uuid>`), which
 * silently aborted push delivery before hitting push providers.
 */
export function normalizePushTopic(topic?: string): string | undefined {
  const trimmed = topic?.trim();
  if (!trimmed) return undefined;
  if (SAFE_PUSH_TOPIC_REGEX.test(trimmed)) return trimmed;
  return createHash("sha256").update(trimmed).digest("base64url").slice(0, 32);
}

/**
 * Sends one encrypted Web Push payload to every enabled device for a user. Dead endpoints are pruned;
 * push delivery is best-effort and never throws into the caller's primary operation.
 */
export async function sendPushToUser(
  database: Database,
  userId: string,
  payload: PushNotificationPayload,
  opts: PushDispatchOptions = {},
): Promise<{ sent: number; pruned: number }> {
  const subscriptions = await database
    .select({
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
    })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.enabled, true)));
  if (subscriptions.length === 0) return { sent: 0, pruned: 0 };

  configureVapid();
  const normalizedTopic = normalizePushTopic(opts.topic);
  let sent = 0;
  let pruned = 0;
  // Defense in depth for rows written before subscribe-time validation: a non-vendor endpoint is
  // pruned rather than POSTed to, since pushing to it is a blind SSRF.
  for (const s of subscriptions.filter((s) => !isAllowedPushEndpoint(s.endpoint))) {
    await pruneEndpoint(database, s.endpoint).catch(() => undefined);
    pruned += 1;
  }
  const deliverable = subscriptions.filter((s) => isAllowedPushEndpoint(s.endpoint));
  if (deliverable.length === 0) return { sent: 0, pruned };
  await Promise.all(
    deliverable.map(async (subscription) => {
      try {
        await sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          JSON.stringify(payload),
          {
            TTL: opts.ttlSeconds ?? 300,
            urgency: opts.urgency ?? "normal",
            timeout: 3000,
            ...(normalizedTopic ? { topic: normalizedTopic } : {}),
          },
        );
        sent += 1;
      } catch (error) {
        const statusCode = typeof error === "object" && error && "statusCode" in error
          ? Number((error as { statusCode?: unknown }).statusCode)
          : 0;
        // 404/410: the endpoint is gone. 403: the push service rejects our sender identity for
        // this endpoint - subscriptions registered under previous VAPID keys can never succeed
        // again, so retrying them on every webhook is pure noise either way.
        if (statusCode === 404 || statusCode === 410 || statusCode === 403) {
          pruned += 1;
          await pruneEndpoint(database, subscription.endpoint);
          return;
        }
        log.warn("web push send failed", {
          statusCode,
          endpointHost: safeEndpointHost(subscription.endpoint),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }),
  );
  return { sent, pruned };
}

/** Never logs the signed endpoint; the host is enough for provider diagnostics. */
function safeEndpointHost(endpoint: string): string | null {
  try {
    return new URL(endpoint).host;
  } catch {
    return null;
  }
}
