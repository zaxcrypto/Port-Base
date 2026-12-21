import { asExtensionPalette, type ExtensionPalette, type ExtensionTheme } from "./brand.ts";
import { OPEN_SIDE_PANEL_MESSAGE } from "./extension-mode.ts";
import { OPEN_SIDE_PANEL_PAGE_EVENT } from "./install-onboarding.ts";
import { APP_LOCK_SYNC_KEY, asAppLockSyncHint, type AppLockSyncHint, SYNC_KEY } from "./messages.ts";
import {
  asUnifiedState,
  FAZER_BALANCE_INVALIDATE,
  FAZER_UNIFIED_PATCH,
  FAZER_UNIFIED_STATE_BROADCAST,
  shouldAdoptRemoteNetworkMode,
  UNIFIED_STATE_KEY,
  type FazerUnifiedState,
  type FazerUnifiedStatePatch,
  type SyncNetworkMode,
} from "./sync-store.ts";
import {
  asCallIslandState,
  asCallRehydrationIslandState,
  asEndedCallIds,
  asMicPermissionState,
  CALL_ACTION_EVENT,
  CALL_ACTION_MESSAGE,
  CALL_ENDED_EVENT,
  CALL_ENDED_SYNC_MESSAGE,
  CALL_MIC_PERMISSION_EVENT,
  CALL_MIC_PERMISSION_MESSAGE,
  CALL_REHYDRATION_EVENT,
  CALL_REHYDRATION_SESSION_KEY,
  CALL_STATE_EVENT,
  CALL_STATE_MESSAGE,
  ENDED_CALL_IDS_STORAGE_KEY,
  isCallActionMessage,
  mergeEndedCallIds,
  MIC_PERMISSION_STORAGE_KEY,
  type MicPermissionState,
} from "./call-sync.ts";
import {
  EXTENSION_CALL_KEY_STORAGE_KEY,
  EXTENSION_CALL_OWNER_EVENT,
  EXTENSION_CALL_OWNER_MESSAGE,
  EXTENSION_CALL_OWNER_STORAGE_KEY,
  asExtensionCallKeyRecord,
} from "./offscreen-call-crypto.ts";
import { EXTENSION_CALL_KEY_SYNC_MESSAGE } from "./offscreen-messages.ts";
import {
  addRuntimeMessageListener,
  addStorageChangedListener,
  extensionContextValid,
  readLocalStorage,
  removeLocalStorage,
  sendRuntimeMessage,
  writeLocalStorage,
  writeSessionStorage,
} from "./extension-context.ts";

const ORB_POLL_FORWARD_MIN_GAP_MS = 10_000;
const APP_LOCK_STORAGE_KEY = "fazer:app_lock_state";
const APP_LOCK_EVENT = "fazer:app-lock-state";
const APP_LOCK_EXTERNAL_EVENT = "fazer:app-lock-external";

function readLocalAppLock(): AppLockSyncHint | null {
  try {
    const raw = window.localStorage.getItem(APP_LOCK_STORAGE_KEY);
    if (!raw) return null;
    return asAppLockSyncHint(JSON.parse(raw));
  } catch {
    return null;
  }
}

function applyRemoteAppLock(hint: AppLockSyncHint): void {
  const local = readLocalAppLock();
  if (
    local &&
    (local.updatedAt > hint.updatedAt || (local.updatedAt === hint.updatedAt && local.locked === hint.locked))
  ) {
    return;
  }
  try {
    window.localStorage.setItem(APP_LOCK_STORAGE_KEY, JSON.stringify(hint));
  } catch {
    // Partitioned storage write is best-effort.
  }
  try {
    window.dispatchEvent(new CustomEvent<string>(APP_LOCK_EXTERNAL_EVENT, { detail: JSON.stringify(hint) }));
  } catch {
    // Event dispatch is best-effort.
  }
}

function connectAppLockSync(): void {
  if (!extensionContextValid()) return;

  window.addEventListener(APP_LOCK_EVENT, (event) => {
    if (!extensionContextValid()) return;
    try {
      const detail = (event as CustomEvent<unknown>).detail;
      const raw = typeof detail === "string" ? JSON.parse(detail) : detail;
      const hint = asAppLockSyncHint(raw);
      if (!hint) return;
      void writeLocalStorage({ [APP_LOCK_SYNC_KEY]: hint });
      void sendRuntimeMessage({
        type: FAZER_UNIFIED_PATCH,
        patch: { appLock: { locked: hint.locked, updatedAt: hint.updatedAt } },
      });
    } catch {
      // Ignore malformed payloads or invalidated extension contexts.
    }
  });

  addStorageChangedListener((changes, area) => {
    if (area !== "local" || !(APP_LOCK_SYNC_KEY in changes)) return;
    const hint = asAppLockSyncHint(changes[APP_LOCK_SYNC_KEY].newValue);
    if (hint) applyRemoteAppLock(hint);
  });

  void readLocalStorage(APP_LOCK_SYNC_KEY).then((stored) => {
    const hint = asAppLockSyncHint(stored[APP_LOCK_SYNC_KEY]);
    if (hint) applyRemoteAppLock(hint);
  });
}

async function queryMicPermission(): Promise<MicPermissionState | null> {
  if (!navigator.permissions?.query) return null;
  try {
    const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
    return asMicPermissionState(status.state);
  } catch {
    return null;
  }
}

function publishMicPermission(state: MicPermissionState, callId: string | null = null, closeHelper = false): void {
  void sendRuntimeMessage({ type: CALL_MIC_PERMISSION_MESSAGE, state, callId, closeHelper });
  void writeLocalStorage({ [MIC_PERMISSION_STORAGE_KEY]: state });
}

function connectMicPermissionSync(): void {
  window.addEventListener(CALL_MIC_PERMISSION_EVENT, (event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (typeof detail !== "object" || detail === null) return;
    const input = detail as { state?: unknown; callId?: unknown; closeHelper?: unknown };
    const state = asMicPermissionState(input.state);
    if (!state) return;
    publishMicPermission(state, typeof input.callId === "string" ? input.callId : null, input.closeHelper === true);
  });

  if (!navigator.permissions?.query) return;
  void navigator.permissions
    .query({ name: "microphone" as PermissionName })
    .then((status) => {
      const state = asMicPermissionState(status.state);
      if (state) publishMicPermission(state);
      status.onchange = () => {
        const next = asMicPermissionState(status.state);
        if (next) publishMicPermission(next);
      };
    })
    .catch(() => { });
}

/**
 * The relay's local view of the ended-call blocklist: hydrated from extension storage and kept
 * current through storage-change events, so states and snapshots of terminal calls are dropped
 * in this relay before they can ever reach the worker.
 */
const relayEndedCallIds = new Set<string>();
let relayEndedIdsHydrated = false;

function hydrateRelayEndedCallIds(): void {
  void readLocalStorage(ENDED_CALL_IDS_STORAGE_KEY).then((stored) => {
    for (const id of asEndedCallIds(stored[ENDED_CALL_IDS_STORAGE_KEY])) relayEndedCallIds.add(id);
    relayEndedIdsHydrated = true;
  });
}

function readPageLedgerCallIds(): string[] {
  try {
    const raw = window.localStorage.getItem(ENDED_CALL_IDS_STORAGE_KEY);
    if (!raw) return [];
    return asEndedCallIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

function forwardEndedCallIds(callIds: readonly string[]): void {
  const clean = callIds.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 120);
  if (clean.length === 0) return;
  for (const id of clean) relayEndedCallIds.add(id);
  void sendRuntimeMessage({ type: CALL_ENDED_SYNC_MESSAGE, callIds: mergeEndedCallIds([], clean) });
}

/**
 * Ended-call propagation: the web CallProvider marks every terminal transition in the page's
 * ledger and raises `fazer:call-ended`; this bridge forwards ids into the worker-owned
 * chrome.storage.local ledger. A full sweep of the page ledger also runs on startup so ends
 * that no live relay ever saw still reach the worker the next time any Fazer tab opens.
 */
function connectEndedCallSync(): void {
  hydrateRelayEndedCallIds();
  forwardEndedCallIds(readPageLedgerCallIds());

  window.addEventListener(CALL_ENDED_EVENT, (event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    const callId =
      typeof detail === "object" && detail !== null && typeof (detail as { callId?: unknown }).callId === "string"
        ? ((detail as { callId: string }).callId as string)
        : null;
    if (callId) forwardEndedCallIds([callId]);
  });

  addStorageChangedListener((changes, area) => {
    if (area !== "local" || !(ENDED_CALL_IDS_STORAGE_KEY in changes)) return;
    for (const id of asEndedCallIds(changes[ENDED_CALL_IDS_STORAGE_KEY].newValue)) relayEndedCallIds.add(id);
  });
}

const ACTIVE_USER_STORAGE_KEY = "fazer:active_user_id";
const CHAT_KEY_DB_NAME = "fazer-e2ee-keystore";
const CHAT_KEY_STORE_NAME = "keys";

function openChatKeyVault(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(CHAT_KEY_DB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CHAT_KEY_STORE_NAME)) {
          db.createObjectStore(CHAT_KEY_STORE_NAME, { keyPath: "storageKey" });
        }
        if (!db.objectStoreNames.contains("pending_outbox")) {
          db.createObjectStore("pending_outbox", { keyPath: "clientId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Reads the active account's already-unlocked chat identity key from the Fazer origin's
 * IndexedDB vault. The copy into extension storage is required because an offscreen extension
 * document cannot read another origin's IndexedDB when zero Fazer tabs are open. The mirror is
 * account-bound and is removed as soon as sign-out or an account switch is observed.
 */
async function readActiveUnlockedChatKey(): Promise<Record<string, unknown> | null> {
  let userId: string | null = null;
  try {
    userId = window.localStorage.getItem(ACTIVE_USER_STORAGE_KEY);
  } catch {
    userId = null;
  }
  if (!userId) return null;
  const db = await openChatKeyVault();
  if (!db) return null;
  try {
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction(CHAT_KEY_STORE_NAME, "readonly");
        const req = tx.objectStore(CHAT_KEY_STORE_NAME).get(`${userId}:latest`);
        req.onsuccess = () => {
          const row = req.result as (Record<string, unknown> & { storageKey?: string }) | undefined;
          if (!row || row.userId !== userId || row.storageKey !== `${userId}:latest`) {
            resolve(null);
            return;
          }
          resolve({ ...row, syncedAt: Date.now() });
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } finally {
    db.close();
  }
}

/**
 * The mirrored chat key must never outlive App Lock: while the lock is engaged the extension
 * storage copy is wiped immediately and mirroring stays suspended until a real unlock.
 */
export function chatKeyMirrorBlockedByLock(lockHint: Pick<AppLockSyncHint, "locked"> | null): boolean {
  return lockHint?.locked === true;
}

let lastSyncedCallKeySignature: string | null | undefined = undefined;

async function syncExtensionCallKey(keyRecord: unknown, signature: string | null = null): Promise<void> {
  // Always wipe on an explicit lock transition when not yet synced null; skip redundant identical syncs.
  if (signature === lastSyncedCallKeySignature) return;
  lastSyncedCallKeySignature = signature;
  await removeLocalStorage(EXTENSION_CALL_KEY_STORAGE_KEY);
  const result = await sendRuntimeMessage({ type: EXTENSION_CALL_KEY_SYNC_MESSAGE, keyRecord });
  if (!(result as { ok?: boolean } | null)?.ok && lastSyncedCallKeySignature === signature) {
    lastSyncedCallKeySignature = undefined;
  }
}

function connectChatKeyMirrorSync(): void {
  let mirroring = false;
  let mirrorGeneration = 0;
  const mirror = async (): Promise<void> => {
    if (!extensionContextValid()) return;
    if (chatKeyMirrorBlockedByLock(readLocalAppLock())) {
      mirrorGeneration += 1;
      await syncExtensionCallKey(null);
      return;
    }
    if (mirroring) return;
    const generation = ++mirrorGeneration;
    mirroring = true;
    try {
      const row = await readActiveUnlockedChatKey();
      if (generation !== mirrorGeneration || chatKeyMirrorBlockedByLock(readLocalAppLock())) {
        await syncExtensionCallKey(null);
        return;
      }
      if (!row) {
        await syncExtensionCallKey(null);
        return;
      }
      const candidate = asExtensionCallKeyRecord(row);
      if (!candidate) {
        await syncExtensionCallKey(null);
        return;
      }
      if (generation !== mirrorGeneration || chatKeyMirrorBlockedByLock(readLocalAppLock())) {
        await syncExtensionCallKey(null);
        return;
      }
      const sig = `${candidate.userId}:${candidate.keyVersion}:${candidate.fingerprint}`;
      await syncExtensionCallKey(candidate, sig);
    } finally {
      mirroring = false;
    }
  };

  void mirror();
  window.addEventListener("storage", () => void mirror());
  window.addEventListener(CALL_STATE_EVENT, () => void mirror());
  const refreshMirror = () => {
    lastSyncedCallKeySignature = undefined;
    void mirror();
  };
  window.addEventListener(APP_LOCK_EVENT, refreshMirror);
  window.addEventListener(APP_LOCK_EXTERNAL_EVENT, refreshMirror);
  window.addEventListener("fazer:session-signed-in", () => {
    lastSyncedCallKeySignature = undefined;
    void mirror();
  });
  window.addEventListener("fazer:session-signed-out", () => {
    lastSyncedCallKeySignature = undefined;
    void syncExtensionCallKey(null);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshMirror();
  });
  window.addEventListener("focus", () => void mirror());
  setInterval(() => {
    if (document.visibilityState === "visible") void mirror();
  }, 30_000);
}

function publishExtensionCallOwner(callId: string | null): void {
  try {
    if (callId) window.localStorage.setItem(EXTENSION_CALL_OWNER_STORAGE_KEY, callId);
    else window.localStorage.removeItem(EXTENSION_CALL_OWNER_STORAGE_KEY);
    window.dispatchEvent(new CustomEvent<string | null>(EXTENSION_CALL_OWNER_EVENT, { detail: callId }));
  } catch {
    // Shared page storage is best-effort in partitioned contexts.
  }
}

/**
 * First-party UI sync from a top-level Fazer tab into extension storage. It reads no cookies or
 * tokens: signed-in state is only a boolean hint for extension shell copy. The separately scoped
 * chat key mirror above is the single exception required for extension-origin E2EE call signaling.
 */
function connectFazerSync(): void {
  if (!extensionContextValid()) return;

  // Yield the fallback OS alert when the website already showed this ring.
  navigator.serviceWorker?.addEventListener("message", (event) => {
    if (event.data?.type === "CALL_NOTIFICATION_SHOWN" && typeof event.data.callId === "string") {
      void sendRuntimeMessage({ type: "fazer/web-call-notification", callId: event.data.callId });
    }
  });
  connectAppLockSync();
  connectMicPermissionSync();
  connectEndedCallSync();
  connectChatKeyMirrorSync();

  // Notification events can arrive in bursts (SSE balance pushes, unread-count fan-out); forward
  // at most one forced poll per gap so a chatty page never becomes a /api/notifications/latest loop.
  let lastOrbPollForwardAt = 0;
  window.addEventListener("fazer:notification-event", () => {
    const now = Date.now();
    if (now - lastOrbPollForwardAt < ORB_POLL_FORWARD_MIN_GAP_MS) return;
    lastOrbPollForwardAt = now;
    try {
      void sendRuntimeMessage({ type: "fazer/poll-notifications", force: true });
    } catch {
      // Extension context may be invalidated after reload.
    }
  });

  // The CallProvider publishes compact call snapshots; the background worker rebroadcasts
  // them to every orb tab so the top-center call island stays live on any website.
  window.addEventListener(CALL_STATE_EVENT, (event) => {
    try {
      const detail = (event as CustomEvent<unknown>).detail;
      const state = asCallIslandState(detail);
      // Never relay a state for a call the blocklist already marks terminal. Dropped entirely
      // rather than rewritten to null: a fabricated null could wipe someone else's live call.
      if (state && relayEndedIdsHydrated && relayEndedCallIds.has(state.callId)) return;
      void sendRuntimeMessage({ type: CALL_STATE_MESSAGE, state });
    } catch {
      // Extension context may be invalidated after reload.
    }
  });

  // The web app mirrors its compact reload snapshot into extension session storage. This is
  // display/identity metadata only - never cookies, tokens, SDP, or key material.
  window.addEventListener(CALL_REHYDRATION_EVENT, (event) => {
    try {
      const detail = (event as CustomEvent<{ key?: unknown; snapshot?: unknown }>).detail;
      if (!detail || detail.key !== CALL_REHYDRATION_SESSION_KEY) return;
      if (detail.snapshot !== null && !asCallRehydrationIslandState(detail.snapshot)) return;
      const snapshot = detail.snapshot as { callId?: unknown } | null;
      const snapshotCallId =
        snapshot && typeof snapshot.callId === "string" ? (snapshot.callId as string) : null;
      // A terminal callId's snapshot is wiped outright instead of mirrored, so the worker's
      // persisted-state fallback can never resurrect the dead call from this tab's leftover.
      if (snapshotCallId && relayEndedIdsHydrated && relayEndedCallIds.has(snapshotCallId)) {
        void writeSessionStorage({ [CALL_REHYDRATION_SESSION_KEY]: null });
        return;
      }
      void writeSessionStorage({ [CALL_REHYDRATION_SESSION_KEY]: detail.snapshot });
    } catch {
      // Extension context may be invalidated after reload.
    }
  });

  // Call controls pressed on other sites (orb pill / top island) relay through the
  // background worker into this tab's CallProvider, without focusing the tab.
  addRuntimeMessageListener((message: unknown, _sender, sendResponse) => {
    if (
      typeof message === "object" &&
      message !== null &&
      (message as { type?: unknown }).type === EXTENSION_CALL_OWNER_MESSAGE
    ) {
      const rawCallId = (message as { callId?: unknown }).callId;
      publishExtensionCallOwner(typeof rawCallId === "string" && rawCallId.length > 0 ? rawCallId : null);
      sendResponse?.({ ok: true });
      return;
    }
    if (!isCallActionMessage(message)) return;
    // While the Payment PIN App Lock overlay is up the chat/call providers stay unmounted,
    // so a dispatch would land nowhere - tell the worker to use the /call fallback instead.
    if (document.querySelector('[data-testid="app-lock-gate"]')) {
      sendResponse?.({ handled: false, locked: true });
      return;
    }
    if (message.action === "ACCEPT" && message.micPermissionOverride === "granted") {
      try {
        window.dispatchEvent(
          new CustomEvent(CALL_ACTION_EVENT, {
            detail: { action: "ACCEPT", callId: message.callId },
          }),
        );
        sendResponse?.({ handled: true, micPermission: "granted" });
      } catch {
        // Event dispatch is best-effort.
      }
      return;
    }
    if (message.action === "ACCEPT") {
      void queryMicPermission()
        .then((micPermission) => {
          if (micPermission === "prompt" || micPermission === "denied") {
            sendResponse?.({ handled: true, needsMicPermission: true, micPermission });
            return;
          }
          try {
            window.dispatchEvent(
              new CustomEvent(CALL_ACTION_EVENT, {
                detail: { action: "ACCEPT", callId: message.callId },
              }),
            );
            sendResponse?.({ handled: true, micPermission: micPermission ?? "granted" });
          } catch {
            // Event dispatch is best-effort.
          }
        })
        .catch(() => {
          try {
            window.dispatchEvent(
              new CustomEvent(CALL_ACTION_EVENT, {
                detail: { action: "ACCEPT", callId: message.callId },
              }),
            );
            sendResponse?.({ handled: true, micPermission: "granted" });
          } catch {
            // Event dispatch is best-effort.
          }
        });
      return true;
    }
    try {
      window.dispatchEvent(
        new CustomEvent(CALL_ACTION_EVENT, {
          detail: { action: message.action, callId: message.callId },
        }),
      );
      sendResponse?.({ handled: true });
    } catch {
      // Event dispatch is best-effort.
    }
  });

  // A Fazer tab opened after the extension already answered must learn that ownership before
  // its call provider can auto-resume the same callee peer connection. Visibility changes and
  // unlock transitions repeat the query because extension storage/session ownership may have
  // been rebuilt while this tab was hidden.
  const resyncExtensionCallOwner = (): void => {
    void sendRuntimeMessage({ type: EXTENSION_CALL_OWNER_MESSAGE, query: true }).then((response) => {
      const owner = response as { callId?: unknown } | null;
      publishExtensionCallOwner(typeof owner?.callId === "string" && owner.callId.length > 0 ? owner.callId : null);
    });
  };
  resyncExtensionCallOwner();

  if (window.top !== window.self) return;

  function safeLocalStorage(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  try {
    document.documentElement.dataset.fazerExtensionSync = "1";
  } catch {
    // The marker is best-effort; mode events still carry intent detail either way.
  }

  let lastSignature = "";
  let applyingRemoteState = false;
  // The last global mode this tab adopted from - or reported to - the worker, and the epoch of
  // the newest mode intent this tab itself raised. Together they separate a real local toggle
  // (divergence worth an intent) from the worker's own broadcasts echoing back.
  let knownGlobalMode: SyncNetworkMode | null = null;
  let lastLocalModeIntentAt = 0;

  function pushUnifiedPatch(patch: FazerUnifiedStatePatch): void {
    if (!extensionContextValid()) return;
    void sendRuntimeMessage({ type: FAZER_UNIFIED_PATCH, patch });
  }

  let lastAdoptedRevision = 0;

  function applyRemoteUnifiedState(state: FazerUnifiedState): void {
    // The storage listener and the runtime broadcast deliver the same commits through two
    // unordered channels; a state older than the newest already seen is stale noise.
    if (state.revision > 0 && state.revision < lastAdoptedRevision) return;
    lastAdoptedRevision = Math.max(lastAdoptedRevision, state.revision);
    const localMode = safeLocalStorage("fazer:network_mode");
    if (shouldAdoptRemoteNetworkMode(state.networkModeUpdatedAt, state.updatedAt, lastLocalModeIntentAt)) {
      knownGlobalMode = state.networkMode;
      if (state.networkMode !== localMode) {
        applyingRemoteState = true;
        try {
          window.localStorage.setItem("fazer:network_mode", state.networkMode);
          window.dispatchEvent(new Event("fazer:network-mode-changed"));
        } catch {
          // Storage write is best-effort.
        } finally {
          applyingRemoteState = false;
        }
      }
    } else if (state.networkMode === localMode) {
      // The worker already agrees with this tab (e.g. it just accepted our intent): learn the
      // global mode so the next writeSync does not re-report it as a fresh intent.
      knownGlobalMode = state.networkMode;
    }
    try {
      window.dispatchEvent(new CustomEvent("fazer:unified-state", { detail: state }));
    } catch {
      // Event dispatch is best-effort.
    }
  }

  function writeSync(force = false): void {
    if (!extensionContextValid() || applyingRemoteState) return;
    const root = document.documentElement;
    const theme: ExtensionTheme = root.classList.contains("dark")
      ? "dark"
      : root.classList.contains("light")
        ? "light"
        : safeLocalStorage("theme") === "dark"
          ? "dark"
          : "light";
    const networkMode = safeLocalStorage("fazer:network_mode") === "testnet" ? "testnet" : "mainnet";
    const rawStoredPalette =
      networkMode === "mainnet"
        ? safeLocalStorage("fazer-palette-mainnet-v1")
        : safeLocalStorage("fazer-palette-testnet-v1") ?? safeLocalStorage("fazer-palette-v3");
    const palette: ExtensionPalette = asExtensionPalette(
      rawStoredPalette ?? document.documentElement.getAttribute("data-palette"),
      networkMode === "testnet" ? "cyan" : "base-blue",
    );
    const signedIn = Boolean(safeLocalStorage("fazer:active_user_id"));
    const userId = signedIn ? safeLocalStorage("fazer:active_user_id") : null;
    const signature = `${userId ?? ""}|${theme}|${palette}|${networkMode}`;
    if (!force && signature === lastSignature) return;
    lastSignature = signature;
    const now = Date.now();
    void writeLocalStorage({ [SYNC_KEY]: { signedIn, networkMode, theme, palette, updatedAt: now } });
    const appLock = readLocalAppLock();
    // A mode intent is attached ONLY on real divergence from the last globally-known mode. Routine
    // lifecycle pushes carry none, so they can never move the worker's mode or echo a stale value.
    // Before the first worker state arrives there is nothing to diverge from, so no intent either.
    if (knownGlobalMode === null) {
      knownGlobalMode = networkMode;
    }
    pushUnifiedPatch({
      auth: { authenticated: signedIn, userId: userId ?? null, checkedAt: now },
      ...(appLock ? { appLock: { locked: appLock.locked, updatedAt: appLock.updatedAt } } : {}),
      theme: { mode: theme, palette },
    });
  }

  // Only a genuine user toggle may move the worker's global mode, and the web app marks exactly
  // those writes with `detail.intent === true` on the mode-changed event. Hydration values,
  // broadcast propagations and worker echoes all write localStorage too - inferring intents from
  // that divergence was what turned every stale read into a system-wide mode fight.
  function reportExplicitIntent(mode: SyncNetworkMode, at: number): void {
    if (!extensionContextValid()) return;
    if (mode !== safeLocalStorage("fazer:network_mode")) return;
    if (at <= lastLocalModeIntentAt) return;
    lastLocalModeIntentAt = at;
    knownGlobalMode = mode;
    pushUnifiedPatch({ networkModeIntent: { mode, at, source: "web-tab" } });
  }

  const observer = new MutationObserver(() => writeSync());
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-palette"] });
  window.addEventListener("storage", () => writeSync());
  window.addEventListener("fazer:network-mode-changed", (event) => {
    const detail = (event as CustomEvent<{ intent?: unknown; at?: unknown }>).detail;
    const mode = safeLocalStorage("fazer:network_mode") === "testnet" ? "testnet" : "mainnet";
    if (detail?.intent === true) {
      const at = typeof detail.at === "number" && Number.isFinite(detail.at) && detail.at > 0 ? detail.at : Date.now();
      reportExplicitIntent(mode, at);
    }
    writeSync(true);
  });
  window.addEventListener("fazer:session-signed-out", () => {
    if (!extensionContextValid()) return;
    lastSignature = "";
    const now = Date.now();
    void writeSessionStorage({ [CALL_REHYDRATION_SESSION_KEY]: null });
    void sendRuntimeMessage({ type: CALL_STATE_MESSAGE, state: null });
    pushUnifiedPatch({
      auth: { authenticated: false, userId: null, handle: null, email: null, checkedAt: now },
      appLock: { locked: false, lockedAt: null, updatedAt: now },
      wallets: { mainnet: null, testnet: null },
    });
  });
  window.addEventListener("fazer:wallet-balance-updated", (event) => {
    if (chatKeyMirrorBlockedByLock(readLocalAppLock())) return;
    const detail = (event as CustomEvent<unknown>).detail as { networkMode?: unknown; snapshot?: unknown } | null;
    if (!detail || typeof detail !== "object") return;
    const mode = detail.networkMode === "testnet" ? "testnet" : detail.networkMode === "mainnet" ? "mainnet" : null;
    if (!mode || !detail.snapshot || typeof detail.snapshot !== "object") return;
    pushUnifiedPatch({ wallets: { [mode]: detail.snapshot as never } });
  });
  window.addEventListener("fazer:balance-invalidate", (event) => {
    if (!extensionContextValid()) return;
    const detail = (event as CustomEvent<unknown>).detail as { networkMode?: unknown } | null;
    const mode = detail?.networkMode === "testnet" || detail?.networkMode === "mainnet" ? detail.networkMode : undefined;
    void sendRuntimeMessage({ type: FAZER_BALANCE_INVALIDATE, networkMode: mode });
  });
  addStorageChangedListener((changes, area) => {
    if (area === "local" && UNIFIED_STATE_KEY in changes) {
      applyRemoteUnifiedState(asUnifiedState(changes[UNIFIED_STATE_KEY].newValue));
    }
  });
  addRuntimeMessageListener((message) => {
    if (
      typeof message === "object" &&
      message !== null &&
      (message as { type?: unknown }).type === FAZER_UNIFIED_STATE_BROADCAST
    ) {
      applyRemoteUnifiedState(asUnifiedState((message as { state?: unknown }).state));
    }
  });
  // Lifecycle events force a write even when the signature is unchanged: an extension reload or
  // storage wipe may have erased the worker copy while this page's in-memory signature stayed valid.
  const requestCallStateResync = (): void => {
    try {
      window.dispatchEvent(new CustomEvent("fazer:call-state-resync"));
    } catch {
      // Page event dispatch is best-effort.
    }
  };
  const resyncAfterLifecycleEvent = (): void => {
    writeSync(true);
    requestCallStateResync();
    resyncExtensionCallOwner();
  };
  window.addEventListener(OPEN_SIDE_PANEL_PAGE_EVENT, () => {
    if (!extensionContextValid()) return;
    void sendRuntimeMessage({ type: OPEN_SIDE_PANEL_MESSAGE });
  });
  window.addEventListener("fazer:session-signed-in", resyncAfterLifecycleEvent);
  window.addEventListener(APP_LOCK_EVENT, resyncAfterLifecycleEvent);
  document.addEventListener("visibilitychange", resyncAfterLifecycleEvent);
  window.addEventListener("focus", resyncAfterLifecycleEvent);
  writeSync(true);
}

connectFazerSync();
