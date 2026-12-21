export const EXTENSION_PUSH_ENDPOINT_KEY = "fazer_ext_push_endpoint" as const;
export const EXTENSION_PUSH_VAPID_KEY = "fazer_ext_push_vapid" as const;

export interface ExtensionPushPayload {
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
  createdAt?: string;
  category?: string;
  assetSymbol?: string;
  chain?: string;
  callerHandle?: string | null;
  suppressWhenVisible?: boolean;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = `${base64String}${padding}`.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer | null): string | null {
  if (!buffer) return null;
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function isPushPayloadStale(payload: Pick<ExtensionPushPayload, "kind" | "createdAt">, nowMs: number): boolean {
  const createdAtMs = typeof payload.createdAt === "string" ? Date.parse(payload.createdAt) : NaN;
  if (!Number.isFinite(createdAtMs)) return false;
  const ageMs = nowMs - createdAtMs;
  return payload.kind === "call" ? ageMs > 45_000 : ageMs > 90_000;
}

interface PushManagerLike {
  getSubscription(): Promise<PushSubscription | null>;
  subscribe(options: PushSubscriptionOptionsInit): Promise<PushSubscription>;
}

export type EnsureExtensionPushResult =
  | { ok: true; status: "unchanged" | "subscribed"; endpoint: string }
  | { ok: false; reason: "unsupported" | "missing-keys" | "subscribe-failed" };

export async function ensureExtensionPushSubscription(input: {
  pushManager: PushManagerLike | null | undefined;
  vapidPublicKey: string | null | undefined;
  apiOrigin: string;
  fetchImpl?: typeof fetch;
  storedEndpoint?: string | null;
  saveStoredEndpoint?: (endpoint: string | null) => void | Promise<void>;
}): Promise<EnsureExtensionPushResult> {
  if (!input.pushManager || !input.vapidPublicKey?.trim()) return { ok: false, reason: "unsupported" };
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  try {
    const existing = await input.pushManager.getSubscription();
    const subscription =
      existing ??
      (await input.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(input.vapidPublicKey.trim()) as BufferSource,
      }));
    if (!subscription?.endpoint) return { ok: false, reason: "subscribe-failed" };
    if (subscription.endpoint === input.storedEndpoint) {
      lastUnsubscribedEndpoint = null;
      return { ok: true, status: "unchanged", endpoint: subscription.endpoint };
    }
    const p256dh = arrayBufferToBase64Url(subscription.getKey("p256dh"));
    const auth = arrayBufferToBase64Url(subscription.getKey("auth"));
    if (!p256dh || !auth) return { ok: false, reason: "missing-keys" };
    const response = await fetchImpl(`${input.apiOrigin}/api/notifications/push/subscribe`, {
      method: "POST",
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ endpoint: subscription.endpoint, keys: { p256dh, auth } }),
    });
    if (!response.ok) return { ok: false, reason: "subscribe-failed" };
    await input.saveStoredEndpoint?.(subscription.endpoint);
    lastUnsubscribedEndpoint = null;
    return { ok: true, status: "subscribed", endpoint: subscription.endpoint };
  } catch {
    return { ok: false, reason: "subscribe-failed" };
  }
}

// The DELETE is best-effort and idempotent server-side, but a logout can race two teardown
// paths (push disable + sign-out sync) onto the same endpoint: one request per endpoint.
let lastUnsubscribedEndpoint: string | null = null;
let inFlightUnsubscribe: Promise<void> | null = null;

export async function unsubscribeExtensionPush(input: {
  pushManager: Pick<PushManagerLike, "getSubscription"> | null | undefined;
  apiOrigin: string;
  fetchImpl?: typeof fetch;
  clearStoredEndpoint?: () => void | Promise<void>;
}): Promise<{ ok: boolean }> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  try {
    const subscription = await input.pushManager?.getSubscription();
    if (subscription?.endpoint) {
      const endpoint = subscription.endpoint;
      if (endpoint !== lastUnsubscribedEndpoint) {
        lastUnsubscribedEndpoint = endpoint;
        if (!inFlightUnsubscribe) {
          inFlightUnsubscribe = Promise.resolve(
            fetchImpl(`${input.apiOrigin}/api/notifications/push/unsubscribe`, {
              method: "DELETE",
              credentials: "include",
              redirect: "error",
              cache: "no-store",
              headers: { "content-type": "application/json", accept: "application/json" },
              body: JSON.stringify({ endpoint }),
            }),
          )
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              inFlightUnsubscribe = null;
            });
        }
        await inFlightUnsubscribe;
      }
      await subscription.unsubscribe().catch(() => false);
    }
    await input.clearStoredEndpoint?.();
    return { ok: true };
  } catch {
    await Promise.resolve(input.clearStoredEndpoint?.()).catch(() => undefined);
    return { ok: false };
  }
}

export type ExtensionPushHandleResult = ExtensionPushPayload["kind"] | "stale";

export async function handleExtensionPushPayload(
  payload: ExtensionPushPayload,
  callbacks: {
    onIncomingCallWake: (payload: ExtensionPushPayload) => void | Promise<void>;
    onCallEnded: (payload: ExtensionPushPayload) => void | Promise<void>;
    onCallAnswered?: (payload: ExtensionPushPayload) => void | Promise<void>;
    onNotificationWake: (payload: ExtensionPushPayload) => void | Promise<void>;
    now?: () => number;
  },
): Promise<ExtensionPushHandleResult> {
  // Cleanup must still run when an offline device receives a delayed dismissal.
  if (payload.kind === "call-ended") {
    await callbacks.onCallEnded(payload);
    return "call-ended";
  }
  if (payload.kind === "call-answered") {
    await callbacks.onCallAnswered?.(payload);
    return "call-answered";
  }
  const nowMs = callbacks.now?.() ?? Date.now();
  if (isPushPayloadStale(payload, nowMs)) return "stale";
  if (payload.kind === "call") {
    await callbacks.onIncomingCallWake(payload);
    return "call";
  }
  await callbacks.onNotificationWake(payload);
  return "notification";
}
