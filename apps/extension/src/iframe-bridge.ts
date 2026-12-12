import {
  addStorageChangedListener,
  extensionContextValid,
  readLocalStorage,
  removeStorageChangedListener,
  sendRuntimeMessage,
} from "./extension-context.ts";
import { postToFrame } from "./frame-post.ts";
import { ORB_POLL_NOW_MESSAGE } from "./orb-notifications.ts";
import {
  asUnifiedState,
  FAZER_API_PROXY_REQUEST,
  FAZER_API_PROXY_RESPONSE,
  FAZER_BALANCE_INVALIDATE,
  FAZER_BOOTSTRAP_STATE,
  FAZER_IFRAME_READY,
  FAZER_NETWORK_MODE_INTENT,
  FAZER_UNIFIED_GET,
  FAZER_UNIFIED_PATCH,
  UNIFIED_STATE_KEY,
  type FazerUnifiedState,
} from "./sync-store.ts";

/**
 * Connects an embedded Fazer iframe (inside float.html, panel.html, or popup.html) to the
 * background worker's canonical FazerUnifiedState store and first-party API proxy.
 */
export function connectUnifiedIframeBridge(frame: HTMLIFrameElement, webOrigin: string): () => void {
  let lastRevision = -1;

  const pushState = (state: FazerUnifiedState, force = false): void => {
    if (!frame.contentWindow) return;
    if (!force && state.revision <= lastRevision && state.revision > 0) return;
    lastRevision = Math.max(lastRevision, state.revision);
    postToFrame(frame, webOrigin, { type: FAZER_BOOTSTRAP_STATE, state });
  };

  const fetchAndPush = (force = false): void => {
    if (!extensionContextValid()) return;
    void sendRuntimeMessage({ type: FAZER_UNIFIED_GET })
      .then(async (response) => {
        const res = response as { ok?: unknown; state?: unknown } | undefined;
        if (res?.ok === true && res.state) {
          pushState(asUnifiedState(res.state), force);
          return;
        }
        const stored = await readLocalStorage(UNIFIED_STATE_KEY);
        pushState(asUnifiedState(stored[UNIFIED_STATE_KEY]), force);
      })
      .catch(async () => {
        const stored = await readLocalStorage(UNIFIED_STATE_KEY);
        pushState(asUnifiedState(stored[UNIFIED_STATE_KEY]), force);
      });
  };

  const onMessage = (event: MessageEvent): void => {
    if (event.source !== frame.contentWindow || event.origin !== webOrigin) return;
    const data = event.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object") return;

    if (data.type === FAZER_IFRAME_READY) {
      fetchAndPush(true);
      // Opening the UI is the on-demand poll trigger for the notification orb too: one forced poll
      // per iframe mount, throttled further by the watcher itself.
      if (extensionContextValid()) {
        void sendRuntimeMessage({ type: ORB_POLL_NOW_MESSAGE }).catch(() => { });
      }
      return;
    }

    if (data.type === FAZER_BALANCE_INVALIDATE) {
      if (!extensionContextValid()) return;
      void sendRuntimeMessage({
        type: FAZER_BALANCE_INVALIDATE,
        networkMode: data.networkMode === "testnet" || data.networkMode === "mainnet" ? data.networkMode : undefined,
      }).then((response) => {
        const res = response as { ok?: unknown; state?: unknown } | undefined;
        if (res?.ok === true && res.state) pushState(asUnifiedState(res.state), true);
      });
      return;
    }

    if (data.type === FAZER_NETWORK_MODE_INTENT) {
      // A user mode toggle inside the framed website: forward it as a timestamped intent so the
      // worker can order it against every other surface's intent instead of last-writer-wins.
      const mode = data.mode === "testnet" ? "testnet" : data.mode === "mainnet" ? "mainnet" : null;
      const at = typeof data.at === "number" && Number.isFinite(data.at) ? data.at : 0;
      if (!mode || at <= 0 || !extensionContextValid()) return;
      void sendRuntimeMessage({
        type: FAZER_UNIFIED_PATCH,
        patch: { networkModeIntent: { mode, at, source: "frame" } },
      }).then((response) => {
        const res = response as { ok?: unknown; state?: unknown } | undefined;
        if (res?.ok === true && res.state) pushState(asUnifiedState(res.state), true);
      });
      return;
    }

    if (data.type === FAZER_API_PROXY_REQUEST && typeof data.requestId === "string" && data.requestId.length <= 120) {
      const requestId = data.requestId;
      if (!extensionContextValid()) {
        postToFrame(frame, webOrigin, { type: FAZER_API_PROXY_RESPONSE, requestId, ok: false, status: 503, data: null, etag: null });
        return;
      }
      void sendRuntimeMessage({
        type: FAZER_API_PROXY_REQUEST,
        method: data.method,
        path: data.path,
        headers: data.headers,
        body: data.body,
      })
        .then((response) => {
          const res = (response ?? {}) as Record<string, unknown>;
          postToFrame(frame, webOrigin, {
            type: FAZER_API_PROXY_RESPONSE,
            requestId,
            ok: res.ok === true,
            status: typeof res.status === "number" ? res.status : 503,
            data: res.data ?? null,
            etag: typeof res.etag === "string" ? res.etag : null,
          });
        })
        .catch(() => {
          postToFrame(frame, webOrigin, { type: FAZER_API_PROXY_RESPONSE, requestId, ok: false, status: 503, data: null, etag: null });
        });
    }
  };

  const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== "local" || !(UNIFIED_STATE_KEY in changes)) return;
    pushState(asUnifiedState(changes[UNIFIED_STATE_KEY].newValue), true);
  };

  window.addEventListener("message", onMessage);
  addStorageChangedListener(onStorageChanged);

  return () => {
    window.removeEventListener("message", onMessage);
    removeStorageChangedListener(onStorageChanged);
  };
}
