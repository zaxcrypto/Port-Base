import {
  APP_LOCK_SYNC_KEY,
  asAppLockSyncHint,
  asFloatingPrefs,
  asSyncHint,
  FLOATING_KEY,
  isPay,
  OPEN_KEY,
  type OpenRequest,
  type PanelView,
  type Platform,
  SYNC_KEY,
} from "./messages.ts";
import {
  asOrbNotifyState,
  createBackgroundNotificationWatcher,
  createSyntheticOrbNotificationItem,
  findActiveOrbTabIds,
  hasRealOrbPeerIdentity,
  isIncomingCallNotification,
  isTestOrbNotifyTrigger,
  ORB_ACCEPT_CALL_MESSAGE,
  ORB_CALL_ENDED_MESSAGE,
  ORB_CALL_MAX_DURATION_MS,
  ORB_CALL_RING_MS,
  ORB_DECLINE_CALL_MESSAGE,
  ORB_FOCUS_BURST_DELAYS_MS,
  ORB_NOTIFY_DEBUG_KEY,
  ORB_NOTIFY_MESSAGE,
  ORB_NOTIFY_STATE_KEY,
  ORB_OPEN_MIC_PERMISSION_MESSAGE,
  ORB_OPEN_URL_MESSAGE,
  ORB_POLL_ALARM,
  ORB_POLL_NOW_MESSAGE,
  ORB_TAB_PRESENCE_CACHE_MS,
  type OrbNotificationItem,
} from "./orb-notifications.ts";
import { anyPollingRelevantTab, isFazerTabFocused } from "./orb-policy.ts";
import { ORB_CSP_FALLBACK_MESSAGE } from "./orb-lifecycle.ts";
import {
  asOrbSitesPrefs,
  ORB_OPEN_OPTIONS_MESSAGE,
  ORB_SITES_KEY,
  ORB_SITES_SYNC_MESSAGE,
  syncDynamicOrbScripts,
} from "./orb-sites.ts";
import { createXProfileService, xProfileEndpointUrl } from "./x-profile-service.ts";
import { isXProfileFetchMessage, isXProfileInvalidateMessage, X_PROFILE_INVALIDATE_MESSAGE } from "./x-profile-shared.ts";
import {
  asCallIslandState,
  asCallRehydrationIslandState,
  asEndedCallIds,
  asMicPermissionState,
  CALL_ACTION_MESSAGE,
  CALL_ENDED_SYNC_MESSAGE,
  CALL_MIC_PERMISSION_MESSAGE,
  CALL_REHYDRATION_SESSION_KEY,
  CALL_STATE_MESSAGE,
  CALL_STATE_QUERY_MESSAGE,
  ENDED_CALL_IDS_STORAGE_KEY,
  isCallActionMessage,
  mergeEndedCallIds,
  MIC_PERMISSION_STORAGE_KEY,
  micPermissionHelperSurface,
  type CallIslandState,
  type MicPermissionState,
} from "./call-sync.ts";
import {
  asExtensionCallKeyRecord,
  EXTENSION_CALL_KEY_STORAGE_KEY,
  EXTENSION_CALL_OWNER_MESSAGE,
  EXTENSION_MIC_PERMISSION_STORAGE_KEY,
  EXTENSION_OFFSCREEN_OWNER_SESSION_KEY,
} from "./offscreen-call-crypto.ts";
import {
  EXTENSION_CALL_KEY_SYNC_MESSAGE,
  OFFSCREEN_CALL_STATE_MESSAGE,
  OFFSCREEN_CLOSE_MESSAGE,
  OFFSCREEN_CONTROL_CALL_MESSAGE,
  OFFSCREEN_DEBUG_MESSAGE,
  OFFSCREEN_GET_KEY_MESSAGE,
  OFFSCREEN_START_CALL_MESSAGE,
  OFFSCREEN_WIPE_KEYS_MESSAGE,
} from "./offscreen-messages.ts";
import { createActiveCallPoller } from "./active-call-poller.ts";
import {
  ensureExtensionPushSubscription,
  EXTENSION_PUSH_ENDPOINT_KEY,
  EXTENSION_PUSH_VAPID_KEY,
  handleExtensionPushPayload,
  unsubscribeExtensionPush,
  type ExtensionPushPayload,
} from "./extension-push.ts";
import { mirrorAppLockSyncHintToServerTruth } from "./app-lock-mirror.ts";
import {
  asExtensionMode,
  canInjectContentScript,
  isFloatingOrbSupportedUrl,
  EXT_MODE_KEY,
  FLOATING_CLOSE_MESSAGE,
  FLOATING_TOGGLE_MESSAGE,
  isOpenSidePanelMessage,
  isOrbOpenPopupMessage,
  isPopupOpenedMessage,
  popupPathForMode,
  type ExtensionMode,
} from "./extension-mode.ts";
import { assertRuntimeWebOrigin, purgeLocalOriginsFromStorage } from "./origin.ts";
import {
  asUnifiedState,
  computeJitteredBackoffMs,
  computeResumeJitterMs,
  createSingleFlightCoalescer,
  defaultUnifiedState,
  FAZER_API_PROXY_REQUEST,
  FAZER_BALANCE_INVALIDATE,
  FAZER_UNIFIED_GET,
  FAZER_UNIFIED_PATCH,
  FAZER_UNIFIED_STATE_BROADCAST,
  isAllowedProxyRequest,
  isIframeHostSenderUrl,
  isWalletSnapshotFresh,
  mergeUnifiedState,
  SESSION_SWR_TTL_MS,
  shouldForceSyncOnPatch,
  shouldPauseIdlePolling,
  UNIFIED_STATE_KEY,
  WALLET_SWR_TTL_MS,
  type FazerUnifiedState,
  type FazerUnifiedStatePatch,
  type SyncNetworkMode,
  type WalletBalanceSnapshot,
} from "./sync-store.ts";

/** Website origin, injected at build time (FAZER_WEB_ORIGIN). */
declare const WEB_ORIGIN: string;
declare const IS_PRODUCTION: boolean;

const EXPECTED_WEB_ORIGIN = new URL(WEB_ORIGIN).origin;
function isWebOriginUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  try {
    return new URL(url).origin === EXPECTED_WEB_ORIGIN;
  } catch {
    return false;
  }
}

const isProd = typeof IS_PRODUCTION !== "undefined" && IS_PRODUCTION;

/**
 * Sender check for messages that drive the wallet or call surfaces: only a Fazer web tab, an
 * extension page (popup/panel/float/offscreen), or a top-level HTTP(S) content script may send
 * them. Deeply embedded or non-page senders are refused so a hostile iframe can't steer calls,
 * orb navigation, or unified state.
 */
function isTrustedControlSender(sender: chrome.runtime.MessageSender): boolean {
  if (typeof sender.tab?.url === "string" && isWebOriginUrl(sender.tab.url)) return true;
  if (typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL(""))) return true;
  return (
    sender.frameId === 0 &&
    typeof sender.tab?.url === "string" &&
    /^https?:\/\//i.test(sender.tab.url)
  );
}
const CALL_ID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function asValidCallId(value: unknown): string | null {
  return typeof value === "string" && CALL_ID_UUID_RE.test(value) ? value : null;
}

/**
 * Per-tab sliding-window rate limit for orb call-control messages. Genuine use is a handful of
 * presses per call; anything beyond a dozen control messages in ten seconds from one tab is a
 * hostile page driving the surface, so the worker stops listening to that tab's call controls.
 */
const ORB_CONTROL_WINDOW_MS = 10_000;
const ORB_CONTROL_MAX_PER_WINDOW = 12;
const orbControlHits = new Map<number, number[]>();
function orbControlRateLimited(tabId: number | null): boolean {
  if (tabId === null) return false;
  const now = Date.now();
  const hits = (orbControlHits.get(tabId) ?? []).filter((at) => now - at < ORB_CONTROL_WINDOW_MS);
  if (hits.length >= ORB_CONTROL_MAX_PER_WINDOW) {
    orbControlHits.set(tabId, hits);
    return true;
  }
  hits.push(now);
  orbControlHits.set(tabId, hits);
  return false;
}
function orbControlSenderAllowed(sender: chrome.runtime.MessageSender): boolean {
  if (!isTrustedControlSender(sender)) return false;
  const tabId = typeof sender.tab?.id === "number" ? sender.tab.id : null;
  return !orbControlRateLimited(tabId);
}

assertRuntimeWebOrigin(WEB_ORIGIN, typeof IS_PRODUCTION !== "undefined" && IS_PRODUCTION);
void purgeLocalOriginsFromStorage(chrome.storage.local, WEB_ORIGIN);
void chrome.storage.session.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => { });
void chrome.storage.local.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => { });

// Exactly one wallet surface exists at a time, owned by the extension display mode (extension-mode.ts):
// `floating` clears the action popup so the toolbar click fires onClicked and toggles the in-page
// floating sheet (side panel where content scripts cannot run), while `popup` restores popup.html and
// routes orb presses through chrome.action.openPopup. `setPopup` and `setPanelBehavior` stick across
// sessions, so the mode is re-applied on every startup; the dead open-in preference key stays dropped.
async function readExtensionMode(): Promise<ExtensionMode> {
  const stored = await chrome.storage.local.get(EXT_MODE_KEY).catch(() => ({}));
  return asExtensionMode((stored as Record<string, unknown>)[EXT_MODE_KEY]);
}

/** Asks every tab's content script to close its floating wallet sheet; tabs without one ignore it. */
async function broadcastFloatingClose(): Promise<void> {
  const tabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
  await Promise.all(
    tabs.map((tab) =>
      typeof tab.id === "number"
        ? chrome.tabs.sendMessage(tab.id, { type: FLOATING_CLOSE_MESSAGE }).catch(() => undefined)
        : undefined,
    ),
  );
}

/**
 * Applies the display mode to the toolbar action. Switching to `popup` additionally closes every
 * open floating sheet, since the popup is now the one wallet surface; the reverse direction needs
 * nothing here because an open popup closes itself when it sees the mode flip (popup.ts).
 */
async function applyExtensionMode(mode: ExtensionMode, options?: { closeFloating?: boolean }): Promise<void> {
  await chrome.action.setPopup({ popup: popupPathForMode(mode) }).catch(() => { });
  // Re-sync per-tab overrides so fazer.pro tabs stay click-through to the side panel in both modes.
  void chrome.tabs.query({}).then((tabs) => {
    for (const tab of tabs) void syncActionPopupForTab(tab.id, tab.url);
  }).catch(() => { });
  if (mode === "popup" && options?.closeFloating) void broadcastFloatingClose();
}

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
void chrome.storage.local.remove("openIn");
void readExtensionMode().then((mode) => applyExtensionMode(mode));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(EXT_MODE_KEY in changes)) return;
  void applyExtensionMode(asExtensionMode(changes[EXT_MODE_KEY].newValue), { closeFloating: true });
});

/**
 * The toolbar click in floating mode (the only mode it fires in, since popup mode keeps popup.html
 * set): toggle the in-page floating sheet on that tab, falling back to the side panel where content
 * scripts cannot run - browser-internal pages, the Web Store, or a tab whose script never injected.
 */
async function openSidePanelForWindow(windowId: number, context: string): Promise<void> {
  // Call sidePanel.open() synchronously BEFORE awaiting setOptions() so Chromium's transient
  // user-gesture requirement is never lost across an async boundary.
  const openPromise = chrome.sidePanel.open({ windowId }).catch((err) => {
    console.warn("[fazer] sidePanel.open failed", context, err);
  });
  const setOptionsPromise = chrome.sidePanel.setOptions({ enabled: true }).catch((err) => {
    console.warn("[fazer] sidePanel.setOptions failed", context, err);
  });
  await Promise.all([openPromise, setOptionsPromise]);
  // Exactly one wallet surface ever exists: a floating sheet left open beside the panel would
  // double every balance request the framed website makes, so sheets close as the panel opens.
  void broadcastFloatingClose();
}

/**
 * True when a side panel document is alive in any window. Chrome exposes no panel-open flag, but
 * `runtime.getContexts` lists live side panel documents directly (Chrome 116+, and this extension
 * already requires 120).
 */
async function hasOpenSidePanel(): Promise<boolean> {
  try {
    const runtimeWithContexts = chrome.runtime as unknown as {
      getContexts?: (filter: { contextTypes: string[] }) => Promise<{ contextType?: string }[]>;
    };
    if (typeof runtimeWithContexts.getContexts !== "function") return false;
    const contexts = await runtimeWithContexts.getContexts({ contextTypes: ["SIDE_PANEL"] });
    return contexts.some((context) => context.contextType === "SIDE_PANEL");
  } catch {
    return false;
  }
}

/**
 * Closes every open side panel with zero network activity: disabling the feature drops the panel
 * document immediately, and re-enabling it does not reopen anything. Chrome has no sidePanel.close
 * API, so this disable/enable pair is the only programmatic close - both calls are local UI state,
 * never a backend request.
 */
async function closeOpenSidePanels(): Promise<boolean> {
  if (!(await hasOpenSidePanel())) return false;
  await chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});
  await chrome.sidePanel.setOptions({ enabled: true }).catch(() => {});
  return true;
}

async function handleToolbarActionClick(tab: chrome.tabs.Tab): Promise<void> {
  if ((await readExtensionMode()) !== "floating") return;
  // The side panel wins the toggle: a click while it is open closes it and nothing else, so the
  // icon never stacks a second wallet surface on top of it (which would double every balance
  // request the framed website makes). The close itself is pure Chrome UI state - zero backend
  // requests - and the next click starts fresh.
  if (await closeOpenSidePanels()) return;
  // tab.url comes back empty without broad host access, so the restricted-page check only ever
  // skips the probe when the URL is positively known to be closed to content scripts. Anything
  // else is probed: a missing or dead listener rejects fast and lands on the same side-panel
  // fallback a restricted page would.
  if (typeof tab.id === "number" && (typeof tab.url !== "string" || canInjectContentScript(tab.url))) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: FLOATING_TOGGLE_MESSAGE });
      return;
    } catch {
      // No live content script on an otherwise normal page: same fallback as a restricted page.
    }
  }
  if (typeof tab.windowId === "number") {
    await openSidePanelForWindow(tab.windowId, "toolbar-click-fallback");
  }
}

/**
 * Per-tab action popup override: on fazer.pro the toolbar click always opens the top wallet popup
 * in BOTH modes - the site never renders the floating orb, so it is the only way to reach the
 * wallet there, and the side panel (which squeezes the page into a mobile layout) never opens.
 * Anywhere else the mode decides. setPopup accepts a tabId, so other tabs keep their behavior.
 */
async function syncActionPopupForTab(tabId: number | undefined, url: string | undefined): Promise<void> {
  if (typeof tabId !== "number") return;
  const popup = isWebOriginUrl(url) ? "popup.html" : popupPathForMode(await readExtensionMode());
  await chrome.action.setPopup({ tabId, popup }).catch(() => { });
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "loading" || changeInfo.url) {
    void syncActionPopupForTab(tabId, changeInfo.url ?? tab.url);
  }
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then((tab) => syncActionPopupForTab(tabId, tab.url)).catch(() => { });
});
void chrome.tabs.query({}).then((tabs) => {
  for (const tab of tabs) void syncActionPopupForTab(tab.id, tab.url);
}).catch(() => { });

chrome.action.onClicked.addListener((tab) => {
  // No await may precede this branch: transient user activation dies across extension-API
  // hops in the worker, so pages where the floating orb can never mount open the side panel
  // inside the click task itself. The click is the activeTab invocation grant, so a blank
  // tab.url here positively means a restricted page. openSidePanelForWindow is async, but
  // its first statement is the sidePanel.open() call, so the API invocation still lands in
  // this same task, ahead of every storage read it performs afterwards.
  if (!isFloatingOrbSupportedUrl(tab.url, WEB_ORIGIN)) {
    if (typeof tab.windowId === "number") {
      void openSidePanelForWindow(tab.windowId, "toolbar-click-unsupported-page");
    }
    return;
  }
  void handleToolbarActionClick(tab);
});

/**
 * The orb pressed in popup mode: open the toolbar popup programmatically. `chrome.action.openPopup`
 * only exists on Chrome 127+ and can still reject when the browser refuses it, so failure falls back
 * to the side panel in the pressing tab's window - the floating sheet never opens either way.
 */
async function openPopupForOrbPress(senderWindowId: number | undefined): Promise<{ ok: boolean; opened: boolean }> {
  if ((await readExtensionMode()) !== "popup") return { ok: false, opened: false };
  let opened = false;
  try {
    await chrome.action.openPopup();
    opened = true;
  } catch {
    opened = false;
  }
  if (!opened && typeof senderWindowId === "number") {
    await openSidePanelForWindow(senderWindowId, "orb-openPopup-fallback");
  }
  return { ok: true, opened };
}
//
// The Pay button on an X, Farcaster or GitHub profile: the side panel, showing that person, and each site's button
// pays only people on that site.
const PAGES = new Map<string, Platform>([
  ["https://x.com", "x"],
  ["https://farcaster.xyz", "farcaster"],
  ["https://github.com", "github"],
]);

const SAFE_PROXY_HEADER_NAMES = new Set([
  "accept",
  "content-type",
  "x-fazer-network-mode",
  "x-fazer-step-up-token",
  "if-none-match",
]);

let unifiedState: FazerUnifiedState = defaultUnifiedState();
let callPushDiscoveryUntil = 0;
const CALL_PUSH_DISCOVERY_MS = 45_000;
let syncBackoffAttempt = 0;
let syncNextAllowedAt = 0;
let hasFocusedWindow = true;
const unifiedSingleFlight = createSingleFlightCoalescer();

const unifiedReady = (async () => {
  try {
    const stored = await chrome.storage.local.get([UNIFIED_STATE_KEY, SYNC_KEY, APP_LOCK_SYNC_KEY]);
    let state = asUnifiedState(stored[UNIFIED_STATE_KEY]);
    const syncHint = stored[SYNC_KEY] ? asSyncHint(stored[SYNC_KEY]) : null;
    const lockHint = stored[APP_LOCK_SYNC_KEY] ? asAppLockSyncHint(stored[APP_LOCK_SYNC_KEY]) : null;
    if (syncHint && syncHint.updatedAt > state.updatedAt) {
      state = mergeUnifiedState(state, {
        auth: { authenticated: syncHint.signedIn },
        networkMode: syncHint.networkMode,
        theme: { mode: syncHint.theme, palette: syncHint.palette },
      }, syncHint.updatedAt);
    }
    if (lockHint && lockHint.updatedAt >= state.appLock.updatedAt) {
      state = mergeUnifiedState(state, {
        appLock: { locked: lockHint.locked, updatedAt: lockHint.updatedAt },
      }, lockHint.updatedAt);
    }
    unifiedState = state;
  } catch {
    // Keep default state if storage is unavailable.
  }
})();

async function broadcastUnifiedStateToFazerTabs(state: FazerUnifiedState): Promise<void> {
  try {
    const tabIds = await findFazerTabIds();
    await Promise.all(
      tabIds.map((tabId) =>
        chrome.tabs.sendMessage(tabId, { type: FAZER_UNIFIED_STATE_BROADCAST, state }).catch(() => undefined),
      ),
    );
  } catch {
    // Best-effort fan-out.
  }
}

async function commitUnifiedPatch(patch: FazerUnifiedStatePatch): Promise<FazerUnifiedState> {
  await unifiedReady;
  const previous = unifiedState;
  const next = mergeUnifiedState(previous, patch);
  unifiedState = next;
  const legacySync = {
    signedIn: next.auth.authenticated,
    networkMode: next.networkMode,
    theme: next.theme.mode,
    palette: next.theme.palette,
    updatedAt: next.updatedAt,
  };
  await chrome.storage.local.set({
    [UNIFIED_STATE_KEY]: next,
    [SYNC_KEY]: legacySync,
  }).catch(() => { });
  if (next.appLock.locked && !previous.appLock.locked) {
    void wipeChatKeyMaterialOnAppLock();
  }
  if (!next.auth.authenticated && previous.auth.authenticated) {
    void wipeExtensionCallSecrets();
    void unsubscribeStoredExtensionPush();
  }
  void broadcastUnifiedStateToFazerTabs(next);
  return next;
}

function normalizeSyncWallet(
  raw: unknown,
  addressFallback: string | null,
  etag: string | null,
  fetchedAt: number,
): WalletBalanceSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const w = raw as Record<string, unknown>;
  const totalUsdc = typeof w.totalUsdc === "string"
    ? w.totalUsdc
    : typeof w.balance === "string"
      ? w.balance
      : null;
  if (!totalUsdc || !/^\d+(?:\.\d{1,6})?$/.test(totalUsdc)) return null;
  const balancesRaw = typeof w.balancesByChain === "object" && w.balancesByChain !== null
    ? (w.balancesByChain as Record<string, unknown>)
    : {};
  const balancesByChain: Record<string, number> = {};
  for (const [chain, value] of Object.entries(balancesRaw)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      balancesByChain[chain] = value;
    }
  }
  if (Object.keys(balancesByChain).length === 0) {
    const parsed = Number(totalUsdc);
    balancesByChain.arc = Number.isFinite(parsed) ? parsed : 0;
  }
  return {
    balancesByChain,
    totalUsdc,
    defaultChain: typeof w.defaultChain === "string" ? w.defaultChain : "arc",
    address: typeof w.address === "string" ? w.address : addressFallback,
    fetchedAt,
    etag,
  };
}

async function syncUnifiedFromServer(
  opts: { force?: boolean; mode?: SyncNetworkMode } = {},
): Promise<FazerUnifiedState> {
  await unifiedReady;
  const targetMode: SyncNetworkMode = opts.mode ?? unifiedState.networkMode;
  const now = Date.now();
  if (!opts.force && syncBackoffAttempt > 0 && now < syncNextAllowedAt) {
    return unifiedState;
  }
  const sessionFresh =
    unifiedState.auth.checkedAt !== null && now - unifiedState.auth.checkedAt < SESSION_SWR_TTL_MS;
  const walletFresh =
    !unifiedState.auth.authenticated ||
    unifiedState.appLock.locked ||
    isWalletSnapshotFresh(unifiedState.wallets[targetMode], now, WALLET_SWR_TTL_MS);
  if (!opts.force && sessionFresh && walletFresh) {
    return unifiedState;
  }

  return unifiedSingleFlight.run(`ext-sync:${targetMode}`, async () => {
    const reqHeaders: Record<string, string> = {
      accept: "application/json",
    };
    if (opts.mode) {
      reqHeaders["x-fazer-network-mode"] = opts.mode;
    }
    if (!opts.force && unifiedState.etag && targetMode === unifiedState.networkMode) {
      reqHeaders["if-none-match"] = unifiedState.etag;
    }
    try {
      const res = await globalThis.fetch(`${WEB_ORIGIN}/api/extension/sync`, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        headers: reqHeaders,
      });
      const fetchedAt = Date.now();
      if (res.status === 304) {
        syncBackoffAttempt = 0;
        syncNextAllowedAt = 0;
        const currentWallet = unifiedState.wallets[targetMode];
        return commitUnifiedPatch({
          auth: { checkedAt: fetchedAt },
          ...(currentWallet
            ? { wallets: { [targetMode]: { ...currentWallet, fetchedAt } } }
            : {}),
        });
      }
      if (res.status === 429 || res.status >= 500) {
        syncBackoffAttempt += 1;
        syncNextAllowedAt = Date.now() + computeJitteredBackoffMs(2_000, syncBackoffAttempt, 60_000);
        return unifiedState;
      }
      if (!res.ok) {
        return unifiedState;
      }
      syncBackoffAttempt = 0;
      syncNextAllowedAt = 0;
      const body = (await res.json().catch(() => null)) as {
        auth?: { authenticated?: boolean; userId?: string | null; handle?: string | null; email?: string | null };
        appLock?: { locked?: boolean };
        networkMode?: SyncNetworkMode;
        wallet?: unknown;
        vapidPublicKey?: string | null;
      } | null;
      if (!body || typeof body !== "object") return unifiedState;
      const resolvedMode: SyncNetworkMode =
        body.networkMode === "testnet" || body.networkMode === "mainnet" ? body.networkMode : targetMode;
      const responseEtag = res.headers.get("etag");
      const snapshot = body.auth?.authenticated
        ? normalizeSyncWallet(body.wallet, null, responseEtag, fetchedAt)
        : null;
      const nextAppLockLocked = body.appLock?.locked;
      if (typeof nextAppLockLocked === "boolean") {
        // The server answer is lock authority: an unarmed account always reads unlocked here, so
        // converging the page-relay hint is what stops a stale locked write from re-entering fresh
        // partitions after the feature is switched off. The mirror self-limits writes to divergence.
        void mirrorAppLockSyncHintToServerTruth(chrome.storage.local, nextAppLockLocked, fetchedAt);
      }
      const synced = await commitUnifiedPatch({
        auth: {
          authenticated: body.auth?.authenticated === true,
          userId: body.auth?.userId ?? null,
          handle: body.auth?.handle ?? null,
          email: body.auth?.email ?? null,
          checkedAt: fetchedAt,
        },
        ...(typeof nextAppLockLocked === "boolean"
          ? { appLock: { locked: nextAppLockLocked, updatedAt: fetchedAt } }
          : {}),
        networkMode: resolvedMode,
        ...(snapshot ? { wallets: { [resolvedMode]: snapshot } } : {}),
        etag: responseEtag,
      });
      if (synced.auth.authenticated && !synced.appLock.locked && typeof body.vapidPublicKey === "string") {
        void ensureStoredExtensionPush(body.vapidPublicKey);
      } else if (body.vapidPublicKey === null) {
        void saveStoredPushVapidKey(null);
      }
      if (!synced.auth.authenticated) {
        void unsubscribeStoredExtensionPush();
      }
      return synced;
    } catch {
      syncBackoffAttempt += 1;
      syncNextAllowedAt = Date.now() + computeJitteredBackoffMs(2_000, syncBackoffAttempt, 60_000);
      return unifiedState;
    }
  });
}

async function handleProxyRequest(message: {
  method?: unknown;
  path?: unknown;
  headers?: unknown;
  body?: unknown;
}): Promise<{ ok: boolean; status: number; data: unknown; etag: string | null }> {
  await unifiedReady;
  const method = typeof message.method === "string" ? message.method.toUpperCase() : "GET";
  const path = typeof message.path === "string" ? message.path : "";
  if (!isAllowedProxyRequest(method, path)) {
    return {
      ok: false,
      status: 403,
      data: { error: { code: "FORBIDDEN", message: "Disallowed proxy route" } },
      etag: null,
    };
  }
  const safeHeaders: Record<string, string> = { accept: "application/json" };
  if (typeof message.headers === "object" && message.headers !== null) {
    for (const [k, v] of Object.entries(message.headers as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (SAFE_PROXY_HEADER_NAMES.has(lower) && typeof v === "string") {
        safeHeaders[lower] = v;
      }
    }
  }
  const mode: SyncNetworkMode =
    safeHeaders["x-fazer-network-mode"] === "testnet"
      ? "testnet"
      : safeHeaders["x-fazer-network-mode"] === "mainnet"
        ? "mainnet"
        : unifiedState.networkMode;
  safeHeaders["x-fazer-network-mode"] = mode;

  const url = new URL(path, WEB_ORIGIN).toString();
  const body = method !== "GET" && method !== "HEAD" && typeof message.body === "string" ? message.body : undefined;
  if (body && !safeHeaders["content-type"]) {
    safeHeaders["content-type"] = "application/json";
  }

  const execute = async () => {
    try {
      const res = await globalThis.fetch(url, {
        method,
        credentials: "include",
        cache: "no-store",
        headers: safeHeaders,
        ...(body !== undefined ? { body } : {}),
      });
      const etag = res.headers.get("etag");
      if (res.status === 304) {
        return { ok: true, status: 304, data: null, etag };
      }
      const data = await res.json().catch(() => null);
      const pathname = path.split("?")[0] ?? "";
      if (res.ok && method === "POST" && pathname === "/api/security/app-lock/verify") {
        const now = Date.now();
        void commitUnifiedPatch({ appLock: { locked: false, lockedAt: null, updatedAt: now } });
        // Twin-sync hint: any other surface reading APP_LOCK_SYNC_KEY sees the unlock too. The
        // shape must carry lastActiveAt or asAppLockSyncHint rejects it before it can propagate.
        void chrome.storage.local.set({ [APP_LOCK_SYNC_KEY]: { locked: false, lastActiveAt: now, updatedAt: now } }).catch(() => { });
      }
      if (res.ok && method === "POST" && pathname === "/api/security/app-lock/lock") {
        const now = Date.now();
        void commitUnifiedPatch({ appLock: { locked: true, lockedAt: now, updatedAt: now } });
        void chrome.storage.local.set({ [APP_LOCK_SYNC_KEY]: { locked: true, lastActiveAt: now, updatedAt: now } }).catch(() => { });
      }
      if (
        res.ok &&
        method === "GET" &&
        pathname === "/api/security/app-lock/status" &&
        data &&
        typeof data === "object" &&
        typeof (data as { locked?: unknown }).locked === "boolean" &&
        (data as { locked: boolean }).locked !== unifiedState.appLock.locked
      ) {
        const locked = (data as { locked: boolean }).locked;
        const statusAt = Date.now();
        void commitUnifiedPatch({ appLock: { locked, lockedAt: locked ? statusAt : null, updatedAt: statusAt } });
        // The status answer is the same server authority the sync answer is, reported through the
        // frame's own poll: keep the page-relay hint converged with it either way.
        void mirrorAppLockSyncHintToServerTruth(chrome.storage.local, locked, statusAt);
      }
      if (res.ok && method === "GET" && path.split("?")[0] === "/api/wallet" && data && typeof data === "object") {
        const snap = normalizeSyncWallet((data as { wallet?: unknown }).wallet, null, etag, Date.now());
        if (snap) {
          // The snapshot lands under the requested mode's key only: a wallet READ must never
          // move the global mode - that is what fed the mainnet<->testnet ping-pong.
          void commitUnifiedPatch({ auth: { authenticated: true }, wallets: { [mode]: snap } });
        }
      }
      if (res.ok && method === "POST" && /^\/api\/verify\/intents\/[^/]+\/execute$/.test(path.split("?")[0] ?? "")) {
        void commitUnifiedPatch({ wallets: { [mode]: null }, etag: null }).then(() =>
          syncUnifiedFromServer({ force: true, mode }),
        );
      }
      // Any settled money event that can change a public X profile's pending list also drops its
      // cached answer and pings open X tabs - the widget repaints instead of sitting on the TTL.
      if (
        res.ok &&
        method === "POST" &&
        (/^\/api\/verify\/intents\/[^/]+\/execute$/.test(pathname) ||
          pathname === "/api/claim/linked" ||
          pathname === "/api/refunds/claim" ||
          /^\/api\/payments\/[^/]+\/refund$/.test(pathname))
      ) {
        void invalidateXProfileAndNotify(mode);
      }
      return { ok: res.ok, status: res.status, data, etag };
    } catch {
      return {
        ok: false,
        status: 503,
        data: { error: { code: "SERVICE_UNAVAILABLE", message: "Could not reach Fazer right now." } },
        etag: null,
      };
    }
  };

  return method === "GET"
    ? unifiedSingleFlight.run(`proxy:GET:${mode}:${path}:${safeHeaders["if-none-match"] ?? ""}`, execute)
    : execute();
}

async function findMountableActiveTabId(): Promise<number | null> {
  const tabIds = await findActiveOrbTabIds((query) => chrome.tabs.query(query), WEB_ORIGIN);
  return tabIds[0] ?? null;
}

async function sendOrbNotifyToTab(tabId: number, items: OrbNotificationItem[]): Promise<boolean> {
  try {
    const response: unknown = await chrome.tabs.sendMessage(tabId, { type: ORB_NOTIFY_MESSAGE, items });
    void chrome.runtime.lastError;
    return Boolean(
      response &&
      typeof response === "object" &&
      (response as { displayed?: unknown }).displayed === true,
    );
  } catch {
    // Tab has no content script (e.g. still loading or non-page frame).
    return false;
  }
}

/**
 * The floating-button setting, cached from local storage: while the orb is off the worker never
 * messages content scripts for orb delivery - every notification falls back to the OS instead.
 * null until first read; storage.onChanged keeps it fresh.
 */
let orbHidden: boolean | null = null;

async function isOrbHidden(): Promise<boolean> {
  if (orbHidden === null) {
    const stored = (await chrome.storage.local.get(FLOATING_KEY).catch(() => ({}))) as Record<string, unknown>;
    orbHidden = asFloatingPrefs(stored[FLOATING_KEY]).hidden === true;
  }
  return orbHidden;
}

async function deliverOrbCallStateToTab(tabId: number, state: CallIslandState): Promise<boolean> {
  try {
    const response: unknown = await chrome.tabs.sendMessage(tabId, { type: CALL_STATE_MESSAGE, state });
    void chrome.runtime.lastError;
    return Boolean(
      response &&
      typeof response === "object" &&
      (response as { rendered?: unknown }).rendered === true,
    );
  } catch {
    return false;
  }
}

async function deliverOrbItems(
  preferredTabId: number | null,
  items: OrbNotificationItem[],
): Promise<{ ok: boolean; tabId: number | null }> {
  // The orb is off everywhere: delivery to any content script would find nothing attached.
  if (await isOrbHidden()) return { ok: false, tabId: null };
  const candidates = await findActiveOrbTabIds((query) => chrome.tabs.query(query), WEB_ORIGIN);
  const ordered =
    preferredTabId !== null
      ? [preferredTabId, ...candidates.filter((id) => id !== preferredTabId)]
      : candidates;

  // Promote incoming calls into the single unified live-call pill state immediately so the
  // orb never flashes a notification-style card and then jumps layout when the call sync lands.
  const hasIncomingCall = items.some((item) => isIncomingCallNotification(item));
  let promotedCallState: CallIslandState | null = null;
  let remainingItems = items;
  if (hasIncomingCall) {
    await Promise.all([endedCallIdsReady, initialCallStateReady]);
    remainingItems = [];
    for (const item of items) {
      if (!isIncomingCallNotification(item)) {
        remainingItems.push(item);
        continue;
      }
      const callId = asValidCallId(item.callId);
      if (!callId) {
        remainingItems.push(item);
        continue;
      }
      if (isCallIdEnded(callId)) continue;
      const peerHandle = item.handle?.trim() || "";
      const peerName = peerHandle || item.title.trim() || "Fazer user";
      if (!activeCallState && hasRealOrbPeerIdentity(peerHandle, peerName)) {
        const parsedRing = item.createdAt ? Date.parse(item.createdAt) : Number.NaN;
        const seedState: CallIslandState = {
          callId,
          phase: "incoming",
          peerName,
          peerHandle,
          peerAvatar: item.avatar ?? null,
          startedAtMs: null,
          ringStartedAtMs: Number.isFinite(parsedRing) ? parsedRing : Date.now(),
          muted: false,
        };
        await applyPublishedCallState(seedState, null);
      }
      if (activeCallState?.callId === callId) {
        promotedCallState = activeCallState;
        continue;
      }
      remainingItems.push(item);
    }
  }

  let notifyDeliveredTabId: number | null = null;
  if (remainingItems.length > 0) {
    for (const candidateId of ordered) {
      if (await sendOrbNotifyToTab(candidateId, remainingItems)) {
        notifyDeliveredTabId = candidateId;
        break;
      }
    }
  }

  let callDeliveredTabId: number | null = null;
  if (promotedCallState) {
    for (const candidateId of ordered) {
      if (await deliverOrbCallStateToTab(candidateId, promotedCallState)) {
        callDeliveredTabId = candidateId;
        break;
      }
    }
  }

  if (remainingItems.length === 0 && promotedCallState) {
    return callDeliveredTabId !== null
      ? { ok: true, tabId: callDeliveredTabId }
      : { ok: false, tabId: ordered[0] ?? null };
  }
  if (notifyDeliveredTabId !== null) {
    return { ok: true, tabId: notifyDeliveredTabId };
  }
  if (callDeliveredTabId !== null) {
    return { ok: true, tabId: callDeliveredTabId };
  }
  return { ok: false, tabId: ordered[0] ?? null };
}

interface ExtensionPushEvent extends Event {
  data?: { json(): unknown };
  waitUntil(promise: Promise<unknown>): void;
}

interface ExtensionNotificationClickEvent extends Event {
  notification: Notification;
  action: string;
  waitUntil(promise: Promise<unknown>): void;
}

type ExtensionWorkerRegistration = {
  pushManager?: PushManager;
  showNotification?: (title: string, options?: NotificationOptions) => Promise<void>;
  getNotifications?: (options?: { tag?: string }) => Promise<Notification[]>;
};

function extensionWorkerRegistration(): ExtensionWorkerRegistration | null {
  return (globalThis as { registration?: ExtensionWorkerRegistration }).registration ?? null;
}

async function saveStoredPushEndpoint(endpoint: string | null): Promise<void> {
  if (endpoint) {
    await chrome.storage.local.set({ [EXTENSION_PUSH_ENDPOINT_KEY]: endpoint }).catch(() => { });
    return;
  }
  await chrome.storage.local.remove(EXTENSION_PUSH_ENDPOINT_KEY).catch(() => { });
}

async function saveStoredPushVapidKey(vapidPublicKey: string | null): Promise<void> {
  if (vapidPublicKey) {
    await chrome.storage.local.set({ [EXTENSION_PUSH_VAPID_KEY]: vapidPublicKey }).catch(() => { });
    return;
  }
  await chrome.storage.local.remove(EXTENSION_PUSH_VAPID_KEY).catch(() => { });
}

async function ensureStoredExtensionPush(vapidPublicKey?: string | null): Promise<void> {
  const registration = extensionWorkerRegistration();
  if (typeof vapidPublicKey === "string" && vapidPublicKey.trim()) {
    await saveStoredPushVapidKey(vapidPublicKey.trim());
  } else if (vapidPublicKey === null) {
    await saveStoredPushVapidKey(null);
  }
  const stored = await chrome.storage.local.get([EXTENSION_PUSH_ENDPOINT_KEY, EXTENSION_PUSH_VAPID_KEY]).catch(() => null);
  const storedEndpoint = stored?.[EXTENSION_PUSH_ENDPOINT_KEY];
  const storedVapidKey = typeof vapidPublicKey === "string" && vapidPublicKey.trim()
    ? vapidPublicKey.trim()
    : typeof stored?.[EXTENSION_PUSH_VAPID_KEY] === "string"
      ? stored[EXTENSION_PUSH_VAPID_KEY]
      : null;
  if (!storedVapidKey) return;
  await ensureExtensionPushSubscription({
    pushManager: registration?.pushManager ?? null,
    vapidPublicKey: storedVapidKey,
    apiOrigin: WEB_ORIGIN,
    fetchImpl: globalThis.fetch.bind(globalThis),
    storedEndpoint: typeof storedEndpoint === "string" ? storedEndpoint : null,
    saveStoredEndpoint: saveStoredPushEndpoint,
  });
}

function ensureStoredExtensionPushWhenUnlocked(): void {
  if (!unifiedState.auth.authenticated || unifiedState.appLock.locked) return;
  void ensureStoredExtensionPush();
}

async function unsubscribeStoredExtensionPush(): Promise<void> {
  const registration = extensionWorkerRegistration();
  await unsubscribeExtensionPush({
    pushManager: registration?.pushManager ?? null,
    apiOrigin: WEB_ORIGIN,
    fetchImpl: globalThis.fetch.bind(globalThis),
    clearStoredEndpoint: () => saveStoredPushEndpoint(null),
  });
}

function orbItemFromPushPayload(payload: ExtensionPushPayload): OrbNotificationItem {
  const category = payload.category ?? (payload.kind === "notification" ? "message" : "call");
  const fallbackId = payload.notificationId ?? payload.callId ?? `push-${Date.now()}`;
  return {
    id: fallbackId,
    type: category,
    category,
    title: payload.title || "Fazer",
    body: payload.body || "",
    summary: payload.body || payload.title || "Fazer notification",
    createdAt: payload.createdAt ?? new Date().toISOString(),
    url: payload.url ?? "/notifications",
    ...(payload.callerHandle ? { handle: payload.callerHandle } : {}),
    ...(payload.callId ? { callId: payload.callId } : {}),
  };
}

async function showPushFallbackNotification(payload: ExtensionPushPayload): Promise<boolean> {
  const registration = extensionWorkerRegistration();
  if (!registration?.showNotification) return false;
  const deterministicCallTag = payload.kind === "call" && payload.callId ? `fazer-call-${payload.callId}` : null;
  const options = {
    body: payload.body || "",
    icon: chrome.runtime.getURL("icons/icon-128.png"),
    tag: deterministicCallTag || payload.tag || `fazer-extension-${Date.now()}`,
    renotify: Boolean(payload.renotify),
    requireInteraction: Boolean(payload.requireInteraction || payload.kind === "call"),
    data: { ...payload },
    ...(Array.isArray(payload.actions) && payload.actions.length > 0 ? { actions: payload.actions } : {}),
  } as NotificationOptions;
  try {
    await registration.showNotification(payload.title || "Fazer", options);
    return true;
  } catch {
    return false;
  }
}

async function closePushCallNotifications(callId: string | null, legacyTag?: string): Promise<void> {
  const registration = extensionWorkerRegistration();
  if (!registration?.getNotifications) return;
  const closed = new Set<Notification>();
  if (callId) {
    const byTag = await registration.getNotifications({ tag: `fazer-call-${callId}` }).catch(() => []);
    for (const notification of byTag) {
      notification.close();
      closed.add(notification);
    }
  }
  if (legacyTag) {
    const byLegacyTag = await registration.getNotifications({ tag: legacyTag }).catch(() => []);
    for (const notification of byLegacyTag) {
      if (closed.has(notification)) continue;
      notification.close();
      closed.add(notification);
    }
  }
  const all = await registration.getNotifications().catch(() => []);
  for (const notification of all) {
    if (closed.has(notification)) continue;
    const data = notification.data as { callId?: unknown } | undefined;
    if (callId && data?.callId === callId) notification.close();
  }
}

async function deliverPushPayloadToOrb(payload: ExtensionPushPayload): Promise<boolean> {
  const delivered = await deliverOrbItems(null, [orbItemFromPushPayload(payload)]).catch(() => ({ ok: false, tabId: null }));
  return delivered.ok;
}

async function handleIncomingCallPush(payload: ExtensionPushPayload): Promise<void> {
  callPushDiscoveryUntil = Date.now() + CALL_PUSH_DISCOVERY_MS;
  activeCallPoller.resetBackoff();
  void activeCallPoller.poll();
  void orbWatcher.resetBackoff().then(() => orbWatcher.poll({ force: true }));
  kickPollLoop();
  await Promise.all([endedCallIdsReady, initialCallStateReady]);
  const callId = asValidCallId(payload.callId);
  if (callId && isCallIdEnded(callId)) return;
  if (callId && !activeCallState) {
    const peerHandle = payload.callerHandle?.trim() || "";
    const peerName = peerHandle || payload.title?.trim() || "Fazer user";
    if (hasRealOrbPeerIdentity(peerHandle, peerName)) {
      const parsedRing = payload.createdAt ? Date.parse(payload.createdAt) : Number.NaN;
      await applyPublishedCallState(
        {
          callId,
          phase: "incoming",
          peerName,
          peerHandle,
          peerAvatar: null,
          startedAtMs: null,
          ringStartedAtMs: Number.isFinite(parsedRing) ? parsedRing : Date.now(),
          muted: false,
        },
        null,
      );
    }
  }
  const delivered = await deliverPushPayloadToOrb(payload);
  if (!delivered) await showPushFallbackNotification(payload);
}

/** True when the focused window's active tab is fazer.pro: its live UI already shows the event. */
async function hasFocusedFazerTab(): Promise<boolean> {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => [] as chrome.tabs.Tab[]);
  return isFazerTabFocused(tabs, WEB_ORIGIN);
}

async function handleNotificationPush(payload: ExtensionPushPayload): Promise<void> {
  void orbWatcher.poll({ force: true });
  // A focused fazer.pro tab renders notifications live in the page - an orb pill or OS toast on
  // top of it would just be the same alert twice. Calls are never suppressed (handled upstream).
  if (payload.kind !== "call" && (await hasFocusedFazerTab())) return;
  const delivered = await deliverPushPayloadToOrb(payload);
  if (!delivered) await showPushFallbackNotification(payload);
}

async function handleCallEndedPush(payload: ExtensionPushPayload): Promise<void> {
  callPushDiscoveryUntil = 0;
  await closePushCallNotifications(payload.callId ?? null, payload.tag);
  if (payload.callId) await markCallsEnded([payload.callId]);
  if (!payload.callId && activeCallState) clearActiveCallStateEverywhere();
  await sendCallEndedToOrbTabs(payload.callId ?? null);
}

self.addEventListener("push", (event) => {
  const pushEvent = event as ExtensionPushEvent;
  const pushData = pushEvent.data;
  if (!pushData) return;
  pushEvent.waitUntil((async () => {
    let payload: ExtensionPushPayload;
    try {
      payload = pushData.json() as ExtensionPushPayload;
    } catch {
      return;
    }
    await unifiedReady;
    if (!unifiedState.auth.authenticated || unifiedState.appLock.locked) return;
    await handleExtensionPushPayload(payload, {
      onIncomingCallWake: handleIncomingCallPush,
      onCallEnded: handleCallEndedPush,
      onNotificationWake: handleNotificationPush,
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  const clickEvent = event as ExtensionNotificationClickEvent;
  const payload = (clickEvent.notification.data ?? {}) as ExtensionPushPayload;
  clickEvent.notification.close();
  clickEvent.waitUntil((async () => {
    if (clickEvent.action === "decline" && payload.callId && /^[0-9a-f-]{36}$/i.test(payload.callId)) {
      await globalThis.fetch(`${WEB_ORIGIN}/api/chat/calls/${payload.callId}/decline`, {
        method: "POST",
        credentials: "include",
      }).catch(() => undefined);
      return;
    }
    const target = payload.url || "/chat";
    let url: URL;
    try {
      const candidate = new URL(target, WEB_ORIGIN);
      url = candidate.origin === WEB_ORIGIN ? candidate : new URL("/notifications", WEB_ORIGIN);
    } catch {
      url = new URL("/notifications", WEB_ORIGIN);
    }
    if (payload.kind === "call" && payload.callId) {
      url.pathname = "/call";
      url.searchParams.set("callId", payload.callId);
      if (clickEvent.action === "accept") {
        url.searchParams.set("callAction", "accept");
        url.searchParams.set("answerCall", payload.callId);
      }
    }
    await chrome.tabs.create({ url: url.toString() }).catch(() => undefined);
  })());
});

async function triggerTestOrbNotify(summary?: string): Promise<{ ok: boolean; tabId: number | null }> {
  const item = createSyntheticOrbNotificationItem(summary, WEB_ORIGIN);
  return deliverOrbItems(null, [item]);
}

if (!isProd) {
  (globalThis as Record<string, unknown>).__fazerTestOrbNotify = triggerTestOrbNotify;
}

/**
 * The live voice call mirrored from the single media owner (a Fazer tab running CallProvider or
 * the extension offscreen document). Rebroadcast to every orb tab so the call island keeps a live timer and
 * working Mute / End Call buttons while the user browses other websites.
 */
let activeCallState: CallIslandState | null = null;
let activeCallRingStartedAt: number | null = null;
let callOwnerTabId: number | null = null;
let lastKnownMicPermission: MicPermissionState | null = null;
let lastKnownExtensionMicPermission: MicPermissionState | null = null;
let activeMicPopupWindowId: number | null = null;
let activeMicPermissionTabId: number | null = null;
let activeWebMicPopupWindowId: number | null = null;
let activeWebMicPermissionTabId: number | null = null;
interface PendingMicAccept {
  callId: string;
  optimistic: { handle?: string | null; avatar?: string | null; ringStartedAtMs?: number | null };
}
let pendingMicAccept: PendingMicAccept | null = null;
/** The single extension-owned callee connection, reserved before offscreen media starts. */
let offscreenOwnedCallId: string | null = null;
let offscreenDocumentKnownOpen = false;
let lastOffscreenTerminalReason: string | null = null;
let lastOffscreenStartFailure: string | null = null;
/** Any live publisher/update during startup wins over a storage snapshot read already in flight. */
let callStateTouchedSinceWorkerStart = false;

/**
 * The worker's in-memory view of the persistent ended-call blocklist. The durable copy lives in
 * chrome.storage.local under the exact key the web app writes through the fazer-sync bridge, so
 * web terminal transitions, worker-observed terminal poll transitions, orb declines and ring
 * TTL expiries all land in one shared ledger that validation paths consult before rehydrating,
 * persisting, or broadcasting any call state.
 */
const endedCallIds = new Set<string>();
const endedCallIdsReady: Promise<void> = chrome.storage.local
  .get(ENDED_CALL_IDS_STORAGE_KEY)
  .then((stored) => {
    for (const id of asEndedCallIds(stored[ENDED_CALL_IDS_STORAGE_KEY])) endedCallIds.add(id);
  })
  .catch(() => { });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(ENDED_CALL_IDS_STORAGE_KEY in changes)) return;
  for (const id of asEndedCallIds(changes[ENDED_CALL_IDS_STORAGE_KEY].newValue)) endedCallIds.add(id);
});

function isCallIdEnded(callId: string | null | undefined): boolean {
  return typeof callId === "string" && callId.length > 0 && endedCallIds.has(callId);
}

/** Deletes every persisted snapshot artifact for a terminal call in extension storage. */
async function scrubPersistedCallArtifacts(callIds: readonly string[]): Promise<void> {
  if (callIds.length === 0) return;
  const stored = await chrome.storage.session
    .get([ACTIVE_CALL_SESSION_KEY, CALL_REHYDRATION_SESSION_KEY])
    .catch(() => null);
  if (!stored) return;
  const writes: Record<string, unknown> = {};
  const island = stored[ACTIVE_CALL_SESSION_KEY] as { state?: unknown } | undefined;
  const islandCallId =
    typeof island?.state === "object" && island.state !== null
      ? (island.state as { callId?: unknown }).callId
      : null;
  if (typeof islandCallId === "string" && callIds.includes(islandCallId)) {
    // Keep the tombstone record shape but with a null state, so a same-call fallback can never win.
    writes[ACTIVE_CALL_SESSION_KEY] = { state: null, ownerTabId: null, ringStartedAt: null, updatedAt: Date.now() };
  }
  const mirror = stored[CALL_REHYDRATION_SESSION_KEY] as { callId?: unknown } | undefined;
  if (mirror && typeof mirror.callId === "string" && callIds.includes(mirror.callId)) {
    writes[CALL_REHYDRATION_SESSION_KEY] = null;
  }
  if (Object.keys(writes).length > 0) {
    await chrome.storage.session.set(writes).catch(() => { });
  }
}

/**
 * Merges terminal call ids into the durable ledger, then enforces the blocklist right away:
 * any live or persisted orb state for those calls is scrubbed and every orb tab is told to drop
 * the matching pill, so a dead call can never resurrect even minutes after it ended.
 */
async function markCallsEnded(callIds: readonly string[]): Promise<void> {
  const clean = callIds.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 120);
  if (clean.length === 0) return;
  const fresh = clean.filter((id) => !endedCallIds.has(id));
  for (const id of clean) endedCallIds.add(id);
  if (fresh.length > 0) {
    const stored = await chrome.storage.local.get(ENDED_CALL_IDS_STORAGE_KEY).catch(() => null);
    const existing = asEndedCallIds(stored?.[ENDED_CALL_IDS_STORAGE_KEY]);
    const merged = mergeEndedCallIds(existing, clean);
    await chrome.storage.local.set({ [ENDED_CALL_IDS_STORAGE_KEY]: merged }).catch(() => { });
  }
  const affectedLiveCallId = activeCallState && isCallIdEnded(activeCallState.callId) ? activeCallState.callId : null;
  if (pendingMicAccept && isCallIdEnded(pendingMicAccept.callId)) await clearPendingMicAccept();
  void scrubPersistedCallArtifacts(clean);
  if (affectedLiveCallId) {
    clearActiveCallStateEverywhere();
    void sendCallEndedToOrbTabs(affectedLiveCallId);
    return;
  }
  // Even with no live worker state, orb tabs may still carry stale pill DOM for these ids.
  for (const callId of clean) {
    void sendCallEndedToOrbTabs(callId);
  }
}

void chrome.storage.local
  .get([MIC_PERMISSION_STORAGE_KEY, EXTENSION_MIC_PERMISSION_STORAGE_KEY])
  .then((stored) => {
    lastKnownMicPermission = asMicPermissionState(stored[MIC_PERMISSION_STORAGE_KEY]);
    lastKnownExtensionMicPermission = asMicPermissionState(stored[EXTENSION_MIC_PERMISSION_STORAGE_KEY]);
  })
  .catch(() => { });

const ACTIVE_CALL_SESSION_KEY = "fazerActiveCallIsland";
const PENDING_MIC_ACCEPT_SESSION_KEY = "fazer.pendingMicAccept.v1";
let pendingMicAcceptStorageQueue: Promise<void> = Promise.resolve();

function asPendingMicAcceptRecord(value: unknown):
  | (PendingMicAccept & { popupWindowId: number | null; tabId: number | null; updatedAt: number })
  | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  if (typeof input.callId !== "string" || input.callId.length === 0 || input.callId.length > 120) return null;
  const rawOptimistic = typeof input.optimistic === "object" && input.optimistic !== null ? input.optimistic as Record<string, unknown> : {};
  return {
    callId: input.callId,
    optimistic: {
      handle: typeof rawOptimistic.handle === "string" && rawOptimistic.handle.length > 0 ? rawOptimistic.handle : null,
      avatar: typeof rawOptimistic.avatar === "string" && rawOptimistic.avatar.length > 0 ? rawOptimistic.avatar : null,
      ringStartedAtMs:
        typeof rawOptimistic.ringStartedAtMs === "number" && Number.isFinite(rawOptimistic.ringStartedAtMs)
          ? rawOptimistic.ringStartedAtMs
          : null,
    },
    popupWindowId: typeof input.popupWindowId === "number" ? input.popupWindowId : null,
    tabId: typeof input.tabId === "number" ? input.tabId : null,
    updatedAt: typeof input.updatedAt === "number" && Number.isFinite(input.updatedAt) ? input.updatedAt : 0,
  };
}

/**
 * Persists the accept that is waiting on the visible microphone helper. MV3 workers can be
 * suspended while that popup or tab is open; without this session record both the grant resume
 * and the premature-close ring restoration would be lost across the restart. Writes are serialized
 * so an older set cannot land after a newer remove.
 */
function persistPendingMicAccept(): Promise<void> {
  pendingMicAcceptStorageQueue = pendingMicAcceptStorageQueue
    .then(async () => {
      if (!pendingMicAccept) {
        await chrome.storage.session.remove(PENDING_MIC_ACCEPT_SESSION_KEY).catch(() => { });
        return;
      }
      await chrome.storage.session
        .set({
          [PENDING_MIC_ACCEPT_SESSION_KEY]: {
            ...pendingMicAccept,
            popupWindowId: activeMicPopupWindowId,
            tabId: activeMicPermissionTabId,
            updatedAt: Date.now(),
          },
        })
        .catch(() => { });
    })
    .catch(() => { });
  return pendingMicAcceptStorageQueue;
}

async function setPendingMicAccept(value: PendingMicAccept): Promise<void> {
  pendingMicAccept = value;
  await persistPendingMicAccept();
}

async function clearPendingMicAccept(): Promise<void> {
  pendingMicAccept = null;
  await persistPendingMicAccept();
}

function updatePendingMicAcceptSurface(): void {
  if (pendingMicAccept) void persistPendingMicAccept();
}

async function restorePendingMicAcceptRing(callId: string): Promise<void> {
  if (activeCallState && activeCallState.callId !== callId) return;
  let state = activeCallState?.callId === callId ? activeCallState : null;
  if (!state) {
    const persisted = await readPersistedCallState().catch(() => null);
    state = persisted?.state?.callId === callId ? persisted.state : null;
  }
  if (!state || (state.phase !== "connecting" && state.phase !== "encrypting")) return;
  const restoredRingStartedAtMs =
    typeof state.ringStartedAtMs === "number" && Number.isFinite(state.ringStartedAtMs)
      ? state.ringStartedAtMs
      : activeCallRingStartedAt;
  activeCallState = {
    ...state,
    phase: "incoming",
    startedAtMs: null,
    muted: false,
    ...(restoredRingStartedAtMs !== null ? { ringStartedAtMs: restoredRingStartedAtMs } : {}),
  };
  activeCallRingStartedAt = restoredRingStartedAtMs;
  persistActiveCallState();
  void broadcastCallState(activeCallState);
}

async function rehydratePendingMicAccept(): Promise<void> {
  const stored = await chrome.storage.session.get(PENDING_MIC_ACCEPT_SESSION_KEY).catch(() => null);
  const record = asPendingMicAcceptRecord(stored?.[PENDING_MIC_ACCEPT_SESSION_KEY]);
  if (!record) return;
  pendingMicAccept = { callId: record.callId, optimistic: record.optimistic };
  activeMicPopupWindowId = record.popupWindowId;
  activeMicPermissionTabId = record.tabId;

  let helperOpen = false;
  if (activeMicPopupWindowId !== null) {
    const popup = await chrome.windows.get(activeMicPopupWindowId).catch(() => null);
    helperOpen = popup?.type === "popup";
    if (!helperOpen) activeMicPopupWindowId = null;
  }
  if (!helperOpen && activeMicPermissionTabId !== null) {
    const tab = await chrome.tabs.get(activeMicPermissionTabId).catch(() => null);
    helperOpen = typeof tab?.id === "number";
    if (!helperOpen) activeMicPermissionTabId = null;
  }
  if (!helperOpen) {
    // Window ids are not enough after a crash or an older worker version. Extension-owned helper
    // tabs are visible to the worker even without broad tab URL access, so rediscover by URL.
    const tabs = await chrome.tabs.query({}).catch(() => []);
    const helper = tabs.find((tab) => typeof tab.url === "string" && tab.url.startsWith(chrome.runtime.getURL("mic-permission.html")));
    if (helper?.id !== undefined) {
      helperOpen = true;
      const window = typeof helper.windowId === "number" ? await chrome.windows.get(helper.windowId).catch(() => null) : null;
      if (window?.type === "popup") {
        activeMicPopupWindowId = helper.windowId ?? null;
        activeMicPermissionTabId = null;
      } else {
        activeMicPopupWindowId = null;
        activeMicPermissionTabId = helper.id;
      }
    }
  }

  if (helperOpen) {
    updatePendingMicAcceptSurface();
    return;
  }
  // The user closed the helper while the worker was asleep. That is an abandoned accept, so put
  // the orb back into its ringing state exactly as the synchronous close handlers do.
  await restorePendingMicAcceptRing(record.callId);
  activeMicPopupWindowId = null;
  activeMicPermissionTabId = null;
  await clearPendingMicAccept();
}

function persistActiveCallState(): void {
  void chrome.storage.session
    .set({
      [ACTIVE_CALL_SESSION_KEY]: {
        state: activeCallState,
        ownerTabId: callOwnerTabId,
        ringStartedAt: activeCallRingStartedAt,
        updatedAt: Date.now(),
      },
    })
    .catch(() => { });
}

interface PersistedCallState {
  state: CallIslandState | null;
  ownerTabId: number | null;
  ringStartedAt: number | null;
}

/**
 * Reads the worker's own island snapshot first. If that record was never written (for example the
 * publisher died before the worker woke), the web app's reload snapshot is a validated display-only
 * fallback. An explicit null island record is a terminal tombstone, but only for snapshots written
 * before that terminal state; a newer snapshot is a different ringing or live call, not a resurrection.
 */
async function readPersistedCallState(): Promise<PersistedCallState> {
  await endedCallIdsReady;
  const stored = await chrome.storage.session.get([ACTIVE_CALL_SESSION_KEY, CALL_REHYDRATION_SESSION_KEY]);
  const value = stored[ACTIVE_CALL_SESSION_KEY] as
    | { state?: unknown; ownerTabId?: unknown; updatedAt?: unknown; ringStartedAt?: unknown }
    | undefined;
  const rawState = asCallIslandState(value?.state);
  // A persisted state whose callId is already terminal is ghost material, never a resurrection
  // candidate: the blocklist outranks every timestamp comparison, however fresh the row looks.
  const state = rawState && isCallIdEnded(rawState.callId) ? null : rawState;
  const storedRingStartedAt =
    typeof value?.ringStartedAt === "number" && Number.isFinite(value.ringStartedAt)
      ? value.ringStartedAt
      : typeof state?.ringStartedAtMs === "number" && Number.isFinite(state.ringStartedAtMs)
        ? state.ringStartedAtMs
        : typeof value?.updatedAt === "number" && Number.isFinite(value.updatedAt)
          ? value.updatedAt
          : null;
  if (state) {
    const ringStartedAt = state.phase === "incoming" || state.phase === "outgoing" ? storedRingStartedAt : null;
    if (ringStartedAt !== null && Date.now() - ringStartedAt >= ORB_CALL_RING_MS) {
      return { state: null, ownerTabId: null, ringStartedAt: null };
    }
    return {
      state,
      ownerTabId: typeof value?.ownerTabId === "number" ? value.ownerTabId : null,
      ringStartedAt,
    };
  }
  const rawFallbackState = asCallRehydrationIslandState(stored[CALL_REHYDRATION_SESSION_KEY]);
  const fallbackState = rawFallbackState && isCallIdEnded(rawFallbackState.callId) ? null : rawFallbackState;
  const fallbackRecord = stored[CALL_REHYDRATION_SESSION_KEY] as { updatedAt?: unknown } | undefined;
  const fallbackUpdatedAt =
    fallbackRecord && typeof fallbackRecord.updatedAt === "number" && Number.isFinite(fallbackRecord.updatedAt)
      ? fallbackRecord.updatedAt
      : null;
  const fallbackRingStartedAt =
    fallbackState && (fallbackState.phase === "incoming" || fallbackState.phase === "outgoing")
      ? (fallbackState.ringStartedAtMs ?? fallbackUpdatedAt)
      : null;
  const hasIslandRecord = Object.prototype.hasOwnProperty.call(stored, ACTIVE_CALL_SESSION_KEY);
  if (hasIslandRecord && value?.state === null) {
    const endedAt = typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : null;
    const fallbackExpired =
      fallbackRingStartedAt !== null && Date.now() - fallbackRingStartedAt >= ORB_CALL_RING_MS;
    if (!fallbackExpired && fallbackState && fallbackUpdatedAt !== null && (endedAt === null || fallbackUpdatedAt > endedAt)) {
      return { state: fallbackState, ownerTabId: null, ringStartedAt: fallbackRingStartedAt };
    }
    return { state: null, ownerTabId: null, ringStartedAt: null };
  }
  const fallbackExpired = fallbackRingStartedAt !== null && Date.now() - fallbackRingStartedAt >= ORB_CALL_RING_MS;
  return {
    state: fallbackExpired ? null : fallbackState,
    ownerTabId: null,
    ringStartedAt: fallbackExpired ? null : fallbackRingStartedAt,
  };
}

// The MV3 worker can be suspended mid-call. chrome.storage.session carries the last published
// island snapshot across that restart (and across a same-tab Fazer reload) without surviving a
// full browser restart.
const initialCallStateReady: Promise<void> = readPersistedCallState()
  .then((stored) => {
    if (activeCallState || callStateTouchedSinceWorkerStart) return;
    activeCallState = stored.state;
    activeCallRingStartedAt = stored.ringStartedAt;
    callOwnerTabId = stored.ownerTabId;
    // A worker restart must not strand the currently visible external tab with either a missing
    // live pill or a stale ghost pill. Rebroadcast the authoritative restored state, including null.
    void broadcastCallState(stored.state);
  })
  .catch(() => { });
const pendingMicAcceptReady: Promise<void> = initialCallStateReady.then(() => rehydratePendingMicAccept());

function noteActiveCallState(state: CallIslandState | null, ringStartedAt?: number | null): void {
  const ringing = state?.phase === "incoming" || state?.phase === "outgoing";
  if (!state || !ringing) {
    activeCallRingStartedAt = null;
    return;
  }
  if (typeof state.ringStartedAtMs === "number" && Number.isFinite(state.ringStartedAtMs)) {
    activeCallRingStartedAt = state.ringStartedAtMs;
    return;
  }
  if (typeof ringStartedAt === "number" && Number.isFinite(ringStartedAt)) {
    activeCallRingStartedAt = ringStartedAt;
    return;
  }
  if (activeCallState?.callId === state.callId && activeCallRingStartedAt !== null) return;
  activeCallRingStartedAt = Date.now();
}

function clearActiveCallStateEverywhere(): void {
  callPushDiscoveryUntil = 0;
  activeCallState = null;
  activeCallRingStartedAt = null;
  callOwnerTabId = null;
  persistActiveCallState();
  void broadcastCallState(null);
  // Drop the poll loop back to idle cadence as soon as the fast path no longer applies.
  kickPollLoop();
}

async function broadcastCallState(state: CallIslandState | null): Promise<void> {
  const tabIds = await findActiveOrbTabIds((query) => chrome.tabs.query(query), WEB_ORIGIN).catch(() => []);
  await Promise.all(
    tabIds.map((tabId) =>
      chrome.tabs.sendMessage(tabId, { type: CALL_STATE_MESSAGE, state }).catch(() => { }),
    ),
  );
}

async function sendCallEndedToOrbTabs(callId: string | null, opts?: { preserveLiveCall?: boolean }): Promise<void> {
  const tabIds = await findActiveOrbTabIds((query) => chrome.tabs.query(query), WEB_ORIGIN).catch(() => []);
  await Promise.all(
    tabIds.map((tabId) =>
      chrome.tabs.sendMessage(tabId, { type: ORB_CALL_ENDED_MESSAGE, callId, ...(opts?.preserveLiveCall ? { preserveLiveCall: true } : {}) }).catch(() => { }),
    ),
  );
}

/**
 * The single pipeline every published call state flows through: validation, the terminal
 * blocklist, worker memory, session persistence, and the orb broadcast. The runtime message
 * listener and the harness probe share it so tests exercise the exact production enforcement.
 */
function callPhaseRank(phase: CallIslandState["phase"]): number {
  if (phase === "ended") return 4;
  if (phase === "active") return 3;
  if (phase === "connecting" || phase === "encrypting") return 2;
  return 1;
}

async function applyPublishedCallState(
  rawState: unknown,
  senderTabId: number | null,
): Promise<{ ok: boolean; blocked?: boolean }> {
  await endedCallIdsReady;
  const state = asCallIslandState(rawState);
  if (state && isCallIdEnded(state.callId)) {
    // The blocklist outranks every live publish of a terminal call: the state is never
    // persisted and never broadcast, and any matching leftover is cleared instead.
    if (activeCallState?.callId === state.callId) {
      clearActiveCallStateEverywhere();
      void sendCallEndedToOrbTabs(state.callId);
    }
    return { ok: true, blocked: true };
  }
  if (state) {
    if (activeCallState?.callId === state.callId) {
      const existingRank = callPhaseRank(activeCallState.phase);
      const incomingRank = callPhaseRank(state.phase);
      // SSE and reload hydration reach independent tabs at different times. A late ring snapshot
      // must never drag Connecting back to Incoming, and a passive same-phase mirror must not seize
      // the owner used for mute/end routing.
      const explicitError = typeof state.errorLabel === "string" && state.errorLabel.trim().length > 0;
      if (incomingRank < existingRank && !explicitError) return { ok: true, blocked: true };
      if (incomingRank === existingRank && callOwnerTabId !== null && senderTabId !== callOwnerTabId) {
        return { ok: true, blocked: true };
      }
    }
    const cleanState = { ...state };
    if (callPhaseRank(cleanState.phase) >= 2) delete cleanState.errorLabel;
    noteActiveCallState(cleanState);
    activeCallState = cleanState;
    callOwnerTabId = senderTabId;
  } else if (senderTabId === callOwnerTabId || activeCallState === null) {
    // Only the owning tab (or an idle broadcaster when nothing is live) may clear,
    // so a second Fazer tab without a call can't wipe the island.
    activeCallState = null;
    activeCallRingStartedAt = null;
    if (senderTabId === callOwnerTabId) callOwnerTabId = null;
  } else {
    return { ok: true };
  }
  persistActiveCallState();
  void broadcastCallState(activeCallState);
  // A ring or connect starting here must tighten the poll loop to its fast cadence immediately,
  // not whenever the idle wake next happens to fire.
  kickPollLoop();
  return { ok: true };
}

/** Every top-level Fazer tab (fazer-sync.js runs there), most recently active first. */
async function findFazerTabIds(): Promise<number[]> {
  const tabs = await chrome.tabs.query({}).catch(() => []);
  return tabs
    .filter(
      (t) =>
        typeof t.id === "number" &&
        typeof t.url === "string" &&
        isWebOriginUrl(t.url) &&
        !t.url.startsWith(`${WEB_ORIGIN}/call/mic-permission`),
    )
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))
    .map((t) => t.id as number);
}

async function hasOffscreenDocument(): Promise<boolean> {
  try {
    const api = chrome.offscreen as unknown as { hasDocument?: () => Promise<boolean> };
    if (typeof api.hasDocument === "function") {
      const present = await api.hasDocument();
      offscreenDocumentKnownOpen = present;
      return present;
    }
  } catch {
    // Fall through to the context query or the worker's last known state.
  }
  try {
    const runtimeWithContexts = chrome.runtime as unknown as {
      getContexts?: (filter: { contextTypes: string[] }) => Promise<{ contextType?: string }[]>;
    };
    if (typeof runtimeWithContexts.getContexts === "function") {
      const contexts = await runtimeWithContexts.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
      const present = contexts.some((context) => context.contextType === "OFFSCREEN_DOCUMENT");
      offscreenDocumentKnownOpen = present;
      return present;
    }
  } catch {
    // Older Chromium versions do not expose runtime.getContexts.
  }
  return offscreenDocumentKnownOpen;
}

let offscreenCreateInFlight: Promise<boolean> | null = null;

async function ensureOffscreenDocument(): Promise<boolean> {
  if (await hasOffscreenDocument()) return true;
  if (offscreenCreateInFlight) return offscreenCreateInFlight;
  offscreenCreateInFlight = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["USER_MEDIA", "WEB_RTC", "AUDIO_PLAYBACK"],
        justification: "Fazer encrypted voice call audio and signaling",
      });
      offscreenDocumentKnownOpen = true;
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/already exists/i.test(message)) {
        offscreenDocumentKnownOpen = true;
        return true;
      }
      return false;
    }
  })().finally(() => {
    offscreenCreateInFlight = null;
  });
  return offscreenCreateInFlight;
}

async function closeOffscreenDocument(): Promise<void> {
  try {
    // A close can race the creation microtask (for example sign-out or an immediate End). Wait
    // for that creation to settle first; checking hasDocument before it would leave an orphan.
    if (offscreenCreateInFlight) await offscreenCreateInFlight.catch(() => false);
    if (!(await hasOffscreenDocument())) return;
    await chrome.offscreen.closeDocument();
  } catch {
    // Closing is idempotent cleanup.
  } finally {
    offscreenDocumentKnownOpen = false;
  }
}

async function sendOffscreenMessage(message: Record<string, unknown>, attempts = 8): Promise<unknown> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }
  return null;
}

/* Offscreen permission queries are intentionally not used for accept preflight: Chromium can
report "prompt" there even when the extension origin is granted in visible extension contexts. */

async function publishOffscreenOwnerToFazerTabs(callId: string | null): Promise<void> {
  const tabIds = await findFazerTabIds().catch(() => []);
  await Promise.all(
    tabIds.map((tabId) =>
      chrome.tabs.sendMessage(tabId, { type: EXTENSION_CALL_OWNER_MESSAGE, callId }).catch(() => { }),
    ),
  );
}

async function setOffscreenCallOwner(callId: string): Promise<void> {
  offscreenOwnedCallId = callId;
  await chrome.storage.session.set({ [EXTENSION_OFFSCREEN_OWNER_SESSION_KEY]: callId }).catch(() => { });
  await publishOffscreenOwnerToFazerTabs(callId);
}

async function getPersistedOffscreenCallOwner(): Promise<string | null> {
  if (offscreenOwnedCallId) return offscreenOwnedCallId;
  const stored = await chrome.storage.session.get(EXTENSION_OFFSCREEN_OWNER_SESSION_KEY).catch(() => null);
  const persisted = stored?.[EXTENSION_OFFSCREEN_OWNER_SESSION_KEY];
  offscreenOwnedCallId = typeof persisted === "string" && persisted.length > 0 ? persisted : null;
  return offscreenOwnedCallId;
}

async function clearOffscreenCallOwner(callId?: string | null): Promise<void> {
  if (!offscreenOwnedCallId) {
    const stored = await chrome.storage.session.get(EXTENSION_OFFSCREEN_OWNER_SESSION_KEY).catch(() => null);
    const persisted = stored?.[EXTENSION_OFFSCREEN_OWNER_SESSION_KEY];
    offscreenOwnedCallId = typeof persisted === "string" ? persisted : null;
  }
  if (!offscreenOwnedCallId) return;
  if (callId && offscreenOwnedCallId !== callId) return;
  offscreenOwnedCallId = null;
  await chrome.storage.session.remove(EXTENSION_OFFSCREEN_OWNER_SESSION_KEY).catch(() => { });
  await publishOffscreenOwnerToFazerTabs(null);
  void closeOffscreenDocument();
}

async function rehydrateOffscreenOwner(): Promise<void> {
  const stored = await chrome.storage.session.get(EXTENSION_OFFSCREEN_OWNER_SESSION_KEY).catch(() => null);
  const value = stored?.[EXTENSION_OFFSCREEN_OWNER_SESSION_KEY];
  const persisted = typeof value === "string" && value.length > 0 ? value : null;
  if (!persisted) return;
  const documentOpen = await hasOffscreenDocument();
  const response = documentOpen
    ? ((await sendOffscreenMessage({ type: OFFSCREEN_DEBUG_MESSAGE }, 3)) as
      | { ok?: boolean; debug?: { active?: unknown; callId?: unknown } }
      | null)
    : null;
  if (documentOpen && response?.debug?.active === true && response.debug.callId === persisted) {
    offscreenOwnedCallId = persisted;
    await publishOffscreenOwnerToFazerTabs(persisted);
    return;
  }
  offscreenOwnedCallId = null;
  await chrome.storage.session.remove(EXTENSION_OFFSCREEN_OWNER_SESSION_KEY).catch(() => { });
  await publishOffscreenOwnerToFazerTabs(null);
}

void rehydrateOffscreenOwner();

/**
 * Opens the website-origin microphone helper for a call already owned by the web app. This is
 * deliberately separate from extension accepts: website media needs website permission, while
 * offscreen extension media needs extension-origin permission.
 */
async function openWebMicPermissionHelper(
  callId: string | null,
  _permissionState?: MicPermissionState | null,
): Promise<void> {
  const target = new URL("/call/mic-permission", WEB_ORIGIN);
  if (callId) target.searchParams.set("callId", callId);
  const url = target.toString();

  if (activeWebMicPermissionTabId !== null) {
    const existing = await chrome.tabs.get(activeWebMicPermissionTabId).catch(() => null);
    if (existing?.id !== undefined) {
      await chrome.tabs.update(existing.id, { active: true, url }).catch(() => { });
      if (typeof existing.windowId === "number") {
        await chrome.windows.update(existing.windowId, { focused: true }).catch(() => { });
      }
      return;
    }
    activeWebMicPermissionTabId = null;
  }
  const createdTab = await chrome.tabs.create({ url, active: true }).catch(() => null);
  activeWebMicPermissionTabId = typeof createdTab?.id === "number" ? createdTab.id : null;
}

/**
 * Opens the extension-origin microphone helper in a normal browser tab for both prompt and
 * denied states so Chrome's native prompt, address-bar permission toggle, and settings link work reliably.
 */
async function openMicPermissionHelper(
  callId: string | null,
  _permissionState?: MicPermissionState | null,
): Promise<void> {
  const target = new URL(chrome.runtime.getURL("mic-permission.html"));
  if (callId) target.searchParams.set("callId", callId);
  const url = target.toString();

  if (activeMicPermissionTabId !== null) {
    const existing = await chrome.tabs.get(activeMicPermissionTabId).catch(() => null);
    if (existing?.id !== undefined) {
      await chrome.tabs.update(existing.id, { active: true, url }).catch(() => { });
      if (typeof existing.windowId === "number") {
        await chrome.windows.update(existing.windowId, { focused: true }).catch(() => { });
      }
      updatePendingMicAcceptSurface();
      return;
    }
    activeMicPermissionTabId = null;
  }

  const tabs = await chrome.tabs.query({}).catch(() => []);
  const existing = tabs.find((tab) => typeof tab.id === "number" && typeof tab.url === "string" && tab.url.startsWith(chrome.runtime.getURL("mic-permission.html")));
  if (existing?.id !== undefined) {
    activeMicPermissionTabId = existing.id;
    await chrome.tabs.update(existing.id, { active: true, url }).catch(() => { });
    if (typeof existing.windowId === "number") {
      await chrome.windows.update(existing.windowId, { focused: true }).catch(() => { });
    }
    updatePendingMicAcceptSurface();
    return;
  }
  const createdTab = await chrome.tabs.create({ url, active: true }).catch(() => null);
  activeMicPermissionTabId = typeof createdTab?.id === "number" ? createdTab.id : null;
  updatePendingMicAcceptSurface();
}

function offscreenAcceptFailureLabel(reason: string): string {
  if (reason === "mic") return "Microphone permission required";
  if (reason === "key_missing") return "Unlock chat to answer";
  return "Connection failed";
}

/** Gives the user a real unlock surface when offscreen accept cannot access mirrored E2EE keys. */
async function openChatAnswerSurface(callId: string): Promise<void> {
  const url = new URL("/chat", WEB_ORIGIN);
  url.searchParams.set("answerCall", callId);
  const target = url.toString();
  const tabIds = await findFazerTabIds();
  const firstTabId = tabIds[0];
  if (typeof firstTabId === "number") {
    await chrome.tabs.update(firstTabId, { active: true, url: target }).catch(() => { });
    const tab = await chrome.tabs.get(firstTabId).catch(() => null);
    if (typeof tab?.windowId === "number") {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => { });
    }
    return;
  }
  await chrome.tabs.create({ url: target, active: true }).catch(() => null);
}

/**
 * Silent accept: hands ACCEPT to an already-open Fazer tab without focusing it when that tab can
 * claim the call. With no usable Fazer tab, the extension offscreen document owns media and
 * signaling at the extension origin; only a missing microphone permission opens the helper surface.
 */
const acceptAttemptCounts = new Map<string, number>();
const acceptAttemptLog: Array<{ callId: string; preferOffscreen: boolean; override: MicPermissionState | null; at: number }> = [];

async function acceptCallSilentlyInner(
  callId: string | null,
  optimistic: { handle?: string | null; avatar?: string | null; ringStartedAtMs?: number | null },
  options?: { micPermissionOverride?: MicPermissionState; preferOffscreen?: boolean },
): Promise<{ ok: boolean; opened: boolean }> {
  if (!callId) return { ok: false, opened: false };
  acceptAttemptCounts.set(callId, (acceptAttemptCounts.get(callId) ?? 0) + 1);
  acceptAttemptLog.push({
    callId,
    preferOffscreen: options?.preferOffscreen === true,
    override: options?.micPermissionOverride ?? null,
    at: Date.now(),
  });
  if (acceptAttemptLog.length > 20) acceptAttemptLog.splice(0, acceptAttemptLog.length - 20);
  // A terminal call can never be accepted server-side; spare the mic prompt and drop stale pills.
  await endedCallIdsReady;
  if (isCallIdEnded(callId)) {
    void sendCallEndedToOrbTabs(callId);
    return { ok: false, opened: false };
  }

  // Instant Connecting state on the morphed orb pill while the Fazer tab spins WebRTC up.
  // Awaited BEFORE the ringing pill dismissal so every orb tab morphs ringing -> connecting
  // in place (paused hides become no-ops) instead of flashing hide-then-show. Carry the server's
  // original ring timestamp through the morph so abandoning the microphone helper restores the
  // same ring with its original 45s expiry rather than accidentally restarting that clock.
  const optimisticRingStartedAtMs =
    typeof optimistic.ringStartedAtMs === "number" && Number.isFinite(optimistic.ringStartedAtMs)
      ? optimistic.ringStartedAtMs
      : null;
  const priorRingStartedAtMs =
    activeCallState?.callId === callId && (activeCallState.phase === "incoming" || activeCallState.phase === "outgoing")
      ? activeCallState.ringStartedAtMs ?? activeCallRingStartedAt ?? optimisticRingStartedAtMs
      : optimisticRingStartedAtMs;
  const optimisticState: CallIslandState = {
    callId,
    phase: "connecting",
    peerName: optimistic.handle ?? "",
    peerHandle: optimistic.handle ?? "",
    peerAvatar: optimistic.avatar ?? null,
    startedAtMs: null,
    muted: false,
    ...(typeof priorRingStartedAtMs === "number" && Number.isFinite(priorRingStartedAtMs) ? { ringStartedAtMs: priorRingStartedAtMs } : {}),
  };
  callStateTouchedSinceWorkerStart = true;
  noteActiveCallState(optimisticState);
  activeCallState = optimisticState;
  persistActiveCallState();
  kickPollLoop();
  await broadcastCallState(optimisticState);
  // The ringing notification item comes down on every orb tab right away, while the just-morphed
  // connecting live-call pill stays up.
  void sendCallEndedToOrbTabs(callId, { preserveLiveCall: true });

  const fazerTabIds = options?.preferOffscreen === true ? [] : await findFazerTabIds();
  for (const tabId of fazerTabIds) {
    try {
      const response = (await chrome.tabs.sendMessage(tabId, {
        type: CALL_ACTION_MESSAGE,
        action: "ACCEPT",
        callId,
        ...(options?.micPermissionOverride ? { micPermissionOverride: options.micPermissionOverride } : {}),
      })) as
        | { handled?: boolean; locked?: boolean; needsMicPermission?: boolean; micPermission?: unknown }
        | undefined;
      // A tab parked behind the Payment PIN App Lock cannot answer - fall through to the
      // offscreen extension owner, which bypasses website permission and page lifecycle by design.
      // Older content scripts send no response; treat those as handled to preserve the silent path.
      if (response && response.handled === false) continue;
      const micPermission = asMicPermissionState(response?.micPermission);
      if (micPermission) lastKnownMicPermission = micPermission;
      if (response?.needsMicPermission === true && options?.micPermissionOverride !== "granted") {
        // Website microphone permission is not the extension's permission. A web tab that would
        // need a prompt does not claim ownership here; the offscreen extension endpoint below can
        // still answer silently when the extension origin is already granted.
        continue;
      }
      // This tab now owns the call, so mute/end relays aim at it even before its first state publish.
      callOwnerTabId = tabId;
      await clearOffscreenCallOwner(callId);
      await clearPendingMicAccept();
      return { ok: true, opened: false };
    } catch {
      // That tab has no fazer-sync listener (still loading); try the next one.
    }
  }

  // No usable Fazer tab claimed the call. The extension endpoint now owns media and signaling.
  // Chromium's Permissions API is not reliable inside offscreen documents: it can keep reporting
  // "prompt" there even after a visible extension page has granted the same extension origin.
  // The durable helper-written hint is therefore the only preflight that preserves silent accept.
  // If the user later revokes access in browser settings, the offscreen getUserMedia failure below
  // reopens the visible helper instead of trusting the stale hint forever.
  let effectiveMic = options?.micPermissionOverride ?? null;
  if (effectiveMic === null) {
    const stored = await chrome.storage.local.get(EXTENSION_MIC_PERMISSION_STORAGE_KEY).catch(() => null);
    effectiveMic = asMicPermissionState(stored?.[EXTENSION_MIC_PERMISSION_STORAGE_KEY]) ?? lastKnownExtensionMicPermission;
  }
  if (effectiveMic !== "granted") {
    activeCallState = { ...optimisticState, phase: "incoming", errorLabel: "Microphone permission required" };
    activeCallRingStartedAt = typeof optimisticState.ringStartedAtMs === "number" && Number.isFinite(optimisticState.ringStartedAtMs)
      ? optimisticState.ringStartedAtMs
      : null;
    persistActiveCallState();
    void broadcastCallState(activeCallState);
    await setPendingMicAccept({ callId, optimistic });
    await openMicPermissionHelper(callId, effectiveMic);
    // The visible helper owns permission acquisition now. Close only a stale probe/call-less
    // offscreen document; never close a document already owned by another live call.
    if (!offscreenOwnedCallId) await closeOffscreenDocument();
    return { ok: true, opened: true };
  }

  // Reserve ownership before even creating the document. Fazer tabs receive the marker through
  // fazer-sync and refuse a second answering peer connection, while an End pressed during the
  // creation race joins the same ensure promise and reaches the offscreen session in order.
  await setOffscreenCallOwner(callId);
  callOwnerTabId = null;
  lastOffscreenStartFailure = null;
  if (!(await ensureOffscreenDocument())) {
    await clearOffscreenCallOwner(callId);
    activeCallState = { ...optimisticState, phase: "incoming", errorLabel: "Connection failed" };
    activeCallRingStartedAt = typeof optimisticState.ringStartedAtMs === "number" && Number.isFinite(optimisticState.ringStartedAtMs)
      ? optimisticState.ringStartedAtMs
      : null;
    persistActiveCallState();
    void broadcastCallState(activeCallState);
    return { ok: false, opened: false };
  }
  const response = (await sendOffscreenMessage({ type: OFFSCREEN_START_CALL_MESSAGE, callId, optimistic }, 3)) as
    | { ok?: boolean; reason?: unknown }
    | null;
  if (response?.ok === true) {
    await clearPendingMicAccept();
    return { ok: true, opened: false };
  }

  lastOffscreenStartFailure = typeof response?.reason === "string" ? response.reason : "no_response";
  await clearOffscreenCallOwner(callId);
  // A missing mirrored E2EE key or media failure must not leave the orb stuck on Connecting, but
  // a genuinely stale ring is terminal: restore only retryable rings and ledger the dead one.
  if (lastOffscreenStartFailure === "stale") {
    void markCallsEnded([callId]);
    activeCallState = null;
    activeCallRingStartedAt = null;
    persistActiveCallState();
    void broadcastCallState(null);
    void sendCallEndedToOrbTabs(callId);
  } else {
    activeCallState = {
      ...optimisticState,
      phase: "incoming",
      startedAtMs: null,
      muted: false,
      errorLabel: offscreenAcceptFailureLabel(lastOffscreenStartFailure),
    };
    activeCallRingStartedAt = typeof optimisticState.ringStartedAtMs === "number" && Number.isFinite(optimisticState.ringStartedAtMs)
      ? optimisticState.ringStartedAtMs
      : null;
    persistActiveCallState();
    void broadcastCallState(activeCallState);
    if (lastOffscreenStartFailure === "key_missing") {
      void openChatAnswerSurface(callId);
    }
    if (lastOffscreenStartFailure === "mic" && options?.micPermissionOverride !== "granted") {
      // A durable granted hint can become stale when the user revokes the extension origin in
      // browser settings. Offscreen documents cannot show the replacement permission prompt, so
      // reopen the visible helper once. The override guard prevents a loop after that helper itself
      // has just granted access and the remaining failure is a real device problem.
      lastKnownExtensionMicPermission = null;
      void chrome.storage.local.remove(EXTENSION_MIC_PERMISSION_STORAGE_KEY).catch(() => { });
      await setPendingMicAccept({ callId, optimistic });
      void openMicPermissionHelper(callId, "prompt");
    }
  }
  await closeOffscreenDocument();
  return { ok: false, opened: false };
}

/**
 * One worker-level accept promise per call id. Orb Accept can be clicked on several pages (or
 * exactly while a mic helper resumes), and every click must join the same owner election instead
 * of starting another microphone/key-exchange race.
 */
const silentAcceptInFlight = new Map<string, Promise<{ ok: boolean; opened: boolean }>>();

async function acceptCallSilently(
  callId: string | null,
  optimistic: { handle?: string | null; avatar?: string | null; ringStartedAtMs?: number | null },
  options?: { micPermissionOverride?: MicPermissionState; preferOffscreen?: boolean },
): Promise<{ ok: boolean; opened: boolean }> {
  if (!callId) return { ok: false, opened: false };
  const existing = silentAcceptInFlight.get(callId);
  if (existing) return existing;
  const started = acceptCallSilentlyInner(callId, optimistic, options).finally(() => {
    silentAcceptInFlight.delete(callId);
  });
  silentAcceptInFlight.set(callId, started);
  return started;
}

/**
 * The X profile widget's one fetch path: the shared cache (worker memory + storage.session + in-flight
 * dedupe) in x-profile-service.ts, pointed at the public endpoint with no credentials.
 */
const xProfileService = createXProfileService({
  fetcher: async (handle, xUserId, networkMode, opts) => {
    // A stalled network call must never wedge the service's in-flight slot or a waiting content script.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await globalThis.fetch(xProfileEndpointUrl(WEB_ORIGIN, handle, xUserId, networkMode), {
        method: "GET",
        credentials: "omit",
        cache: opts?.force ? "no-store" : "default",
        signal: controller.signal,
        headers: opts?.force ? { accept: "application/json", "cache-control": "no-cache" } : { accept: "application/json" },
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    } finally {
      clearTimeout(timeout);
    }
  },
  readSession: async (key) => {
    const stored = await chrome.storage.session.get(key).catch(() => null);
    return stored ? stored[key] : undefined;
  },
  writeSession: async (key, value) => {
    await chrome.storage.session.set({ [key]: value }).catch(() => {});
  },
  listSessionKeys: async () => Object.keys(await chrome.storage.session.get(null).catch(() => ({}))),
  removeSession: async (keys) => {
    await chrome.storage.session.remove(keys).catch(() => {});
  },
  now: () => Date.now(),
});

/**
 * A payment, claim, or refund just settled: drop the matching X-profile cache entries in the
 * worker AND tell every open X tab so Zone B re-fetches and repaints without waiting out the TTL.
 */
async function invalidateXProfileAndNotify(
  networkMode?: SyncNetworkMode | null,
  handle?: string | null,
): Promise<void> {
  await xProfileService.invalidate({ handle: handle ?? null, networkMode: networkMode ?? null }).catch(() => {});
  const tabs = await chrome.tabs.query({ url: ["https://x.com/*", "https://twitter.com/*"] }).catch(() => [] as chrome.tabs.Tab[]);
  const message = {
    type: X_PROFILE_INVALIDATE_MESSAGE,
    handle: handle ?? null,
    networkMode: networkMode ?? unifiedState.networkMode,
  };
  for (const tab of tabs) {
    if (typeof tab.id !== "number") continue;
    void chrome.tabs.sendMessage(tab.id, message).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (isXProfileFetchMessage(message)) {
    // Public unauthenticated data only: any content script may ask; the service dedupes and caches.
    void xProfileService
      .get(message.handle, message.xUserId ?? null, message.networkMode ?? unifiedState.networkMode, { force: message.force === true })
      .then((result) => sendResponse?.(result))
      .catch(() => sendResponse?.({ ok: false, status: 0, payload: null, cached: false }));
    return true;
  }
  if (isXProfileInvalidateMessage(message)) {
    // Only our own extension surface may invalidate: content scripts and extension pages.
    const fromExtension =
      sender.tab !== undefined ||
      (typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL("")));
    if (fromExtension) void invalidateXProfileAndNotify(message.networkMode ?? unifiedState.networkMode, message.handle ?? null);
    return true;
  }
  if (typeof message === "object" && message !== null) {
    const type = (message as { type?: unknown }).type;
    if (type === ORB_POLL_NOW_MESSAGE) {
      // Only a Fazer tab (fazer-sync) or an extension page may force an immediate poll - a
      // random site must never reach into the notification poller.
      const fromAllowedSender =
        isWebOriginUrl(sender.tab?.url) ||
        (typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL("")));
      if (!fromAllowedSender) {
        sendResponse?.({ polled: false, delivered: 0, reason: "forbidden" });
        return true;
      }
      // While App Lock is engaged /api/notifications/latest answers 423; a forced poll can only
      // spam the refusal, and the watcher would see the shared state flip on unlock anyway.
      if (!unifiedState.auth.authenticated || unifiedState.appLock.locked) {
        sendResponse?.({ polled: false, delivered: 0, reason: unifiedState.appLock.locked ? "locked" : "signed_out" });
        return true;
      }
      void orbWatcher
        .resetBackoff()
        .then(() => orbWatcher.poll({ force: true }))
        .then((outcome) => {
          sendResponse?.(outcome);
        })
        .catch(() => {
          sendResponse?.({ polled: false, delivered: 0, reason: "error" });
        });
      return true;
    }
    if (!isProd && isTestOrbNotifyTrigger(message)) {
      void triggerTestOrbNotify(message.summary)
        .then((res) => {
          sendResponse?.(res);
        })
        .catch(() => {
          sendResponse?.({ ok: false, tabId: null });
        });
      return true;
    }
    if (type === ORB_SITES_SYNC_MESSAGE) {
      // The options page finished a site-prefs change: re-register dynamic scripts from storage.
      const fromExtension =
        typeof sender.url === "string" &&
        sender.url.startsWith(chrome.runtime.getURL(""));
      if (!fromExtension) return true;
      void resyncOrbSites()
        .then(() => sendResponse?.({ ok: true }))
        .catch(() => sendResponse?.({ ok: false }));
      return true;
    }
    if (type === ORB_OPEN_OPTIONS_MESSAGE) {
      const fromExtension =
        typeof sender.url === "string" &&
        sender.url.startsWith(chrome.runtime.getURL(""));
      if (!fromExtension) return true;
      void chrome.runtime.openOptionsPage();
      sendResponse?.({ ok: true });
      return true;
    }
    if (type === ORB_CSP_FALLBACK_MESSAGE) {
      // The sheet's frame never came alive on this tab - a strict page CSP or missing
      // web-accessible resource - so the side panel takes over as the wallet surface.
      const windowId = typeof sender.tab?.windowId === "number" ? sender.tab.windowId : null;
      if (windowId !== null) void openSidePanelForWindow(windowId, "orb-csp-fallback");
      sendResponse?.({ ok: true });
      return true;
    }
    if (isOrbOpenPopupMessage(message)) {
      void openPopupForOrbPress(typeof sender.tab?.windowId === "number" ? sender.tab.windowId : undefined)
        .then((result) => sendResponse?.(result))
        .catch(() => sendResponse?.({ ok: false, opened: false }));
      return true;
    }
    if (isPopupOpenedMessage(message)) {
      // The popup is only ever one surface instance, and it just opened: every open floating
      // sheet closes so the two wallet surfaces never coexist, in either mode.
      void broadcastFloatingClose()
        .then(() => sendResponse?.({ ok: true }))
        .catch(() => sendResponse?.({ ok: true }));
      return true;
    }
    if (isOpenSidePanelMessage(message)) {
      // Relayed by popup.html or float.html when the website's side-panel header button is pressed.
      // A float.html relay carries sender.tab (the sheet's host tab); a popup relay does not, so the
      // last focused window is the right target there. With the side panel open as the one wallet
      // surface, every floating sheet closes everywhere (the popup closes itself after relaying).
      void (async () => {
        let windowId = typeof sender.tab?.windowId === "number" ? sender.tab.windowId : null;
        if (windowId === null) {
          const window = await chrome.windows.getLastFocused().catch(() => null);
          windowId = typeof window?.id === "number" ? window.id : null;
        }
        if (windowId !== null) {
          await openSidePanelForWindow(windowId, "header-relay");
        }
        await broadcastFloatingClose();
        sendResponse?.({ ok: true });
      })();
      return true;
    }
    if (type === ORB_OPEN_URL_MESSAGE) {
      if (!isTrustedControlSender(sender)) return;
      const route = (message as { url?: unknown }).url;
      if (
        typeof route === "string" &&
        route.startsWith("/") &&
        !route.startsWith("//") &&
        !route.includes("\\") &&
        new URL(route, WEB_ORIGIN).origin === EXPECTED_WEB_ORIGIN
      ) {
        const target = new URL(route, WEB_ORIGIN).toString();
        void chrome.tabs
          .query({})
          .then(async (tabs) => {
            const existing = tabs.find(
              (t) => typeof t.id === "number" && typeof t.url === "string" && isWebOriginUrl(t.url),
            );
            if (existing?.id !== undefined) {
              if (existing.windowId !== undefined) {
                await chrome.windows.update(existing.windowId, { focused: true }).catch(() => { });
              }
              await chrome.tabs.update(existing.id, { active: true, url: target });
            } else {
              await chrome.tabs.create({ url: target });
            }
            sendResponse?.({ ok: true });
          })
          .catch(() => {
            sendResponse?.({ ok: false });
          });
        return true;
      }
    }
    if (type === ORB_OPEN_MIC_PERMISSION_MESSAGE) {
      if (!orbControlSenderAllowed(sender)) {
        sendResponse?.({ ok: false });
        return true;
      }
      const rawCallId = (message as { callId?: unknown }).callId;
      const callId = asValidCallId(rawCallId);
      // The permission helper is part of the microphone activation path: it opens only for the
      // exact call the worker itself is tracking, never for an arbitrary caller-supplied id.
      if (!callId || activeCallState?.callId !== callId) {
        sendResponse?.({ ok: false });
        return true;
      }
      // micNeeded is published by the website-owned call provider, so this explicit recovery tap
      // belongs to the website permission helper. Extension accept permission prompts use the
      // separate extension-origin helper and never navigate to this web route.
      void openWebMicPermissionHelper(callId)
        .then(() => {
          sendResponse?.({ ok: true });
        })
        .catch(() => {
          sendResponse?.({ ok: false });
        });
      return true;
    }
    if (type === CALL_MIC_PERMISSION_MESSAGE) {
      const state = asMicPermissionState((message as { state?: unknown }).state);
      if (!state) return;
      void (async () => {
        // A helper message can be the event that wakes a suspended worker. Rehydrate the pending
        // accept before deciding whether this grant is the one valid resume or a duplicate no-op.
        await pendingMicAcceptReady;
        const senderUrl = typeof sender.tab?.url === "string" ? sender.tab.url : typeof sender.url === "string" ? sender.url : "";
        const extensionUrlPrefix = chrome.runtime.getURL("");
        const fromExtensionHelper = senderUrl.startsWith(`${extensionUrlPrefix}mic-permission.html`);
        const fromWebHelper = senderUrl.startsWith(new URL("/call/mic-permission", WEB_ORIGIN).toString());
        if (fromExtensionHelper) {
          lastKnownExtensionMicPermission = state;
          void chrome.storage.local.set({ [EXTENSION_MIC_PERMISSION_STORAGE_KEY]: state }).catch(() => { });
        } else {
          lastKnownMicPermission = state;
          void chrome.storage.local.set({ [MIC_PERMISSION_STORAGE_KEY]: state }).catch(() => { });
        }
        const senderTabId = typeof sender.tab?.id === "number" ? sender.tab.id : null;
        const senderWindowId = typeof sender.tab?.windowId === "number" ? sender.tab.windowId : null;
        if (state === "denied" && fromExtensionHelper) {
          // The user can move prompt -> denied inside the compact helper's native Chrome prompt.
          // That popup has no address bar, so replace it with the normal-tab helper before showing
          // address-bar instructions there. Worker restarts may lose activeMicPopupWindowId, so the
          // window type itself is the trustworthy popup signal.
          const messageCallId = (message as { callId?: unknown }).callId;
          const targetCallId =
            (typeof messageCallId === "string" && messageCallId.length > 0 ? messageCallId : null) ??
            pendingMicAccept?.callId ??
            null;
          if (senderWindowId !== null) {
            const senderWindow = await chrome.windows.get(senderWindowId).catch(() => null);
            if (senderWindow?.type !== "popup") {
              if (senderTabId !== null) {
                activeMicPermissionTabId = senderTabId;
                updatePendingMicAcceptSurface();
              }
            } else {
              if (senderWindowId === activeMicPopupWindowId) activeMicPopupWindowId = null;
              await chrome.windows.remove(senderWindowId).catch(() => { });
              await openMicPermissionHelper(targetCallId, "denied");
            }
          } else if (senderTabId !== null) {
            activeMicPermissionTabId = senderTabId;
            updatePendingMicAcceptSurface();
          }
        }
        if (state === "denied" && fromWebHelper) {
          // Preserve the direct website helper recovery path independently of extension accepts.
          // A website popup that becomes denied is replaced by a normal tab with the address bar.
          const messageCallId = (message as { callId?: unknown }).callId;
          const targetCallId = typeof messageCallId === "string" && messageCallId.length > 0 ? messageCallId : null;
          if (senderWindowId !== null) {
            const senderWindow = await chrome.windows.get(senderWindowId).catch(() => null);
            if (senderWindow?.type !== "popup") {
              if (senderTabId !== null) activeWebMicPermissionTabId = senderTabId;
            } else {
              if (senderWindowId === activeWebMicPopupWindowId) activeWebMicPopupWindowId = null;
              await chrome.windows.remove(senderWindowId).catch(() => { });
              await openWebMicPermissionHelper(targetCallId, "denied");
            }
          } else if (senderTabId !== null) {
            activeWebMicPermissionTabId = senderTabId;
          }
        }
        if (state === "granted" && fromWebHelper) {
          // Website permission belongs to a website-owned call. BroadcastChannel resumes that web
          // provider in its origin; this message must never consume or resume an extension pending accept.
          const senderWasPopup = senderWindowId !== null && senderWindowId === activeWebMicPopupWindowId;
          if (senderWindowId !== null && senderWindowId === activeWebMicPopupWindowId) activeWebMicPopupWindowId = null;
          if (senderTabId !== null && senderTabId === activeWebMicPermissionTabId) activeWebMicPermissionTabId = null;
          if (!senderWasPopup && senderTabId !== null && (message as { closeHelper?: unknown }).closeHelper === true) {
            setTimeout(() => {
              void chrome.tabs.remove(senderTabId).catch(() => { });
            }, 150);
          }
        }
        if (state === "granted" && fromExtensionHelper) {
          // Only the pending accept that opened this helper may resume. A duplicate granted message
          // carrying the same call id must never create a second offscreen accept attempt.
          const targetCallId = pendingMicAccept?.callId ?? null;
          const optimistic = pendingMicAccept?.optimistic ?? {
            handle: activeCallState?.peerHandle ?? null,
            avatar: activeCallState?.peerAvatar ?? null,
          };
          const senderWasPopup = senderWindowId !== null && senderWindowId === activeMicPopupWindowId;
          await clearPendingMicAccept();
          activeMicPopupWindowId = null;
          activeMicPermissionTabId = null;
          // Popup helpers close themselves with window.close. Normal browser tabs often cannot do
          // that, so the worker owns their cleanup instead.
          if (!senderWasPopup && senderTabId !== null && (message as { closeHelper?: unknown }).closeHelper === true) {
            setTimeout(() => {
              void chrome.tabs.remove(senderTabId).catch(() => { });
            }, 150);
          }
          if (targetCallId) {
            void acceptCallSilently(targetCallId, optimistic, { micPermissionOverride: "granted", preferOffscreen: true });
          }
        }
        sendResponse?.({ ok: true });
      })().catch(() => {
        sendResponse?.({ ok: false });
      });
      return true;
    }
    if (type === EXTENSION_CALL_OWNER_MESSAGE) {
      if ((message as { query?: unknown }).query === true) {
        if (offscreenOwnedCallId) {
          sendResponse?.({ callId: offscreenOwnedCallId });
          return true;
        }
        void chrome.storage.session
          .get(EXTENSION_OFFSCREEN_OWNER_SESSION_KEY)
          .then((stored) => {
            const persisted = stored[EXTENSION_OFFSCREEN_OWNER_SESSION_KEY];
            offscreenOwnedCallId = typeof persisted === "string" && persisted.length > 0 ? persisted : null;
            sendResponse?.({ callId: offscreenOwnedCallId });
          })
          .catch(() => sendResponse?.({ callId: null }));
        return true;
      }
      sendResponse?.({ ok: false });
      return true;
    }
    if (type === EXTENSION_CALL_KEY_SYNC_MESSAGE) {
      if (!isWebOriginUrl(sender.tab?.url)) {
        sendResponse?.({ ok: false });
        return true;
      }
      const rawKeyRecord = (message as { keyRecord?: unknown }).keyRecord;
      void Promise.all([
        chrome.storage.local.get(APP_LOCK_SYNC_KEY).catch(() => ({}) as Record<string, unknown>),
        chrome.storage.local.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => undefined),
      ])
        .then(async ([lockStored]) => {
          const lockHint = asAppLockSyncHint(lockStored[APP_LOCK_SYNC_KEY]);
          if (lockHint?.locked === true || unifiedState.appLock.locked) {
            await chrome.storage.session.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => undefined);
            sendResponse?.({ ok: false });
            return;
          }
          if (rawKeyRecord === null) {
            await chrome.storage.session.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => undefined);
            sendResponse?.({ ok: true });
            return;
          }
          const keyRecord = asExtensionCallKeyRecord(rawKeyRecord);
          if (!keyRecord) {
            await chrome.storage.session.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => undefined);
            sendResponse?.({ ok: false });
            return;
          }
          await chrome.storage.session.set({ [EXTENSION_CALL_KEY_STORAGE_KEY]: keyRecord }).catch(() => undefined);
          sendResponse?.({ ok: true });
        })
        .catch(() => sendResponse?.({ ok: false }));
      return true;
    }
    if (type === OFFSCREEN_GET_KEY_MESSAGE) {
      // chrome.storage is intentionally unavailable inside offscreen documents. Only the bundled
      // offscreen document may ask the worker for the mirrored unlocked call key.
      if (sender.url !== chrome.runtime.getURL("offscreen.html")) {
        sendResponse?.({ ok: false, keyRecord: null });
        return true;
      }
      void Promise.all([
        chrome.storage.local.get(APP_LOCK_SYNC_KEY).catch(() => ({}) as Record<string, unknown>),
        chrome.storage.session.get(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => ({}) as Record<string, unknown>),
      ])
        .then(([lockStored, keyStored]) => {
          // Defense in depth: even if a mirror write raced in before the lock wipe landed,
          // the broker never serves the unlocked key while any synced hint says App Lock is
          // engaged. The mirror itself is wiped by fazer-sync the moment the lock engages.
          const lockHint = asAppLockSyncHint(lockStored[APP_LOCK_SYNC_KEY]);
          if (lockHint?.locked === true || unifiedState.appLock.locked) {
            void chrome.storage.session.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => undefined);
            sendResponse?.({ ok: false, keyRecord: null });
            return;
          }
          sendResponse?.({ ok: true, keyRecord: keyStored[EXTENSION_CALL_KEY_STORAGE_KEY] ?? null });
        })
        .catch(() => {
          sendResponse?.({ ok: false, keyRecord: null });
        });
      return true;
    }
    if (type === OFFSCREEN_CALL_STATE_MESSAGE) {
      if (sender.url !== chrome.runtime.getURL("offscreen.html")) {
        sendResponse?.({ ok: false });
        return true;
      }
      const rawCallId = (message as { callId?: unknown }).callId;
      const callId = asValidCallId(rawCallId);
      const state = asCallIslandState((message as { state?: unknown }).state);
      if (!callId) {
        sendResponse?.({ ok: false });
        return true;
      }
      if (state) {
        callStateTouchedSinceWorkerStart = true;
        noteActiveCallState(state);
        activeCallState = state;
        callOwnerTabId = null;
        persistActiveCallState();
        void broadcastCallState(state);
      }
      if ((message as { terminal?: unknown }).terminal === true) {
        const terminalReason = (message as { reason?: unknown }).reason;
        lastOffscreenTerminalReason = typeof terminalReason === "string" ? terminalReason : "ended";
        void markCallsEnded([callId]);
        if (activeCallState?.callId === callId) {
          activeCallState = null;
          activeCallRingStartedAt = null;
          persistActiveCallState();
          void broadcastCallState(null);
        }
        void clearOffscreenCallOwner(callId);
        void sendCallEndedToOrbTabs(callId);
      }
      sendResponse?.({ ok: true });
      return true;
    }
    if (type === CALL_STATE_QUERY_MESSAGE) {
      if (!isTrustedControlSender(sender)) {
        sendResponse?.({ state: null });
        return true;
      }
      // While App Lock is engaged, caller metadata is never exposed to any surface. The
      // persisted sync hint is checked too, so a restarted worker whose unified state hasn't
      // hydrated yet still fails closed.
      void (async () => {
        const lockStored = await chrome.storage.local
          .get(APP_LOCK_SYNC_KEY)
          .catch(() => ({}) as Record<string, unknown>);
        const lockHint = asAppLockSyncHint(lockStored[APP_LOCK_SYNC_KEY]);
        if (lockHint?.locked === true || unifiedState.appLock.locked) {
          sendResponse?.({ state: null });
          return;
        }
        if (activeCallState) {
          sendResponse?.({ state: activeCallState });
          return;
        }
        const stored = await readPersistedCallState();
        activeCallState = stored.state;
        activeCallRingStartedAt = stored.ringStartedAt;
        callOwnerTabId = stored.ownerTabId;
        sendResponse?.({ state: stored.state });
      })().catch(() => {
        sendResponse?.({ state: null });
      });
      return true;
    }
    if (type === CALL_STATE_MESSAGE) {
      callStateTouchedSinceWorkerStart = true;
      // Only a Fazer tab (fazer-sync.js) may publish call state; content tabs receive it.
      const fromFazer =
        typeof sender.tab?.id === "number" &&
        typeof sender.tab?.url === "string" &&
        isWebOriginUrl(sender.tab.url);
      if (!fromFazer) return;
      const senderTabId = sender.tab?.id ?? null;
      void applyPublishedCallState((message as { state?: unknown }).state, senderTabId)
        .then((result) => {
          sendResponse?.(result);
        })
        .catch(() => {
          sendResponse?.({ ok: false });
        });
      return true;
    }
    if (type === CALL_ENDED_SYNC_MESSAGE) {
      // Terminal ids propagated from the web ledger through the fazer-sync bridge. Only a real
      // Fazer tab may blocklist calls - the ledger gates every resurrection path, so a forged
      // entry would suppress a live call's orb pill for as long as the id is remembered.
      const fromFazer =
        typeof sender.tab?.id === "number" &&
        typeof sender.tab?.url === "string" &&
        isWebOriginUrl(sender.tab.url);
      if (!fromFazer) return;
      const rawIds = (message as { callIds?: unknown }).callIds;
      const callIds = Array.isArray(rawIds) ? rawIds.map((id) => asValidCallId(id)).filter((id): id is string => id !== null) : [];
      void endedCallIdsReady
        .then(() => markCallsEnded(callIds))
        .then(() => {
          sendResponse?.({ ok: true });
        })
        .catch(() => {
          sendResponse?.({ ok: false });
        });
      return true;
    }
    if (type === FAZER_UNIFIED_GET) {
      const extUrl = chrome.runtime.getURL("");
      const fromFazer = typeof sender.tab?.url === "string" && isWebOriginUrl(sender.tab.url);
      const fromExtPage = typeof sender.url === "string" && sender.url.startsWith(extUrl);
      if (!fromFazer && !fromExtPage) {
        sendResponse?.({ ok: false });
        return true;
      }
      const force = (message as { force?: unknown }).force === true;
      void unifiedReady
        .then(async () => {
          const snapshot = unifiedState;
          if (force) {
            const refreshed = await syncUnifiedFromServer({ force: true });
            sendResponse?.({ ok: true, state: refreshed });
            return;
          }
          sendResponse?.({ ok: true, state: snapshot });
          void syncUnifiedFromServer();
        })
        .catch(() => sendResponse?.({ ok: false }));
      return true;
    }
    if (type === FAZER_UNIFIED_PATCH) {
      const fromFazer =
        typeof sender.tab?.id === "number" &&
        typeof sender.tab?.url === "string" &&
        isWebOriginUrl(sender.tab.url);
      const fromExtPage = typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL(""));
      if (!fromFazer && !fromExtPage) {
        sendResponse?.({ ok: false });
        return true;
      }
      const rawPatch = (message as { patch?: unknown }).patch;
      const patch = (typeof rawPatch === "object" && rawPatch !== null ? rawPatch : {}) as FazerUnifiedStatePatch;
      const stateBeforePatch = unifiedState;
      void commitUnifiedPatch(patch)
        .then((state) => {
          sendResponse?.({ ok: true, state });
          // Lifecycle pushes re-send the same auth/lock/mode on every focus or unlock event; only a
          // real edge (mode switch, sign-in, unlock) is worth a forced server read. The mode edge is
          // judged on the post-commit diff, so an ignored or stale intent can never force a sync.
          if (
            state.networkMode !== stateBeforePatch.networkMode ||
            shouldForceSyncOnPatch(stateBeforePatch, patch)
          ) {
            void syncUnifiedFromServer({ force: true, mode: state.networkMode });
          }
        })
        .catch(() => sendResponse?.({ ok: false }));
      return true;
    }
    if (type === FAZER_BALANCE_INVALIDATE) {
      const extUrl = chrome.runtime.getURL("");
      const fromFazer = typeof sender.tab?.url === "string" && isWebOriginUrl(sender.tab.url);
      const fromExtPage = typeof sender.url === "string" && sender.url.startsWith(extUrl);
      if (!fromFazer && !fromExtPage) {
        sendResponse?.({ ok: false });
        return true;
      }
      const rawMode = (message as { networkMode?: unknown }).networkMode;
      const mode: SyncNetworkMode =
        rawMode === "testnet" || rawMode === "mainnet" ? rawMode : unifiedState.networkMode;
      void commitUnifiedPatch({ wallets: { [mode]: null }, etag: null })
        .then(() => syncUnifiedFromServer({ force: true, mode }))
        .then((state) => sendResponse?.({ ok: true, state }))
        .catch(() => sendResponse?.({ ok: false }));
      return true;
    }
    if (type === FAZER_API_PROXY_REQUEST) {
      const fromIframeHost = isIframeHostSenderUrl(sender.url, chrome.runtime.getURL(""));
      if (!fromIframeHost) {
        sendResponse?.({ ok: false, status: 403, data: { error: { code: "FORBIDDEN", message: "Extension host page required" } }, etag: null });
        return true;
      }
      void handleProxyRequest(message as { method?: unknown; path?: unknown; headers?: unknown; body?: unknown })
        .then((result) => sendResponse?.(result))
        .catch(() => sendResponse?.({ ok: false, status: 503, data: null, etag: null }));
      return true;
    }
    if (type === CALL_ACTION_MESSAGE && isCallActionMessage(message)) {
      if (!orbControlSenderAllowed(sender)) {
        sendResponse?.({ ok: false });
        return true;
      }
      // Mute / End pressed on another site. Prefer the persisted single owner exactly; only an
      // unknown or dead owner falls back to a redundant fan-out, which non-owners ignore. End is
      // deliberately broader because a stale ownership record must never strand a live call.
      const action = message.action;
      const callId =
        message.callId === undefined || message.callId === null
          ? asValidCallId(activeCallState?.callId)
          : asValidCallId(message.callId);
      void (async () => {
        // While App Lock is engaged, only hangup still runs - nothing else may steer a call.
        // The persisted sync hint is checked so a restarted worker fails closed too.
        const lockStored = await chrome.storage.local
          .get(APP_LOCK_SYNC_KEY)
          .catch(() => ({}) as Record<string, unknown>);
        const lockHint = asAppLockSyncHint(lockStored[APP_LOCK_SYNC_KEY]);
        if ((lockHint?.locked === true || unifiedState.appLock.locked) && action !== "END") {
          sendResponse?.({ ok: false });
          return;
        }
        if (action === "TOGGLE_MUTE" && (!callId || activeCallState?.callId !== callId)) {
          // Mute only exists while this exact call is live on the worker; anything else is dropped.
          sendResponse?.({ ok: false });
          return;
        }
        if (callId && (action === "TOGGLE_MUTE" || action === "END")) {
          const persistedOffscreenOwner = await getPersistedOffscreenCallOwner();
          const offscreenIsOwner = persistedOffscreenOwner === callId;
          const controlMessage = { type: OFFSCREEN_CONTROL_CALL_MESSAGE, callId, action };
          const sendOwnerControlInOrder = () => {
            // Join any creation already in flight: an End pressed during offscreen startup must
            // arrive after the listener exists, not vanish into the pre-creation race window.
            void ensureOffscreenDocument().then((ready) => {
              if (!ready) return;
              void chrome.runtime.sendMessage(controlMessage).catch(() => { });
            });
          };
          if (offscreenIsOwner) sendOwnerControlInOrder();

          let deliveredToWebOwner = false;
          if (!offscreenIsOwner && callOwnerTabId !== null) {
            try {
              await chrome.tabs.sendMessage(callOwnerTabId, { type: CALL_ACTION_MESSAGE, action, callId });
              deliveredToWebOwner = true;
            } catch {
              // Owner records can outlive a tab. The guarded fan-out below is the recovery path.
            }
          }

          if (action === "END" || (!offscreenIsOwner && !deliveredToWebOwner)) {
            if (!offscreenIsOwner && persistedOffscreenOwner === null && (await hasOffscreenDocument())) {
              void chrome.runtime.sendMessage(controlMessage).catch(() => { });
            }
            const fazerTabIds = await findFazerTabIds();
            await Promise.all(
              fazerTabIds.map((tabId) =>
                chrome.tabs.sendMessage(tabId, { type: CALL_ACTION_MESSAGE, action, callId }).catch(() => undefined),
              ),
            );
          }
        }
        if (callId && action === "END") {
          // Hangup is terminal at the press, not whenever a media owner happens to answer. Ledger
          // the id, clear orb/worker state immediately, and end the server row best-effort so a
          // lost owner or restarted worker can never strand a ringing/active call.
          void markCallsEnded([callId]);
          if (activeCallState?.callId === callId) {
            activeCallState = null;
            activeCallRingStartedAt = null;
            persistActiveCallState();
            void broadcastCallState(null);
          }
          void sendCallEndedToOrbTabs(callId);
          void globalThis.fetch(`${WEB_ORIGIN}/api/chat/calls/${callId}/end`, {
            method: "POST",
            credentials: "include",
            cache: "no-store",
          }).catch(() => { });
        }
        sendResponse?.({ ok: true });
      })().catch(() => {
        sendResponse?.({ ok: false });
      });
      return true;
    }
    if (type === ORB_ACCEPT_CALL_MESSAGE) {
      if (!orbControlSenderAllowed(sender)) {
        sendResponse?.({ ok: false, opened: false });
        return true;
      }
      const rawCallId = (message as { callId?: unknown }).callId;
      const callId = asValidCallId(rawCallId);
      const handle = (message as { handle?: unknown }).handle;
      const avatar = (message as { avatar?: unknown }).avatar;
      const ringStartedAtMs = (message as { ringStartedAtMs?: unknown }).ringStartedAtMs;
      void (async () => {
        await initialCallStateReady;
        // Accepting activates the microphone, so the message alone never suffices: the worker
        // itself must be holding a ringing incoming call with this exact id. A crafted accept for
        // a call that is not ringing - or never existed - dies here, before any media path opens.
        if (!callId || activeCallState?.callId !== callId || activeCallState.phase !== "incoming") {
          sendResponse?.({ ok: false, opened: false });
          return;
        }
        const knownPeer = activeCallState?.callId === callId ? activeCallState : null;
        const result = await acceptCallSilently(callId, {
          handle: typeof handle === "string" && handle.length > 0 ? handle : knownPeer?.peerHandle || knownPeer?.peerName || null,
          avatar: typeof avatar === "string" && avatar.length > 0 ? avatar : knownPeer?.peerAvatar ?? null,
          ringStartedAtMs: typeof ringStartedAtMs === "number" && Number.isFinite(ringStartedAtMs) ? ringStartedAtMs : null,
        });
        sendResponse?.(result);
      })().catch(() => {
        sendResponse?.({ ok: false, opened: false });
      });
      return true;
    }
    if (type === ORB_DECLINE_CALL_MESSAGE) {
      // Decline hangs up a real ringing call, so it obeys the same sender trust, rate limit and
      // tracked-call validation as every other orb control - a hostile page must never hang up
      // on the user's callers by steering the surface.
      if (!orbControlSenderAllowed(sender)) {
        sendResponse?.({ declined: false });
        return true;
      }
      const rawCallId = (message as { callId?: unknown }).callId;
      const callId = asValidCallId(rawCallId);
      void (async () => {
        await initialCallStateReady;
        if (!callId || activeCallState?.callId !== callId) {
          sendResponse?.({ declined: false });
          return;
        }
        void sendCallEndedToOrbTabs(callId);
        // A decline is terminal the moment the user presses it: blocklist the id immediately so
        // no lingering snapshot can resurrect the ring while the decline request is in flight.
        void markCallsEnded([callId]);
        // Silent decline straight from the worker: zero tab switching, zero navigation.
        void globalThis
          .fetch(`${WEB_ORIGIN}/api/chat/calls/${callId}/decline`, {
            method: "POST",
            credentials: "include",
            cache: "no-store",
          })
          .then((res) => {
            if (res.ok) return;
            // Legacy fallback: the same decline rides on the notifications poll route.
            const declineUrl = new URL("/api/notifications/latest", WEB_ORIGIN);
            declineUrl.searchParams.set("declineCall", callId);
            return globalThis.fetch(declineUrl.toString(), {
              method: "GET",
              credentials: "include",
              cache: "no-store",
              headers: { "x-fazer-orb-action": "decline" },
            });
          })
          .catch(() => { });
        sendResponse?.({ declined: true });
      })().catch(() => {
        sendResponse?.({ declined: false });
      });
      return true;
    }
  }
  const platform = sender.origin ? PAGES.get(sender.origin) : undefined;
  const isWebSender = Boolean(sender.origin && /^https?:\/\//.test(sender.origin));
  if (!sender.tab || !isWebSender) return;
  const view: PanelView | null =
    platform && isPay(message) && message.platform === platform
      ? { view: "pay", platform, handle: message.handle }
      : null;
  if (!view) return;
  // Chrome only opens the panel during the click that asked for it, so this comes first, unawaited.
  void openSidePanelForWindow(sender.tab.windowId, "in-message-open");
  const request: OpenRequest = { ...view, at: Date.now() };
  void chrome.storage.session.set({ [OPEN_KEY]: request });
});

const orbWatcher = createBackgroundNotificationWatcher({
  webOrigin: WEB_ORIGIN,
  getNetworkMode: () => unifiedState.networkMode,
  async getIdleState() {
    return chrome.idle.queryState(60);
  },
  async getState() {
    const stored = await chrome.storage.local.get(ORB_NOTIFY_STATE_KEY);
    return asOrbNotifyState(stored[ORB_NOTIFY_STATE_KEY]);
  },
  async setState(next) {
    await chrome.storage.local.set({ [ORB_NOTIFY_STATE_KEY]: next });
  },
  async setDebugState(debug) {
    await chrome.storage.local.set({ [ORB_NOTIFY_DEBUG_KEY]: debug });
  },
  onLog(event, data) {
    console.info("[Fazer Orb]", event, data);
  },
  fetchFn: async (input, init) => {
    const response = await globalThis.fetch.call(globalThis, input, init);
    if (response.status === 401 || response.status === 403) {
      const stored = await chrome.storage.local.get(SYNC_KEY).catch(() => null);
      const hint = asSyncHint(stored?.[SYNC_KEY]);
      if (hint.signedIn) {
        await chrome.storage.local.set({ [SYNC_KEY]: { ...hint, signedIn: false, updatedAt: Date.now() } }).catch(() => { });
      }
      await wipeExtensionCallSecrets();
    }
    return response;
  },
  getActiveTabId: findMountableActiveTabId,
  isCallEnded: (callId) => isCallIdEnded(callId),
  async sendToTab(tabId, message) {
    return (await deliverOrbItems(tabId, message.items)).ok;
  },
  async onCallEnded(callId, reason) {
    const matchesCurrentCall = !callId || activeCallState?.callId === callId;
    if (reason === "ringing-ended") {
      // Ringing can end because the call was accepted, not only because it terminated. Never clear
      // a matching connecting/active snapshot on this signal; it is owned by the web call context.
      const matchingPostRingState =
        activeCallState !== null &&
        matchesCurrentCall &&
        (activeCallState.phase === "connecting" || activeCallState.phase === "encrypting" || activeCallState.phase === "active");
      if (
        activeCallState &&
        matchesCurrentCall &&
        (activeCallState.phase === "incoming" || activeCallState.phase === "outgoing")
      ) {
        clearActiveCallStateEverywhere();
      }
      await sendCallEndedToOrbTabs(callId, matchingPostRingState ? { preserveLiveCall: true } : undefined);
      return;
    }

    // liveCallId disappearing is terminal for ringing, connecting, and active calls alike.
    // The server ledger just proved it, so the id is blocklisted even if no Fazer tab is open.
    if (callId) void markCallsEnded([callId]);
    if (callId && offscreenOwnedCallId === callId) {
      void chrome.runtime.sendMessage({ type: OFFSCREEN_CLOSE_MESSAGE }).catch(() => { });
      void clearOffscreenCallOwner(callId);
    }
    if (activeCallState && matchesCurrentCall) {
      clearActiveCallStateEverywhere();
    }
    await sendCallEndedToOrbTabs(callId);
  },
});

const activeCallPoller = createActiveCallPoller({
  webOrigin: WEB_ORIGIN,
  fetchFn: globalThis.fetch.bind(globalThis),
  async getIdleState() {
    return chrome.idle.queryState(60);
  },
  async isSignedIn() {
    const stored = await chrome.storage.local.get(SYNC_KEY).catch(() => null);
    return asSyncHint(stored?.[SYNC_KEY]).signedIn;
  },
  getCurrentCall: () => ({ state: activeCallState, ownerTabId: callOwnerTabId }),
  isCallEnded: (callId) => isCallIdEnded(callId),
  async publishRinging(state) {
    await endedCallIdsReady;
    // The server says this user has one live call, but a locally ranked live/owned state always
    // outranks a worker discovery. The poller therefore introduces rings only into an idle worker.
    if (activeCallState) return false;
    const result = await applyPublishedCallState(state, null);
    return result.ok === true && result.blocked !== true;
  },
  async clearWorkerRinging(callId) {
    // A previously live ringing row disappearing from /active is terminal for a ring the worker
    // itself introduced. Ledger it through the same shared path as notification-observed endings.
    callPushDiscoveryUntil = 0;
    await markCallsEnded([callId]);
    kickPollLoop();
  },
  async onAuthoritativeEmpty() {
    // A push-delivered incoming-call toast can outlive a caller hangup when the call-ended push
    // is delayed or coalesced by FCM. Once /active authoritatively confirms call: null during the
    // push-discovery window, dismiss any lingering call toast on orb tabs immediately.
    if (callPushDiscoveryUntil <= 0) return;
    callPushDiscoveryUntil = 0;
    kickPollLoop();
    await sendCallEndedToOrbTabs(null);
  },
  async syncLiveCall(live) {
    await endedCallIdsReady;
    if (isCallIdEnded(live.callId)) return;
    if (activeCallState && activeCallState.callId !== live.callId) return;
    if (activeCallState) {
      const existingRank = callPhaseRank(activeCallState.phase);
      const liveRank = callPhaseRank(live.phase);
      if (liveRank < existingRank) return;
    }
    const existingSameCall = activeCallState?.callId === live.callId ? activeCallState : null;
    const merged: CallIslandState = {
      ...(existingSameCall ?? {}),
      ...live,
      muted: existingSameCall?.muted ?? false,
    };
    delete merged.errorLabel;
    callStateTouchedSinceWorkerStart = true;
    noteActiveCallState(merged);
    activeCallState = merged;
    persistActiveCallState();
    void broadcastCallState(merged);
    kickPollLoop();
  },
  async onUnauthorized() {
    const stored = await chrome.storage.local.get(SYNC_KEY).catch(() => null);
    const hint = asSyncHint(stored?.[SYNC_KEY]);
    if (hint.signedIn) {
      await chrome.storage.local.set({ [SYNC_KEY]: { ...hint, signedIn: false, updatedAt: Date.now() } }).catch(() => { });
    }
    await wipeExtensionCallSecrets();
  },
  onLog(event, data) {
    console.info("[Fazer Orb]", event, data);
  },
});

// Harness-only probes exist only in non-production builds: a shipped worker must never expose
// call/orb internals to any page that reaches the worker's global scope.
if (!isProd) {
  // Harness-only handle mirroring the existing __fazerTestOrbNotify probe pattern.
  (globalThis as Record<string, unknown>).__fazerTestOrbPoll = (opts?: { force?: boolean; throttled?: boolean }) =>
    orbWatcher.poll(opts);
  (globalThis as Record<string, unknown>).__fazerTestActiveCallPoll = () => activeCallPoller.poll();
  (globalThis as Record<string, unknown>).__fazerTestAcceptCall = (
    callId: string | null,
    optimistic: { handle?: string | null; avatar?: string | null; ringStartedAtMs?: number | null } = {},
  ) => acceptCallSilently(callId, optimistic);
  // Harness-only probes sharing the exact production pipelines so Chromium verification exercises
  // real validation, blocklist, persistence, and broadcast logic rather than a parallel copy.
  (globalThis as Record<string, unknown>).__fazerTestPublishCallState = (state: unknown) =>
    applyPublishedCallState(state, null);
  (globalThis as Record<string, unknown>).__fazerTestMarkCallsEnded = (callIds: readonly string[]) =>
    markCallsEnded(callIds);
  (globalThis as Record<string, unknown>).__fazerTestActiveCallState = () => activeCallState;
  (globalThis as Record<string, unknown>).__fazerTestOffscreenControl = (callId: string, action: "TOGGLE_MUTE" | "END") =>
    sendOffscreenMessage({ type: OFFSCREEN_CONTROL_CALL_MESSAGE, callId, action });
  (globalThis as Record<string, unknown>).__fazerTestHasOffscreenDocument = () => hasOffscreenDocument();
  (globalThis as Record<string, unknown>).__fazerTestOffscreenOwner = () => offscreenOwnedCallId;
  (globalThis as Record<string, unknown>).__fazerTestAcceptAttempts = (callId: string) => acceptAttemptCounts.get(callId) ?? 0;
  (globalThis as Record<string, unknown>).__fazerTestAcceptAttemptLog = () => [...acceptAttemptLog];
  (globalThis as Record<string, unknown>).__fazerTestOffscreenTerminalReason = () => lastOffscreenTerminalReason;
  (globalThis as Record<string, unknown>).__fazerTestOffscreenStartFailure = () => lastOffscreenStartFailure;
  (globalThis as Record<string, unknown>).__fazerTestOffscreenDebug = async () => {
    const documentOpen = await hasOffscreenDocument();
    if (!documentOpen) return { documentOpen, active: false, hasPeerConnection: false };
    const response = (await sendOffscreenMessage({ type: OFFSCREEN_DEBUG_MESSAGE }, 1)) as
      | { ok?: boolean; debug?: Record<string, unknown> }
      | null;
    return { documentOpen, ...(response?.debug ?? { active: false, hasPeerConnection: false }) };
  };
}

async function wipeChatKeyMaterialOnAppLock(): Promise<void> {
  await chrome.storage.session.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => { });
  await chrome.storage.local.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => { });
  try {
    if (await hasOffscreenDocument()) {
      await chrome.runtime.sendMessage({ type: OFFSCREEN_WIPE_KEYS_MESSAGE }).catch(() => { });
    }
  } catch {
    // Best-effort offscreen wipe when App Lock engages.
  }
}

async function wipeExtensionCallSecrets(): Promise<void> {
  // The E2EE key is account-bound and must be wiped on sign-out. The browser's microphone
  // permission is profile-level rather than account-bound, so its durable hint stays accurate
  // across accounts and sign-in never needs a redundant permission popup.
  await chrome.storage.session.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => { });
  await chrome.storage.local.remove(EXTENSION_CALL_KEY_STORAGE_KEY).catch(() => { });
  try {
    if (await hasOffscreenDocument()) {
      await chrome.runtime.sendMessage({ type: OFFSCREEN_CLOSE_MESSAGE }).catch(() => { });
    }
  } catch {
    // The offscreen close below is still idempotent.
  }
  await clearOffscreenCallOwner(offscreenOwnedCallId);
  await closeOffscreenDocument();
}

// --- Open-only sync: Web Push wakes instantly, UI opens and explicit actions pull on demand ---
//
// Vercel Fluid Active CPU pricing makes every idle invocation cost money. There is deliberately
// no periodic work at all: encrypted Web Push performs instant wakeups, opening an extension page
// syncs once via FAZER_UNIFIED_GET, and explicit actions force a refresh. A call that is ringing
// or connected is the one exception that keeps the 2-4s fast cadence.

function liveCallFastPathActive(): boolean {
  return Date.now() < callPushDiscoveryUntil || (activeCallState !== null && activeCallState.phase !== "ended");
}

// Tab presence fails open (true) until the first asynchronous computation so a cold worker
// never skips its startup poll; chrome.tabs events force a refresh sooner than the cache TTL.
let hasRelevantTab = true;
let tabPresenceComputedAt = 0;
let tabPresenceRefreshPromise: Promise<void> | null = null;

async function refreshTabPresence(force = false): Promise<void> {
  if (!force && tabPresenceComputedAt > 0 && Date.now() - tabPresenceComputedAt < ORB_TAB_PRESENCE_CACHE_MS) return;
  if (tabPresenceRefreshPromise) return tabPresenceRefreshPromise;
  tabPresenceRefreshPromise = (async () => {
    const tabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
    hasRelevantTab = anyPollingRelevantTab(tabs, WEB_ORIGIN);
    tabPresenceComputedAt = Date.now();
  })().finally(() => {
    tabPresenceRefreshPromise = null;
  });
  return tabPresenceRefreshPromise;
}

function pollingPaused(): boolean {
  return shouldPauseIdlePolling(unifiedState, hasFocusedWindow, {
    hasRelevantTab,
    hasLiveCall: liveCallFastPathActive(),
  });
}

let pollLoopTimer: ReturnType<typeof setTimeout> | null = null;

// The poll loop exists only for the live-call fast path; idle state never schedules a tick.
function runPollLoopTick(): void {
  if (pollingPaused()) return;
  if (!liveCallFastPathActive()) return;
  void activeCallPoller.poll();
  void orbWatcher.poll();
}

function schedulePollLoop(): void {
  if (pollLoopTimer !== null) {
    clearTimeout(pollLoopTimer);
    pollLoopTimer = null;
  }
  // Idle state has no timer whatsoever. Push wakeups and UI opens own all polling.
  if (!liveCallFastPathActive()) return;
  const wakeMs = activeCallPoller.intervalMs();
  pollLoopTimer = setTimeout(() => {
    pollLoopTimer = null;
    void refreshTabPresence(false);
    runPollLoopTick();
    schedulePollLoop();
  }, wakeMs);
}

/** Re-evaluates the loop cadence immediately when call state flips in either direction. */
function kickPollLoop(): void {
  schedulePollLoop();
}

// Drop any alarm an older build persisted: polling is open-only now.
void chrome.alarms?.clear(ORB_POLL_ALARM);
void unifiedReady.then(async () => {
  await refreshTabPresence(true).catch(() => { });
  // A worker start never polls on its own: pushes wake it, UI opens and explicit actions pull.
  ensureStoredExtensionPushWhenUnlocked();
  schedulePollLoop();
});

const ringExpiryCheckInFlight = new Set<string>();

// Hard live-call TTLs: even if a terminal push, SSE event, or storage write is missed, a ring
// pill can never survive beyond 45 seconds and an active call can never survive beyond 5 minutes.
setInterval(() => {
  if (!activeCallState) return;
  if (activeCallState.phase === "incoming" || activeCallState.phase === "outgoing") {
    if (activeCallRingStartedAt === null) {
      activeCallRingStartedAt = Date.now();
      persistActiveCallState();
      return;
    }
    if (Date.now() - activeCallRingStartedAt < ORB_CALL_RING_MS) return;
    const endedCallId = activeCallState.callId;
    if (ringExpiryCheckInFlight.has(endedCallId)) return;
    ringExpiryCheckInFlight.add(endedCallId);
    void (async () => {
      try {
        // The local ring clock is only a fallback. Before calling it terminal, ask the canonical
        // server route once: another tab may have accepted while this worker missed the publish.
        // Joining an already-started request is not enough: it may have begun before the other
        // surface accepted. A fresh request after that in-flight response is the authoritative check.
        await activeCallPoller.pollFresh();
        const current = activeCallState;
        if (!current || current.callId !== endedCallId) return;
        if (current.phase !== "incoming" && current.phase !== "outgoing") return;
        if (activeCallRingStartedAt === null || Date.now() - activeCallRingStartedAt < ORB_CALL_RING_MS) return;
        // A ring that outlives the server's accept window is terminal by definition; ledger it so the
        // same call can never reappear from a stale snapshot, even after a reload minutes later.
        void markCallsEnded([endedCallId]);
        clearActiveCallStateEverywhere();
        kickPollLoop();
        void sendCallEndedToOrbTabs(endedCallId);
      } finally {
        ringExpiryCheckInFlight.delete(endedCallId);
      }
    })().catch(() => { });
    return;
  }
  if (
    activeCallState.phase === "active" &&
    activeCallState.startedAtMs !== null &&
    Date.now() - activeCallState.startedAtMs >= ORB_CALL_MAX_DURATION_MS
  ) {
    const endedCallId = activeCallState.callId;
    void markCallsEnded([endedCallId]);
    clearActiveCallStateEverywhere();
    kickPollLoop();
    void sendCallEndedToOrbTabs(endedCallId);
  }
}, 1_000);

/** Re-registers the dynamic orb content script for whatever site prefs are currently stored. */
async function resyncOrbSites(): Promise<void> {
  const stored = (await chrome.storage.local.get(ORB_SITES_KEY).catch(() => ({}))) as Record<string, unknown>;
  await syncDynamicOrbScripts(asOrbSitesPrefs(stored[ORB_SITES_KEY]), chrome.scripting, WEB_ORIGIN);
}

chrome.runtime.onInstalled?.addListener(() => {
  void purgeLocalOriginsFromStorage(chrome.storage.local, WEB_ORIGIN);
  void chrome.alarms?.clear(ORB_POLL_ALARM);
  void resyncOrbSites();
});
chrome.runtime.onStartup?.addListener(() => {
  void purgeLocalOriginsFromStorage(chrome.storage.local, WEB_ORIGIN);
  void chrome.alarms?.clear(ORB_POLL_ALARM);
  void resyncOrbSites();
});
chrome.tabs?.onCreated.addListener(() => {
  void refreshTabPresence(true);
});
chrome.tabs?.onUpdated.addListener((_tabId, changeInfo) => {
  if (typeof changeInfo.url === "string" || changeInfo.status === "loading") {
    void refreshTabPresence(true);
  }
});
/**
 * Forced wakeup reserved for explicit user actions (sign-in, network-mode switch, balance
 * invalidate). Tab switches and window focus no longer reach the server on their own.
 */
function runCoalescedWakeSync(opts?: { force?: boolean }): void {
  if (pollingPaused()) return;
  void activeCallPoller.poll();
  void orbWatcher.poll({ throttled: !opts?.force });
  void syncUnifiedFromServer();
}

chrome.tabs?.onActivated.addListener((activeInfo) => {
  void refreshTabPresence(true);
  // Keep the universal call island in sync across tab switches. Null is meaningful here:
  // terminal events only reach previously active tabs, so a newly focused tab must explicitly
  // clear any stale pill DOM it still carries from before the transition.
  void chrome.tabs
    .sendMessage(activeInfo.tabId, { type: CALL_STATE_MESSAGE, state: activeCallState })
    .catch(() => { });
});
chrome.tabs?.onRemoved.addListener((tabId) => {
  void pendingMicAcceptReady.then(async () => {
    if (tabId === activeWebMicPermissionTabId) activeWebMicPermissionTabId = null;
    if (tabId === activeMicPermissionTabId) {
      activeMicPermissionTabId = null;
      if (pendingMicAccept) {
        // Closing the helper before granting is an abandoned accept, not a connecting call.
        const abandoned = pendingMicAccept;
        await clearPendingMicAccept();
        void restorePendingMicAcceptRing(abandoned.callId);
      }
    }
    if (tabId !== callOwnerTabId) return;
    callOwnerTabId = null;
    if (activeCallState) {
      activeCallState = null;
      persistActiveCallState();
      void broadcastCallState(null);
    }
  }).catch(() => { });
});
chrome.windows?.onRemoved.addListener((windowId) => {
  void pendingMicAcceptReady.then(async () => {
    if (windowId === activeWebMicPopupWindowId) activeWebMicPopupWindowId = null;
    if (windowId !== activeMicPopupWindowId) return;
    activeMicPopupWindowId = null;
    if (!pendingMicAccept) return;
    const abandoned = pendingMicAccept;
    await clearPendingMicAccept();
    void restorePendingMicAcceptRing(abandoned.callId);
  }).catch(() => { });
});
let focusBurstTimers: ReturnType<typeof setTimeout>[] = [];

function clearFocusBurstTimers(): void {
  for (const timer of focusBurstTimers) clearTimeout(timer);
  focusBurstTimers = [];
}

chrome.windows?.onFocusChanged.addListener((windowId) => {
  hasFocusedWindow = windowId !== chrome.windows.WINDOW_ID_NONE;
  if (hasFocusedWindow) {
    clearFocusBurstTimers();
    if (pollingPaused()) return;
    // Multi-step focus bursts are strictly reserved for an active/ringing live call; idle window
    // focus never fans out extra polling waves and never syncs on its own.
    if (liveCallFastPathActive()) {
      const jitterMs = computeResumeJitterMs(3_000);
      focusBurstTimers = ORB_FOCUS_BURST_DELAYS_MS.map((delayMs) =>
        setTimeout(() => {
          if (pollingPaused() || !liveCallFastPathActive()) return;
          void activeCallPoller.poll();
          void orbWatcher.poll({ force: true });
        }, delayMs + jitterMs),
      );
    }
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (FLOATING_KEY in changes) {
    orbHidden = asFloatingPrefs(changes[FLOATING_KEY].newValue).hidden === true;
  }
  if (ORB_SITES_KEY in changes) void resyncOrbSites();
  if (APP_LOCK_SYNC_KEY in changes) {
    const lockHint = asAppLockSyncHint(changes[APP_LOCK_SYNC_KEY].newValue);
    if (lockHint) {
      const lockPatch: FazerUnifiedStatePatch = { appLock: { locked: lockHint.locked, updatedAt: lockHint.updatedAt } };
      // This storage hint can win the unlock race before the tab's FAZER_UNIFIED_PATCH arrives;
      // apply the same edge gate so exactly one unlock forces a sync.
      if (shouldForceSyncOnPatch(unifiedState, lockPatch)) {
        void commitUnifiedPatch(lockPatch).then(() => syncUnifiedFromServer({ force: true, mode: unifiedState.networkMode }));
      } else {
        void commitUnifiedPatch(lockPatch);
      }
    }
    if (lockHint?.locked === true) {
      void wipeChatKeyMaterialOnAppLock();
    }
  }
  if (!(SYNC_KEY in changes)) return;
  const hint = asSyncHint(changes[SYNC_KEY].newValue);
  if (hint.updatedAt === unifiedState.updatedAt) return;
  const wasSignedIn = unifiedState.auth.authenticated;
  const prevMode = unifiedState.networkMode;
  void unifiedReady.then(async () => {
    if (
      hint.updatedAt > unifiedState.updatedAt &&
      (hint.signedIn !== unifiedState.auth.authenticated ||
        hint.networkMode !== unifiedState.networkMode ||
        hint.theme !== unifiedState.theme.mode ||
        hint.palette !== unifiedState.theme.palette)
    ) {
      await commitUnifiedPatch({
        auth: { authenticated: hint.signedIn },
        networkMode: hint.networkMode,
        theme: { mode: hint.theme, palette: hint.palette },
      });
    }
  });
  if (hint.signedIn) {
    const authOrModeChanged = !wasSignedIn || hint.networkMode !== prevMode;
    if (authOrModeChanged) {
      activeCallPoller.resetBackoff();
      void orbWatcher.resetBackoff().then(() => runCoalescedWakeSync({ force: true }));
    }
    return;
  }
  // Sign-out must wipe the mirrored E2EE identity key and every extension-owned media resource.
  void wipeExtensionCallSecrets();
});
