/* Fazer Web Push service worker: OS notifications keep working after app tabs close. */

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), clearExpiredRings()]));
});

/**
 * Closes every OS notification for a call: deterministic `fazer-call-<id>` tag first, then a
 * full scan matching `data.callId` (covers the legacy `call-<id>` tag and any missed edge).
 */
async function clearExpiredRings() {
  const notifications = await self.registration?.getNotifications?.().catch(() => []);
  for (const notification of notifications || []) {
    const data = notification.data;
    if (data?.kind === "call" && Date.now() - Date.parse(data.createdAt) >= 45_000) notification.close();
  }
}

const dismissedRings = new Set();
async function closeCallNotifications(callId, legacyTag) {
  if (!callId && !legacyTag) return;
  if (callId) {
    dismissedRings.add(callId);
    if (dismissedRings.size > 128) dismissedRings.delete(dismissedRings.values().next().value);
  }
  const closed = new Set();
  if (callId) {
    const byTag = await self.registration.getNotifications({ tag: `fazer-call-${callId}` }).catch(() => []);
    for (const notification of byTag) {
      notification.close();
      closed.add(notification);
    }
  }
  if (legacyTag) {
    const byLegacyTag = await self.registration.getNotifications({ tag: legacyTag }).catch(() => []);
    for (const notification of byLegacyTag) {
      if (closed.has(notification)) continue;
      notification.close();
      closed.add(notification);
    }
  }
  const all = await self.registration.getNotifications().catch(() => []);
  for (const notification of all) {
    if (closed.has(notification)) continue;
    if (callId && notification.data && notification.data.callId === callId) {
      notification.close();
    }
  }
}

/* App tabs post CALL_DISMISS_NOTIFICATION the instant a call is accepted, declined, ended,
   or missed anywhere, so the OS push never lingers out of sync. */
self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type !== "CALL_DISMISS_NOTIFICATION" || !data.callId) return;
  const closing = closeCallNotifications(data.callId, null);
  if (typeof event.waitUntil === "function") event.waitUntil(closing);
});

self.addEventListener("push", (event) => {
  if (!event.data) return;
  event.waitUntil((async () => {
    let payload;
    try {
      payload = event.data.json();
    } catch {
      return;
    }

    if (payload.kind === "call-answered" && payload.callId) {
      await closeCallNotifications(payload.callId, payload.tag);
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true }).catch(() => []);
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin) {
          client.postMessage({ type: "CALL_ACTION", action: "SYNC", callId: payload.callId });
        }
      }
      return;
    }
    if (payload.kind === "call-ended") {
      // Whatever the terminal state, the ringing notification (deterministic fazer-call tag)
      // always closes first. Missed/cancelled then falls through to show the missed-call card.
      await closeCallNotifications(payload.callId, payload.tag);
      if (payload.callId) {
        const windowClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true }).catch(() => []);
        for (const client of windowClients) {
          if (new URL(client.url).origin === self.location.origin) {
            client.postMessage({
              type: "CALL_ACTION",
              action: "ENDED",
              callId: payload.callId,
              status: payload.callStatus || "ended",
            });
          }
        }
      }
      if (payload.callStatus !== "missed" && payload.callStatus !== "cancelled") {
        return;
      }
    }

    // Push providers can redeliver after the browser/device was offline. Durable rows stay in
    // the notification list, but stale payloads must never replay as live OS notifications.
    const createdAtMs = typeof payload.createdAt === "string" ? Date.parse(payload.createdAt) : NaN;
    if (Number.isFinite(createdAtMs)) {
      const ageMs = Date.now() - createdAtMs;
      if (payload.kind === "call" && ageMs > 45_000) return;
      if (payload.kind !== "call" && ageMs > 90_000) return;
    }

    // Foreground suppression: routine in-app notifications are already visible when a
    // Fazer tab is focused. Calls still ring via the in-app sheet, but never get here.
    if (payload.kind === "notification" && payload.suppressWhenVisible && payload.conversationId) {
      const windowClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const isViewingThread = windowClients.some(
        (client) =>
          new URL(client.url).origin === self.location.origin &&
          client.visibilityState === "visible" &&
          client.url.includes(payload.conversationId),
      );
      if (isViewingThread) return;
    }

    // Calls always use a deterministic tag so any accept/decline/end anywhere can close the
    // OS notification instantly, no matter which payload tag the server sent.
    const deterministicCallTag = payload.kind === "call" && payload.callId ? `fazer-call-${payload.callId}` : null;
    if (payload.kind === "call" && (!payload.callId || dismissedRings.has(payload.callId))) return;
    const showOptions = {
      body: payload.body || "",
      icon: payload.icon || "/apple-icon.png",
      badge: payload.badge || "/icon.svg",
      tag: deterministicCallTag || payload.tag || `fazer-${Date.now()}`,
      renotify: Boolean(payload.renotify),
      requireInteraction: payload.kind !== "call" && Boolean(payload.requireInteraction),
      data: { ...payload, callId: payload.callId || payload.data?.callId },
      ...(payload.kind === "call" ? { silent: false } : {}),
      ...(Array.isArray(payload.actions) && payload.actions.length > 0 ? { actions: payload.actions } : {}),
    };

    await self.registration.showNotification(payload.title || "Fazer", showOptions);

    if (payload.kind === "call" && payload.callId) {
      if (dismissedRings.has(payload.callId)) return closeCallNotifications(payload.callId, null);
      // The push reaches the browser even when every Fazer tab is backgrounded, frozen or its
      // chat stream dropped - the moments polling alone rings too late or never. Wake every open
      // Fazer window so it syncs the ringing call now instead of waiting for a throttled timer.
      const windowClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true }).catch(() => []);
      for (const client of windowClients) {
        if (new URL(client.url).origin === self.location.origin) {
          client.postMessage({ type: "CALL_NOTIFICATION_SHOWN", callId: payload.callId });
          client.postMessage({ type: "CALL_ACTION", action: "SYNC", callId: payload.callId });
        }
      }
      // Best effort while awake. Never extend the worker lifetime to wait.
      if (Number.isFinite(createdAtMs) && typeof self.setTimeout === "function") {
        self.setTimeout(() => {
          if (!dismissedRings.has(payload.callId)) void closeCallNotifications(payload.callId, null);
        }, Math.min(45_000, Math.max(0, createdAtMs + 45_000 - Date.now())));
      }
      if (typeof fetch === "function") {
        const ack = await fetch(`/api/chat/calls/${payload.callId}/ringing`, {
          method: "POST",
          credentials: "same-origin",
        }).catch(() => undefined);
        const status = ack?.ok ? (await ack.json().catch(() => null))?.call?.status : null;
        if ([401, 403, 404, 409].includes(ack?.status) || (status && status !== "ringing")) {
          await closeCallNotifications(payload.callId, null);
        }
      }
    }
  })());
});

async function focusOrOpenFazer(payload) {
  const target = new URL(payload.url || "/chat", self.location.origin);
  const targetUrl = target.origin === self.location.origin ? target.href : "/chat";
  const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const origin = self.location.origin;
  const matchingClients = allClients.filter((client) => new URL(client.url).origin === origin);
  const fazerClient =
    matchingClients.find((client) => client.visibilityState === "visible") ||
    matchingClients.find((client) => client.url.includes("/chat")) ||
    matchingClients[0];

  if (fazerClient) {
    if (payload.kind === "call" && payload.callId) {
      // Silent background accept: hand ACCEPT to every open Fazer tab without focusing
      // anything - the user stays on the site they are on while WebRTC audio connects.
      const msg = { type: "CALL_ACTION", action: "ACCEPT", callId: payload.callId };
      for (const client of matchingClients) {
        client.postMessage(msg);
      }
      return;
    }
    if (payload.url) {
      await fazerClient.navigate(new URL(targetUrl, origin).toString()).catch(() => fazerClient);
    }
    await fazerClient.focus();
    return;
  }

  const url = new URL(targetUrl, origin);
  if (payload.kind === "call" && payload.callId) {
    url.pathname = "/call";
    url.searchParams.set("callId", payload.callId);
    url.searchParams.set("callAction", "accept");
    url.searchParams.set("answerCall", payload.callId);
  }
  await self.clients.openWindow(url.toString());
}

self.addEventListener("notificationclick", (event) => {
  const payload = event.notification.data || {};
  event.notification.close();
  if (payload.kind === "call" && (dismissedRings.has(payload.callId) ||
      Date.now() - Date.parse(payload.createdAt) > 45_000)) return;

  if (event.action === "decline" && payload.callId) {
    event.waitUntil((async () => {
      const origin = self.location.origin;
      const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of allClients) {
        if (new URL(client.url).origin === origin) {
          client.postMessage({ type: "CALL_ACTION", action: "DECLINE", callId: payload.callId });
        }
      }
      await fetch(`/api/chat/calls/${payload.callId}/decline`, {
        method: "POST",
        credentials: "same-origin",
      }).catch(() => undefined);
    })());
    return;
  }

  event.waitUntil(focusOrOpenFazer(payload));
});
