declare const IS_PRODUCTION: boolean;

import { createOrbTamperWatch } from "./orb-tamper-watch.ts";
import { applyBrandVars, FAZER_LOGO_PALETTE, SURFACE_THEMES } from "./brand.ts";
import { DOT, payButtonFor, svg } from "./pay-button.ts";
import { X_SITE } from "./x-site.ts";
import { createXProfileWidget, xProfileFetchMessage } from "./x-profile-widget.ts";
import {
  asXProfilePayload,
  isXProfileInvalidateMessage,
  X_PROFILE_INVALIDATE_MESSAGE,
  xProfileHandleFromPath,
  type XProfileFetchResult,
} from "./x-profile-shared.ts";
import {
  asFloatingPrefs,
  asSheetSpot,
  asSyncHint,
  DEFAULT_SYNC_HINT,
  FLOATING_KEY,
  type FloatingPrefs,
  type FloatingSpot,
  SHEET_KEY,
  type SheetSpot,
  SYNC_KEY,
  type SyncHint,
} from "./messages.ts";
import {
  createOrbIdleController,
  GLOBAL_ORB_MARGIN,
  GLOBAL_ORB_SIZE,
  isXHost,
  shouldMountFloatingOrb,
} from "./orb-policy.ts";
import {
  bindOrbNotificationDom,
  createOrbCallPillController,
  createOrbNotificationPillDom,
  createOrbPillController,
  createOrbToastStackController,
  createOrbToastStackDom,
  createSyntheticOrbNotificationItem,
  isIncomingCallNotification,
  isOrbNotifyMessage,
  isTestOrbNotifyTrigger,
  NOTIFY_PILL_STYLE,
  ORB_ACCEPT_CALL_MESSAGE,
  ORB_CALL_ENDED_MESSAGE,
  ORB_DECLINE_CALL_MESSAGE,
  ORB_OPEN_URL_MESSAGE,
  resolveOrbNotificationRoute,
  type OrbNotificationItem,
} from "./orb-notifications.ts";
import {
  asCallIslandState,
  CALL_ACTION_MESSAGE,
  CALL_STATE_MESSAGE,
  CALL_STATE_QUERY_MESSAGE,
} from "./call-sync.ts";
import {
  addRuntimeMessageListener,
  addStorageChangedListener,
  extensionContextValid,
  extensionUrl,
  readLocalStorage,
  removeRuntimeMessageListener,
  removeStorageChangedListener,
  sendRuntimeMessage,
  writeLocalStorage,
} from "./extension-context.ts";
import {
  createOrbActiveResources,
  createSheetAliveWatch,
  isDocumentFullscreen,
  isFloatAliveMessage,
  ORB_CSP_FALLBACK_MESSAGE,
} from "./orb-lifecycle.ts";
import {
  asExtensionMode,
  EXT_MODE_KEY,
  isFloatingCloseMessage,
  isFloatingToggleMessage,
  ORB_OPEN_POPUP_MESSAGE,
  type ExtensionMode,
} from "./extension-mode.ts";

/** Website origin, injected at build time (FAZER_WEB_ORIGIN). */
declare const WEB_ORIGIN: string;

/**
 * Fazer across the web & on x.com: a persistent floating Fazer orb on top-level web pages (dimming to 50%
 * opacity after 10s idle while closed), plus an X profile Pay button when browsing x.com. What an orb
 * press opens follows the extension display mode (extension-mode.ts): the in-page floating sheet in
 * `floating` mode, the toolbar popup through the background worker in `popup` mode - never both at
 * once. The orb itself stays mounted either way for notifications and calls. The Fazer website holds
 * every wallet, key, and money flow.
 */

function initFloatingOrb(): void {
  const onX = isXHost(location.hostname);
  // Declared before createXProfileWidget so its initial getNetworkMode() read never hits the TDZ.
  let sync: SyncHint = DEFAULT_SYNC_HINT;

  // The Pay button, in a profile's row of round buttons (x-site.ts), strictly scoped to X.
  const pay = onX
    ? payButtonFor(X_SITE, teardown, {
        onBeforeOpen: closeSheet,
        // A direct-cookie payment inside the wizard settles server-side: tell the worker to drop
        // this profile's cached payload and refresh Zone B in place instead of waiting out the TTL.
        onAfterClose: () => {
          const handle = xProfileHandleFromPath(location.pathname);
          if (!handle) return;
          void sendRuntimeMessage({ type: X_PROFILE_INVALIDATE_MESSAGE, handle, networkMode: sync.networkMode });
          xProfileWidget?.invalidate({ handle, force: true });
        },
      })
    : null;

  // The X profile integration (x-profile-widget.ts): the address pill under a profile's handle and
  // the pending-funds card in the sidebar. It asks the worker once per handle per 2-minute TTL;
  // the worker's shared cache makes repeat views and tab switches free.
  const xProfileWidget = onX
    ? createXProfileWidget({
        sendRequest: async (handle, xUserId, networkMode, force) => {
          const response = (await sendRuntimeMessage(xProfileFetchMessage(handle, xUserId, networkMode, force))) as XProfileFetchResult | null;
          if (!response || typeof response !== "object") return null;
          return {
            ok: response.ok === true,
            status: typeof response.status === "number" ? response.status : 0,
            payload: asXProfilePayload(response.payload),
            cached: response.cached === true,
          };
        },
        webOrigin: WEB_ORIGIN,
        getNetworkMode: () => sync.networkMode,
        isSignedIn: () => sync.signedIn,
      })
    : null;

  // The wallet button: the Fazer orb, above X's own floating buttons at the bottom right (Grok, then Chat),
  // the size they are. It floats, blinks and watches the pointer; on hover it opens into a pill in X's own
  // glass that says what it does, and a press opens the Fazer wallet, or a way to make one. It can be dragged
  // to either side of the window and stays there, dropped back by Grok to return, and turned off in the
  // wallet's settings.

  const WALLET_STYLE = `
:host {
  all: initial; position: fixed; z-index: 0; display: block; opacity: 1; overflow: visible;
  transition: left 240ms cubic-bezier(0.16, 1, 0.3, 1), top 240ms cubic-bezier(0.16, 1, 0.3, 1);
}
:host([data-global]) { z-index: 2147483646; }
button[data-idle] { opacity: 0.5; }
button[data-notify], button[data-idle][data-notify] { opacity: 1 !important; }
button[data-notify] { transition: opacity 60ms ease-out !important; }
:host([data-dragging]) { transition: none; }
button {
  position: relative; display: block; box-sizing: border-box; width: 100%; height: 100%; margin: 0; padding: 0;
  border: 0; background: none; cursor: pointer; outline: none; touch-action: none; overflow: visible;
  user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
  transition: opacity 250ms ease;
}
:host([data-dragging]) button { cursor: grabbing; opacity: 1; }
/* The pill: X's own glass behind the orb, opening toward the page, with what the button does. */
.pill {
  position: absolute; top: 50%; right: 0; display: flex; align-items: center; box-sizing: border-box;
  width: 100%; height: calc(100% - 10px); translate: 0 -50%; overflow: hidden; border-radius: 9999px;
  background: var(--fazer-surface-card, #ffffff); border: 1px solid var(--fazer-surface-edge, rgba(13, 16, 23, 0.1));
  box-shadow: 0 4px 16px -4px rgb(13 16 23 / 0.18); color: var(--fazer-surface-ink, #0d1017);
  opacity: 0; pointer-events: none; transform: translateX(6px);
  transition: width 340ms cubic-bezier(0.16, 1, 0.3, 1), opacity 160ms ease, transform 340ms cubic-bezier(0.16, 1, 0.3, 1);
}
:host([data-side="left"]) .pill { right: auto; left: 0; justify-content: flex-end; transform: translateX(-6px); }
.label {
  flex: 0 0 auto; box-sizing: border-box;
  padding: 0 calc(var(--dots-size, 55px) + 6px) 0 18px; white-space: nowrap; opacity: 0;
  font: 700 15px/1 TwitterChirp, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  transition: opacity 120ms;
}
:host([data-side="left"]) .label { padding: 0 18px 0 calc(var(--dots-size, 55px) + 6px); }
:host(:not([data-dragging])) button:is(:hover, :focus-visible) .pill {
  width: var(--dots-pill, 205px); opacity: 1; transform: translateX(0);
}
:host(:not([data-dragging])) button:is(:hover, :focus-visible) .label { opacity: 1; transition: opacity 200ms 90ms; }
button[data-notify] .pill, .pill[data-notify] {
  width: var(--dots-notify-pill, 268px); min-width: 200px; max-width: min(320px, calc(100vw - 28px));
  opacity: 1; transform: translateX(0); pointer-events: auto;
}
button[data-notify] .label, .pill[data-notify] .label {
  flex: 0 1 100%; min-width: 0; max-width: 100%; opacity: 1; overflow: hidden; text-overflow: ellipsis;
  transition: opacity 200ms 70ms;
}
/* While dragging, open, or displaying a notification portal pill, hide the inner hover pill. */
:host([data-dragging]) .pill, :host([data-open]) .pill, button[data-notify] .pill { display: none !important; }
/* While the call/toast stack owns the portal the white hover pill never renders; hover lifts the orb. */
button[data-stack] .pill { display: none !important; }
:host(:not([data-dragging])) button[data-stack]:is(:hover, :focus-visible) .orb { scale: 1.05; }
/* The orb: the Fazer sphere, floating gently, with eyes. */
.orb {
  position: absolute; inset: 2px; border-radius: 50%; background: var(--fazer-sphere, ${DOT});
  box-shadow: inset 0 -3px 8px rgb(0 0 0 / 0.24), inset 0 2px 4px rgb(255 255 255 / 0.34), 0 6px 18px -4px rgb(13 16 23 / 0.32);
  animation: dots-float 3.6s ease-in-out infinite; transition: scale 160ms;
}
@keyframes dots-float { 0%, 100% { translate: 0 1.5px; } 50% { translate: 0 -1.5px; } }
button[data-attention] .orb {
  animation: dots-hop 650ms cubic-bezier(0.22, 1, 0.36, 1) 1 both;
}
@keyframes dots-hop {
  0%, 100% { transform: translateY(0); }
  26% { transform: translateY(-8px); }
  54% { transform: translateY(0); }
  76% { transform: translateY(-4px); }
}
.eyes {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 17%;
  translate: var(--dots-look-x, 0px) var(--dots-look-y, 0px); transition: translate 140ms ease-out;
}
.eye {
  width: 13%; height: 26%; border-radius: 9999px; background: #fff; box-shadow: 0 1px 1.5px rgb(0 0 0 / 0.22);
  transform-origin: center; transition: scale 70ms ease-in;
}
button[data-blink] .eye { scale: 1 0.12; }
button[data-attention] .eye {
  animation: dots-double-blink 520ms ease-in-out 1 both;
}
@keyframes dots-double-blink {
  0%, 100% { transform: scaleY(1); }
  18% { transform: scaleY(0.12); }
  36% { transform: scaleY(1); }
  64% { transform: scaleY(0.12); }
  82% { transform: scaleY(1); }
}
button:focus-visible .orb { outline: 2px solid var(--fazer-ring); outline-offset: 3px; }
:host([data-dragging]) .orb { scale: 1.06; animation-play-state: paused; box-shadow: inset 0 -3px 8px rgb(0 0 0 / 0.24), inset 0 2px 4px rgb(255 255 255 / 0.34), 0 12px 26px -6px rgb(13 16 23 / 0.42); }
/* A press sinks in, and opening the wallet sends a Fazer ring out from the orb. */
:host(:not([data-dragging])) button:active .orb { scale: 0.92; }
.ring { position: absolute; inset: 2px; border-radius: 50%; pointer-events: none; }
button[data-opened] .ring { animation: dots-ring 560ms cubic-bezier(0.16, 1, 0.3, 1); }
button[data-call] .ring { animation: dots-ring 1.4s cubic-bezier(0.16, 1, 0.3, 1) infinite; }
@keyframes dots-ring { from { box-shadow: 0 0 0 0 rgb(var(--fazer-accent-rgb, 49 92 255) / 0.45); } to { box-shadow: 0 0 0 16px rgb(var(--fazer-accent-rgb, 49 92 255) / 0); } }
@media (prefers-reduced-motion: reduce) {
  :host, .pill, .label, .eyes, .eye, .orb { transition: none; }
  .orb { animation: none; }
  button[data-attention] .orb, button[data-attention] .eye { animation: none; }
  .eyes { translate: none; }
  button[data-blink] .eye { scale: none; }
  :host([data-dragging]) .orb, :host(:not([data-dragging])) button:active .orb, :host(:not([data-dragging])) button[data-stack]:is(:hover, :focus-visible) .orb { scale: none; }
  button[data-opened] .ring, button[data-call] .ring { animation: none; }
}
@media print { :host { display: none; } }
`;

  function span(className: string): HTMLSpanElement {
    const node = document.createElement("span");
    node.className = className;
    return node;
  }

  const walletHost = document.createElement("span");
  walletHost.dataset.dotsPay = "wallet";
  // Tracks whether placeWallet() has actually mounted the orb host yet. On backgrounded tabs
  // requestAnimationFrame can be paused long after prefs load, and without this the tamper watch
  // would read "should be visible but not connected" and tear the whole orb down as a false positive.
  let walletMounted = false;
  const walletRoot = walletHost.attachShadow({ mode: "closed" });
  const walletButton = document.createElement("button");
  walletButton.type = "button";
  walletButton.setAttribute("aria-label", "Open your Fazer wallet");
  const walletPill = span("pill");
  const walletLabel = span("label");
  walletLabel.textContent = "Your Fazer wallet";
  walletPill.append(walletLabel);
  const walletOrb = span("orb");
  const walletEyes = span("eyes");
  const walletEyeLeft = span("eye");
  const walletEyeRight = span("eye");
  walletEyes.append(walletEyeLeft, walletEyeRight);
  walletOrb.append(walletEyes);
  walletButton.append(walletPill, span("ring"), walletOrb);
  const walletStyle = document.createElement("style");
  walletStyle.textContent = WALLET_STYLE;
  walletRoot.append(walletStyle, walletButton);

  const notifyHost = document.createElement("span");
  notifyHost.dataset.dotsPay = "notify";
  notifyHost.hidden = true;
  const notifyRoot = notifyHost.attachShadow({ mode: "closed" });
  const notifyPillDom = createOrbNotificationPillDom(document, {
    onOpen: () => handleNotifyOpen(),
    onAcceptCall: (callId) => handleNotifyAcceptCall(callId),
    onDeclineCall: (callId) => handleNotifyDeclineCall(callId),
    onMute: () => sendCallAction("TOGGLE_MUTE"),
    onEndCall: () => sendCallAction("END"),
    onOpenMicPermission: (message) => {
      if (!extensionContextValid()) return teardown();
      void sendRuntimeMessage(message);
    },
  });
  const notifyPillButton = notifyPillDom.pill;
  const notifyPillLabel = notifyPillDom.label;
  const notifyStyle = document.createElement("style");
  notifyStyle.textContent = NOTIFY_PILL_STYLE;
  /**
   * The unified stack: the pinned call pill (row 0, beside the orb) plus toast rows and a
   * `+N more` overflow pill all live in one column inside the same portal host, so every row
   * shares the orb's anchor and stays rigidly adjacent through drags and edge snaps.
   */
  const notifyStackDom = createOrbToastStackDom(document, {
    onOpen: (item) => handleToastOpen(item),
    onAcceptCall: (callId) => handleNotifyAcceptCall(callId),
    onDeclineCall: (callId) => handleNotifyDeclineCall(callId),
    onRowHover: (id, hovered) => toastStack.setEntryHovered(id, hovered),
    onOverflowToggle: () => toastStack.toggleExpanded(),
    // Exit animations detach rows after the render that created them; the host must hide once
    // the last row is gone and the external row probes need the final write either way.
    onLayout: () => {
      orbNotificationDom.refreshVisibility();
      writeStackProbe();
    },
    getSide: () => (notifyHost.dataset.side === "left" ? "left" : "right"),
    isReducedMotion: () => reducedMotion.matches,
    onNewItem: () => orbNotificationDom.pokeAttention(),
  });
  notifyStackDom.callRow.append(notifyPillButton);
  notifyRoot.append(notifyStyle, notifyStackDom.container);

  /** The exact call rendered by this orb tab, carried on every control so a restarted worker
   * does not have to depend on its just-restored in-memory active state. */
  let orbRenderedCallId: string | null = null;

  function sendCallAction(action: "TOGGLE_MUTE" | "END"): void {
    if (!extensionContextValid()) return teardown();
    void sendRuntimeMessage({ type: CALL_ACTION_MESSAGE, action, ...(orbRenderedCallId ? { callId: orbRenderedCallId } : {}) });
  }

  // Mid-call tab opens or reloads: ask the background worker for the live call snapshot so the
  // morphed orb call pill reappears on the new tab with the exact live timer. Only ever sent
  // while the orb is actually attached - a hidden orb runs no live state queries at all.
  function queryLiveCallState(): void {
    void sendRuntimeMessage({ type: CALL_STATE_QUERY_MESSAGE }).then((response) => {
      const state = asCallIslandState(
        response && typeof response === "object" ? (response as { state?: unknown }).state : null,
      );
      if (state) orbCallPill.update(state);
    });
  }

  /** The floating button's settings, from local storage; null until read, so a button that's off never flashes up. */
  let prefs: FloatingPrefs | null = null;
  /** Which surface an orb press opens, mirrored from the mode the worker owns. */
  let extensionMode: ExtensionMode = "floating";
  const pendingNotifyItems: OrbNotificationItem[] = [];

  void readLocalStorage([FLOATING_KEY, SHEET_KEY, SYNC_KEY, EXT_MODE_KEY]).then((stored) => {
    prefs = asFloatingPrefs(stored[FLOATING_KEY]);
    sheetSpot = asSheetSpot(stored[SHEET_KEY]);
    const previousMode = sync.networkMode;
    sync = asSyncHint(stored[SYNC_KEY]);
    extensionMode = asExtensionMode(stored[EXT_MODE_KEY]);
    applySyncedBrand();
    if (sync.networkMode !== previousMode) xProfileWidget?.setNetworkMode(sync.networkMode);
    xProfileWidget?.setSignedIn(sync.signedIn);
    syncOrbActiveState();
  });

  // Changed in the settings, or moved in another X tab.
  const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== "local") return;
    if (SYNC_KEY in changes) {
      const previousMode = sync.networkMode;
      sync = asSyncHint(changes[SYNC_KEY].newValue);
      applySyncedBrand();
      // The widget's cached payload is strictly mode-scoped: a flip re-fetches both zones so a
      // testnet payment can never render under the mainnet chrome (or the reverse).
      if (sync.networkMode !== previousMode) xProfileWidget?.setNetworkMode(sync.networkMode);
      xProfileWidget?.setSignedIn(sync.signedIn);
    }
    if (EXT_MODE_KEY in changes) {
      extensionMode = asExtensionMode(changes[EXT_MODE_KEY].newValue);
      // The popup is now the one wallet surface, so a sheet left open here closes at once.
      if (extensionMode === "popup") closeSheet();
    }
    // For the next time it opens: an open wallet stays where it is.
    if (SHEET_KEY in changes) sheetSpot = asSheetSpot(changes[SHEET_KEY].newValue);
    if (!(FLOATING_KEY in changes)) return;
    prefs = asFloatingPrefs(changes[FLOATING_KEY].newValue);
    syncOrbActiveState();
  };
  addStorageChangedListener(onStorageChanged);

  /** A press that may turn into a drag: where it started, and where on the button it took hold. */
  let press: { id: number; startX: number; startY: number; grabX: number; grabY: number; moved: boolean } | null = null;
  /** A drag ends with a click on the button, which mustn't also open the panel. */
  let dropped = false;
  let pointerDownActive = false;

  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

  walletButton.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    pointerDownActive = true;
    const box = walletHost.getBoundingClientRect();
    press = { id: event.pointerId, startX: event.clientX, startY: event.clientY, grabX: event.clientX - box.left, grabY: event.clientY - box.top, moved: false };
    walletButton.setPointerCapture(event.pointerId);
  });

  walletButton.addEventListener("pointermove", (event) => {
    if (!press || event.pointerId !== press.id) return;
    if (!press.moved && Math.hypot(event.clientX - press.startX, event.clientY - press.startY) < 5) return;
    press.moved = true;
    walletHost.dataset.dragging = "";
    walletButton.dataset.dragging = "";
    orbNotificationDom.setDragging(true);
    idle.setDragging(true);
    const size = walletHost.offsetWidth;
    const view = document.documentElement;
    const x = clamp(event.clientX - press.grabX, 0, view.clientWidth - size);
    const y = clamp(event.clientY - press.grabY, 0, view.clientHeight - size);
    walletHost.style.left = `${x}px`;
    walletHost.style.top = `${y}px`;
    // The stack re-anchors in the same event so pills never trail the orb mid-drag.
    syncPortalPosition({ left: x, top: y, right: x + size, bottom: y + size, width: size, height: size });
  });

  function endPress(event: PointerEvent): void {
    setTimeout(() => {
      pointerDownActive = false;
    }, 0);
    if (!press || event.pointerId !== press.id) return;
    const moved = press.moved;
    press = null;
    delete walletHost.dataset.dragging;
    delete walletButton.dataset.dragging;
    orbNotificationDom.setDragging(false);
    idle.setDragging(false);
    if (!moved || !prefs) return;
    dropped = true;
    // Pointer events that end in a drag don't always fire a click, so this one mustn't wait for it.
    setTimeout(() => (dropped = false), 0);
    const spot = dropSpot();
    // Settle now: storage only reports a change, and dropping it home when it was already home changes nothing.
    prefs = spot ? { ...prefs, spot } : { hidden: prefs.hidden };
    schedule();
    if (!extensionContextValid()) return teardown();
    void writeLocalStorage({ [FLOATING_KEY]: prefs });
  }

  walletButton.addEventListener("pointerup", endPress);
  walletButton.addEventListener("pointercancel", endPress);

  /** Clears the ring once it has played out. */
  let ringDone: ReturnType<typeof setTimeout> | undefined;

  const idle = createOrbIdleController({
    onDimChange: (dimmed) => {
      if (dimmed) walletButton.dataset.idle = "";
      else delete walletButton.dataset.idle;
    },
  });

  const DEFAULT_PILL_LABEL = "Your Fazer wallet";

  const orbNotificationDom = bindOrbNotificationDom({
    host: walletHost,
    button: walletButton,
    pill: walletPill,
    label: walletLabel,
    orb: walletOrb,
    eyes: [walletEyeLeft, walletEyeRight],
    portalHost: notifyHost,
    portalPill: notifyPillButton,
    portalLabel: notifyPillLabel,
    portalRenderer: notifyPillDom,
    stack: notifyStackDom,
    mountTarget: document.documentElement,
    onPositionSynced: (anchor) => writeStackProbe(anchor),
    defaultLabel: DEFAULT_PILL_LABEL,
    isReducedMotion: () => reducedMotion.matches,
  });

  let activeNotifyRoute: string | null = null;
  let activeNotifyItem: OrbNotificationItem | null = null;

  const orbPill = createOrbPillController({
    isPanelOpen: () => sheetOpen,
    onShow: (summary, item) => {
      activeNotifyItem = item;
      activeNotifyRoute = resolveOrbNotificationRoute(item);
      orbNotificationDom.show(summary, item);
      idle.notifyInteraction();
    },
    onHide: () => {
      activeNotifyItem = null;
      activeNotifyRoute = null;
      orbNotificationDom.hide();
      pillWidth = 0;
    },
  });

  /**
   * The orb pill's live-call mode: instead of a separate top-center bar, the floating orb's own
   * notification pill morphs into Fazer's dark obsidian CallIsland look - live tabular timer,
   * audio bars, Mute toggle and solid red End Call - docked beside the orb for the whole call.
   * Transient notifications pause while the call pill owns the portal and resume when it ends.
   */
  let callExitAnimation: Animation | null = null;
  function beginOrbCallExit(): void {
    callExitAnimation?.cancel();
    callExitAnimation = null;
    if (reducedMotion.matches || typeof notifyPillButton.animate !== "function") return;
    const side = notifyHost.dataset.side === "left" ? "left" : "right";
    const slideEnd = side === "right" ? "translateX(24px) scale(0.94)" : "translateX(-24px) scale(0.94)";
    try {
      callExitAnimation = notifyPillButton.animate(
        [
          { opacity: 1, transform: "translateX(0px) scale(1)" },
          { opacity: 0, transform: slideEnd },
        ],
        { duration: 240, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
      );
    } catch {
      callExitAnimation = null;
    }
  }
  function cancelOrbCallExit(): void {
    callExitAnimation?.cancel();
    callExitAnimation = null;
  }

  const orbCallPill = createOrbCallPillController({
    renderCall: (state, nowMs) => {
      orbRenderedCallId = state.callId;
      if (state.phase === "incoming" || state.phase === "outgoing") walletButton.dataset.call = "";
      else delete walletButton.dataset.call;
      // Peer identity, call phase and the action list live inside the closed shadow tree (the
      // pill), never on host-page-visible attributes.
      notifyPillDom.renderCall(state, nowMs);
    },
    clearCall: () => {
      orbRenderedCallId = null;
      delete walletButton.dataset.call;
      notifyPillDom.clearCall();
    },
    showPill: () => orbNotificationDom.revealPortal(),
    hidePill: () => orbNotificationDom.hide(),
    setPaused: (paused) => orbPill.setPaused(paused),
    beginExit: beginOrbCallExit,
    cancelExit: cancelOrbCallExit,
  });

  /**
   * The toast half of the unified stack: non-call notifications flow beneath the pinned call
   * row - up to three visible at once, strict per-toast TTL, `+N more` overflow - independent
   * of the call pill's own lifecycle and ring timers.
   */
  const toastStack = createOrbToastStackController({
    isPanelOpen: () => sheetOpen,
    onRender: (view) => {
      notifyStackDom.render(view);
      if (typeof IS_PRODUCTION !== "undefined" && !IS_PRODUCTION) {
        notifyHost.dataset.overflowCount = String(view.hiddenCount);
      }
      orbNotificationDom.refreshVisibility();
      writeStackProbe();
    },
  });

  function setOrbAndPillHovered(value: boolean): void {
    idle.setHovered(value);
    orbPill.setHovered(value);
  }

  for (const trigger of [walletButton, notifyPillButton]) {
    trigger.addEventListener("pointerenter", () => setOrbAndPillHovered(true));
    trigger.addEventListener("pointerleave", () => setOrbAndPillHovered(false));
    trigger.addEventListener("mouseenter", () => setOrbAndPillHovered(true));
    trigger.addEventListener("mouseleave", () => setOrbAndPillHovered(false));
  }

  // Outside the closed shadow root the hover pill can't be measured; this mirrors its size as data.
  const pillProbeObserver = new ResizeObserver(() => updatePillProbe());
  pillProbeObserver.observe(walletPill);
  updatePillProbe();

  walletButton.addEventListener("focus", () => {
    const isKeyboardFocus =
      !pointerDownActive &&
      typeof walletButton.matches === "function" &&
      walletButton.matches(":focus-visible");
    idle.setFocused(true, { focusVisible: isKeyboardFocus });
    if (!isKeyboardFocus) {
      walletButton.blur();
    }
  });
  walletButton.addEventListener("blur", () => idle.setFocused(false));

  /**
   * The orb's one wallet action, routed by the display mode: in `floating` mode it toggles the
   * in-page wallet sheet (framed through the extension's own CSP-exempt page, so no site's CSP can
   * block it); in `popup` mode it asks the worker to open the toolbar popup and never touches the
   * sheet, so the two surfaces can never be open at once.
   */
  function openOrbWallet(): void {
    if (!extensionContextValid()) return teardown();
    idle.notifyInteraction();
    orbPill.onPanelOpen();
    toastStack.onPanelOpen();
    if (extensionMode === "popup") {
      void sendRuntimeMessage({ type: ORB_OPEN_POPUP_MESSAGE });
      return;
    }
    if (sheetOpen) {
      closeSheet();
      return;
    }
    openSheet();
    // Restart the ring even on a quick second press.
    clearTimeout(ringDone);
    delete walletButton.dataset.opened;
    void walletButton.offsetWidth;
    walletButton.dataset.opened = "";
    ringDone = setTimeout(() => delete walletButton.dataset.opened, 600);
  }

  walletButton.addEventListener("click", () => {
    if (dropped) return;
    openOrbWallet();
  });

  function handleNotifyOpen(): void {
    if (!extensionContextValid()) return teardown();
    const targetRoute = activeNotifyRoute;
    const currentItem = activeNotifyItem;
    if (currentItem && isIncomingCallNotification(currentItem)) {
      orbPill.onPanelOpen();
      void sendRuntimeMessage({ type: ORB_OPEN_URL_MESSAGE, url: targetRoute ?? "/chat" });
      return;
    }
    if (targetRoute) {
      void writeLocalStorage({ orbTargetRoute: { route: targetRoute, at: Date.now() } });
    }
    openOrbWallet();
  }

  /** A stack toast click opens its route in the wallet sheet, same as the pill used to. */
  function handleToastOpen(item: OrbNotificationItem): void {
    if (!extensionContextValid()) return teardown();
    const targetRoute = resolveOrbNotificationRoute(item);
    if (targetRoute) {
      void writeLocalStorage({ orbTargetRoute: { route: targetRoute, at: Date.now() } });
    }
    openOrbWallet();
  }

  function handleNotifyDeclineCall(callId: string | null): void {
    if (!extensionContextValid()) return teardown();
    const resolvedCallId = callId ?? activeNotifyItem?.callId ?? null;
    orbPill.dismissCall(resolvedCallId);
    void sendRuntimeMessage({ type: ORB_DECLINE_CALL_MESSAGE, callId: resolvedCallId });
  }

  /**
   * Silent accept: the background worker relays ACCEPT to an already-open Fazer tab without
   * focusing it, or lets the extension offscreen document own media when no usable Fazer tab exists.
   * The user stays on the page they were on while WebRTC audio connects in the background.
   */
  function handleNotifyAcceptCall(callId: string | null): void {
    if (!extensionContextValid()) return teardown();
    const item = activeNotifyItem;
    const resolvedCallId = callId ?? item?.callId ?? null;
    orbPill.dismissCall(resolvedCallId);
    // Morph the same pill straight into Connecting state in this same task, so there is no
    // hide-then-show flicker before the Fazer tab's real call-state broadcast lands.
    const handle =
      item?.handle ||
      item?.summary.match(/(@[A-Za-z0-9_.-]+)/)?.[1] ||
      item?.body.match(/(@[A-Za-z0-9_.-]+)/)?.[1] ||
      null;
    const parsedRingStartedAt = item?.createdAt ? Date.parse(item.createdAt) : Number.NaN;
    const ringStartedAtMs = Number.isFinite(parsedRingStartedAt) ? parsedRingStartedAt : null;
    if (resolvedCallId) {
      orbCallPill.update({
        callId: resolvedCallId,
        phase: "connecting",
        peerName: handle ?? "",
        peerHandle: handle ?? "",
        peerAvatar: item?.avatar ?? null,
        startedAtMs: null,
        muted: false,
        ...(ringStartedAtMs !== null ? { ringStartedAtMs } : {}),
      });
    }
    void sendRuntimeMessage({
      type: ORB_ACCEPT_CALL_MESSAGE,
      callId: resolvedCallId,
      handle,
      avatar: item?.avatar ?? null,
      ringStartedAtMs,
    });
  }

  // The orb's eyes follow the pointer around the page, look at the wallet while it's open, and blink now
  // and then. With reduced motion they stay still.

  /** Where the pointer last was on X's page, or null once it has left the window. */
  let pointer: { x: number; y: number } | null = null;
  let lookFrame = 0;

  function look(): void {
    lookFrame = 0;
    if (!walletHost.isConnected) return;
    const orb = walletOrb.getBoundingClientRect();
    const x = orb.left + orb.width / 2;
    const y = orb.top + orb.height / 2;
    let target = pointer;
    if (sheetOpen) {
      const card = sheetHost.getBoundingClientRect();
      target = { x: card.left + card.width / 2, y: card.top + card.height / 2 };
    }
    let dx = 0;
    let dy = 0;
    const distance = target ? Math.hypot(target.x - x, target.y - y) : 0;
    if (target && distance > 1) {
      // Up to a tenth of the orb, reached once the pointer is three orbs away.
      const reach = (orb.width * 0.1 * Math.min(1, distance / (orb.width * 3))) / distance;
      dx = (target.x - x) * reach;
      dy = (target.y - y) * reach;
    }
    walletHost.style.setProperty("--dots-look-x", `${dx.toFixed(2)}px`);
    walletHost.style.setProperty("--dots-look-y", `${dy.toFixed(2)}px`);
  }

  function lookSoon(): void {
    if (!lookFrame && !reducedMotion.matches) lookFrame = requestAnimationFrame(look);
  }

  function onPointerMove(event: PointerEvent): void {
    pointer = { x: event.clientX, y: event.clientY };
    lookSoon();
  }

  function onPointerOut(event: PointerEvent): void {
    if (event.relatedTarget) return;
    pointer = null;
    lookSoon();
  }

  let blinkTimer: ReturnType<typeof setTimeout> | undefined;

  function blink(): void {
    if (walletHost.isConnected && !reducedMotion.matches && document.visibilityState === "visible") {
      walletButton.dataset.blink = "";
      setTimeout(() => delete walletButton.dataset.blink, 130);
    }
    blinkTimer = setTimeout(blink, 2600 + Math.random() * 4000);
  }

  /** The pill's width: its label's, which X's own font sets once it loads. */
  let pillWidth = 0;

  // The wallet on X: with "On X" chosen (the default), the wallet button opens the wallet right on the page,
  // as a card that grows out of the button and can be dragged anywhere by its top bar. The card frames an
  // extension page (float.html) that frames the Fazer website, so X's page can't talk to the website or pass
  // for the extension. The website sees that it's inside x.com and asks for more there, since X's page could
  // cover the card: a passkey on every payment, and Send only while the browser reports it in plain view.

  const SHEET_WIDTH = 380;
  /** The wallet popup's 600 for the website, and the bar above it. */
  const SHEET_HEIGHT = 626;
  /** Kept clear between the card and the window's edges. */
  const SHEET_EDGE = 8;
  /** Between the card and the wallet button. */
  const SHEET_GAP = 12;

  const SHEET_STYLE = `
:host { all: initial; position: fixed; z-index: 2147483647; display: block; }
:host([hidden]) { display: none; }
.card {
  position: relative; box-sizing: border-box; display: flex; flex-direction: column; width: 100%; height: 100%; overflow: hidden;
  border-radius: 20px; background: var(--dots-sheet-bg);
  box-shadow: 0 0 0 1px var(--dots-sheet-edge), 0 24px 60px -12px rgb(0 0 0 / 0.45), 0 8px 20px -8px rgb(0 0 0 / 0.25);
}
.bar {
  position: relative; flex: none; display: grid; place-items: center; height: 36px;
  cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none;
}
:host([data-dragging]) .bar { cursor: grabbing; }
.brand { position: absolute; left: 13px; display: inline-flex; align-items: center; gap: 6px; color: var(--dots-sheet-ink); pointer-events: none; }
.brand img { display: block; width: 16px; height: 16px; border-radius: 4.5px; flex: none; box-shadow: 0 0 0 0.5px rgb(0 0 0 / 0.08), 0 1px 2px rgb(0 0 0 / 0.08); }
.brand-title { font: 600 13px/1 "Outfit", TwitterChirp, -apple-system, BlinkMacSystemFont, "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif; letter-spacing: -0.025em; font-kerning: normal; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; text-rendering: geometricPrecision; opacity: 0.92; }
.grip { width: 36px; height: 4px; border-radius: 9999px; background: var(--dots-sheet-grip); }
.close {
  position: absolute; top: 7px; right: 6px; display: grid; place-items: center; box-sizing: border-box;
  width: 22px; height: 22px; margin: 0; padding: 0; border: 0; border-radius: 9999px;
  background: transparent; color: var(--dots-sheet-grip); cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.close:hover { background: var(--dots-sheet-hover); color: var(--dots-sheet-ink); }
.close:focus-visible { outline: 2px solid var(--fazer-ring); outline-offset: 1px; }
.close svg { width: 14px; height: 14px; pointer-events: none; }
iframe { flex: 1; display: block; width: 100%; min-height: 0; border: 0; }
/* The orb's own brand, over the card while it grows out of the orb and shrinks back in. Gone otherwise, so
   nothing is left over the website, which only lets Send work while nothing is drawn over it. */
.skin { position: absolute; inset: 0; z-index: 1; background: var(--fazer-sphere, ${DOT}); opacity: 0; pointer-events: none; }
.skin[hidden] { display: none; }
/* The pointer stays with the bar while it drags, even across the website's frame. */
:host([data-dragging]) iframe { pointer-events: none; }
@media print { :host { display: none; } }
`;

  function closeIcon(): SVGSVGElement {
    return svg(
      "svg",
      {
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "2.5",
        "stroke-linecap": "round",
        "aria-hidden": "true",
      },
      svg("path", { d: "M6 6l12 12M18 6L6 18" }),
    );
  }

  const sheetHost = document.createElement("div");
  sheetHost.dataset.dotsPay = "sheet";
  sheetHost.hidden = true;
  const sheetRoot = sheetHost.attachShadow({ mode: "closed" });
  const sheetCard = document.createElement("div");
  sheetCard.className = "card";
  sheetCard.setAttribute("role", "dialog");
  sheetCard.setAttribute("aria-label", "Your Fazer wallet");
  const sheetBar = document.createElement("div");
  sheetBar.className = "bar";
  sheetBar.title = "Drag to move";
  const sheetGrip = document.createElement("span");
  sheetGrip.className = "grip";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "close";
  closeButton.title = "Close";
  closeButton.setAttribute("aria-label", "Close your Fazer wallet");
  closeButton.append(closeIcon());
  const sheetBrand = span("brand");
  const sheetLogo = document.createElement("img");
  sheetLogo.src = extensionUrl("fazer-icon-3d.svg") ?? "";
  sheetLogo.alt = "";
  sheetLogo.draggable = false;
  const sheetTitle = span("brand-title");
  sheetTitle.textContent = "Fazer";
  sheetBrand.append(sheetLogo, sheetTitle);
  sheetBar.append(sheetBrand, sheetGrip, closeButton);
  const sheetSkin = document.createElement("div");
  sheetSkin.className = "skin";
  sheetSkin.hidden = true;
  sheetCard.append(sheetBar, sheetSkin);
  const sheetStyle = document.createElement("style");
  sheetStyle.textContent = SHEET_STYLE;
  sheetRoot.append(sheetStyle, sheetCard);
  applySyncedBrand();

  /** The website's frame: made on the first open and kept while the card is closed, so it opens again at once. */
  let sheetFrame: HTMLIFrameElement | null = null;
  /** Where the card was dragged to, from local storage; null opens it beside the wallet button. */
  let sheetSpot: SheetSpot | null = null;
  let sheetOpen = false;
  /** The card's opening or closing, and its skin's, so a quick second press cancels them rather than stacking more. */
  let sheetMotion: Animation | null = null;
  let skinMotion: Animation | null = null;
  /** A drag of the card by its bar: where on the card it took hold, and where it started. */
  let sheetDrag: { id: number; grabX: number; grabY: number; startX: number; startY: number } | null = null;

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  /** As big as the wallet popup, or as fits the window. */
  function sheetSize(): { w: number; h: number } {
    const view = document.documentElement;
    return { w: Math.min(SHEET_WIDTH, view.clientWidth - 2 * SHEET_EDGE), h: Math.min(SHEET_HEIGHT, view.clientHeight - 2 * SHEET_EDGE) };
  }

  /** How far a card of this size can move across and down the window, from the edge margin. */
  function sheetRange(w: number, h: number): { x: number; y: number } {
    const view = document.documentElement;
    return { x: Math.max(0, view.clientWidth - w - 2 * SHEET_EDGE), y: Math.max(0, view.clientHeight - h - 2 * SHEET_EDGE) };
  }

  /** Beside the wallet button, lined up with its outer edge: above it if there's room, otherwise next to it. */
  function besideButton(w: number, h: number): { x: number; y: number } {
    const view = document.documentElement;
    if (!walletHost.isConnected) return { x: view.clientWidth - w - 3 * SHEET_EDGE, y: view.clientHeight - h - 3 * SHEET_EDGE };
    const button = walletHost.getBoundingClientRect();
    const right = button.left + button.width / 2 > view.clientWidth / 2;
    const above = button.top - SHEET_GAP - h;
    if (above >= SHEET_EDGE) return { x: right ? button.right - w : button.left, y: above };
    return { x: right ? button.left - SHEET_GAP - w : button.right + SHEET_GAP, y: button.bottom - h };
  }

  function spotPosition(spot: SheetSpot, w: number, h: number): { x: number; y: number } {
    const range = sheetRange(w, h);
    return { x: SHEET_EDGE + spot.x * range.x, y: SHEET_EDGE + spot.y * range.y };
  }

  /** Put the card here, kept inside the window at the size that fits. */
  function fitSheet(x: number, y: number): void {
    const { w, h } = sheetSize();
    const range = sheetRange(w, h);
    const host = sheetHost.style;
    host.left = `${clamp(x, SHEET_EDGE, SHEET_EDGE + range.x)}px`;
    host.top = `${clamp(y, SHEET_EDGE, SHEET_EDGE + range.y)}px`;
    host.width = `${w}px`;
    host.height = `${h}px`;
  }

  /**
   * The card grows out of the orb and shrinks back into it, as one shape: from the orb's own box, round and
   * Fazer blue, to the card where it sits. Without the orb on the page, or with reduced motion, it fades.
   */
  function morph(opening: boolean): Animation {
    sheetMotion?.cancel();
    skinMotion?.cancel();
    if (reducedMotion.matches || !walletHost.isConnected) {
      sheetSkin.hidden = true;
      const fade = opening ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }];
      return sheetCard.animate(fade, { duration: opening ? 140 : 110, easing: "linear", fill: opening ? "none" : "forwards" });
    }
    const orb = walletOrb.getBoundingClientRect();
    const card = sheetHost.getBoundingClientRect();
    const orbShape = {
      transform: `translate(${orb.left - card.left}px, ${orb.top - card.top}px) scale(${orb.width / card.width}, ${orb.height / card.height})`,
      borderRadius: "50%",
    };
    const cardShape = { transform: "none", borderRadius: "20px" };
    const duration = opening ? 480 : 300;
    sheetCard.style.transformOrigin = "0 0";
    sheetSkin.hidden = false;
    // Blue while it's small, the card as it opens up; the reverse on the way back.
    skinMotion = sheetSkin.animate(
      opening
        ? [{ opacity: 1 }, { opacity: 1, offset: 0.12 }, { opacity: 0, offset: 0.55 }, { opacity: 0 }]
        : [{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1, offset: 0.8 }, { opacity: 1 }],
      { duration, easing: "linear", fill: opening ? "none" : "forwards" },
    );
    if (opening) {
      const skin = skinMotion;
      skin.finished.then(
        () => {
          if (skinMotion === skin) sheetSkin.hidden = true;
        },
        () => { },
      );
    }
    return sheetCard.animate(opening ? [orbShape, cardShape] : [cardShape, orbShape], {
      duration,
      easing: opening ? "cubic-bezier(0.16, 1, 0.3, 1)" : "cubic-bezier(0.5, 0, 0.75, 0.2)",
      fill: opening ? "none" : "forwards",
    });
  }

  function applySheetTheme(): void {
    const colors = SURFACE_THEMES[sync.theme];
    sheetHost.style.setProperty("--dots-sheet-bg", colors.bg);
    sheetHost.style.setProperty("--dots-sheet-edge", colors.edge);
    sheetHost.style.setProperty("--dots-sheet-grip", colors.grip);
    sheetHost.style.setProperty("--dots-sheet-hover", colors.hover);
    sheetHost.style.setProperty("--dots-sheet-ink", colors.ink);
  }

  function applySyncedBrand(): void {
    applyBrandVars(walletHost, FAZER_LOGO_PALETTE, sync.theme);
    applyBrandVars(notifyHost, FAZER_LOGO_PALETTE, sync.theme);
    applyBrandVars(sheetHost, FAZER_LOGO_PALETTE, sync.theme);
    applySheetTheme();
  }

  function openSheet(): void {
    const theme = sync.theme;
    applySheetTheme();
    if (!sheetFrame) {
      sheetFrame = document.createElement("iframe");
      sheetFrame.title = "Fazer wallet";
      sheetFrame.setAttribute(
        "allow",
        `publickey-credentials-get 'src' ${WEB_ORIGIN}; publickey-credentials-create 'src' ${WEB_ORIGIN}; clipboard-write 'src' ${WEB_ORIGIN}; camera 'src' ${WEB_ORIGIN}`,
      );
      const frameUrl = extensionUrl(`float.html?theme=${theme}`);
      if (!frameUrl) return teardown();
      sheetFrame.src = frameUrl;
      sheetFrame.addEventListener("error", handleSheetFrameBlocked);
      sheetCard.append(sheetFrame);
      // Strict host-page CSP (or a missing web-accessible resource on a custom site) can block
      // float.html entirely: give the frame a short window to prove it booted, then fall back.
      sheetAliveWatch.arm();
    }
    sheetOpen = true;
    idle.setPanelOpen(true);
    orbPill.onPanelOpen();
    sheetHost.hidden = false;
    walletHost.dataset.open = "";
    walletButton.setAttribute("aria-expanded", "true");
    walletButton.setAttribute("aria-label", "Close your Fazer wallet");
    // Outside X's own page tree and above all of it: X re-renders its tree, never the root element's children.
    if (sheetHost.parentNode !== document.documentElement) document.documentElement.append(sheetHost);
    const { w, h } = sheetSize();
    const at = sheetSpot ? spotPosition(sheetSpot, w, h) : besideButton(w, h);
    fitSheet(at.x, at.y);
    sheetMotion = morph(true);
    sheetFrame.focus();
    lookSoon();
  }

  function closeSheet(restoreKeyboardFocus = false): void {
    if (!sheetOpen) return;
    sheetAliveWatch.cancel();
    sheetOpen = false;
    idle.setPanelOpen(false);
    delete walletHost.dataset.open;
    walletButton.setAttribute("aria-expanded", "false");
    walletButton.setAttribute("aria-label", "Open your Fazer wallet");
    if (restoreKeyboardFocus && walletHost.isConnected) {
      walletButton.focus({ preventScroll: true });
    } else {
      walletButton.blur();
    }
    const motion = morph(false);
    sheetMotion = motion;
    lookSoon();
    motion.finished.then(
      () => {
        if (sheetOpen) return;
        sheetHost.hidden = true;
        motion.cancel();
        skinMotion?.cancel();
        sheetSkin.hidden = true;
      },
      // Cancelled by opening again.
      () => { },
    );
  }

  closeButton.addEventListener("click", () => closeSheet(false));
  sheetRoot.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key === "Escape") closeSheet(true);
  });

  sheetBar.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || closeButton.contains(event.target as Node)) return;
    const box = sheetHost.getBoundingClientRect();
    sheetDrag = { id: event.pointerId, grabX: event.clientX - box.left, grabY: event.clientY - box.top, startX: event.clientX, startY: event.clientY };
    sheetBar.setPointerCapture(event.pointerId);
    sheetHost.dataset.dragging = "";
  });

  sheetBar.addEventListener("pointermove", (event) => {
    if (!sheetDrag || event.pointerId !== sheetDrag.id) return;
    fitSheet(event.clientX - sheetDrag.grabX, event.clientY - sheetDrag.grabY);
  });

  function endSheetDrag(event: PointerEvent): void {
    if (!sheetDrag || event.pointerId !== sheetDrag.id) return;
    const moved = Math.hypot(event.clientX - sheetDrag.startX, event.clientY - sheetDrag.startY) >= 3;
    sheetDrag = null;
    delete sheetHost.dataset.dragging;
    if (!moved) return;
    // Remembered as a share of the window's free space, so it stays put when the window changes size.
    const box = sheetHost.getBoundingClientRect();
    const range = sheetRange(box.width, box.height);
    sheetSpot = {
      x: range.x > 0 ? clamp((box.left - SHEET_EDGE) / range.x, 0, 1) : 0,
      y: range.y > 0 ? clamp((box.top - SHEET_EDGE) / range.y, 0, 1) : 0,
    };
    if (!extensionContextValid()) return teardown();
    void writeLocalStorage({ [SHEET_KEY]: sheetSpot });
  }

  sheetBar.addEventListener("pointerup", endSheetDrag);
  sheetBar.addEventListener("pointercancel", endSheetDrag);

  /** When the window changes size: the same spot if it was dragged to one, otherwise just kept inside it. */
  function refitSheet(): void {
    if (!sheetOpen || sheetDrag) return;
    const box = sheetHost.getBoundingClientRect();
    const { w, h } = sheetSize();
    const at = sheetSpot ? spotPosition(sheetSpot, w, h) : { x: box.left, y: box.top };
    fitSheet(at.x, at.y);
  }

  /** Showing at the size X draws them, not opened out into a drawer, and not under a dialog. */
  function floating(button: HTMLElement): boolean {
    const box = button.getBoundingClientRect();
    if (box.width < 28 || box.width > 80 || Math.abs(box.width - box.height) > 4) return false;
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && button.contains(hit);
  }

  /**
   * The new X app's bottom-right circular buttons (Grok, Chat/messages): the app no longer ships
   * data-testids, so these are found by shape instead - fixed-position buttons in the bottom-right
   * half of the window, at the size `floating` verifies.
   */
  function xAppFloatingButtons(): HTMLElement[] {
    const view = document.documentElement;
    return Array.from(document.querySelectorAll<HTMLElement>("button, a"))
      .filter((el) => {
        const label = el.getAttribute("aria-label") ?? "";
        if (!/grok|chat|message/i.test(label)) return false;
        const box = el.getBoundingClientRect();
        if (box.left < view.clientWidth / 2 || box.top < view.clientHeight / 2) return false;
        for (let node: HTMLElement | null = el; node; node = node.parentElement) {
          if (getComputedStyle(node).position === "fixed") return true;
        }
        return false;
      })
      .filter(floating);
  }

  /** X's floating buttons at the bottom right, top first: Grok, then Chat. None on pages without them. */
  function floatingButtons(): HTMLElement[] {
    let buttons = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="GrokDrawerHeader"], [data-testid="chat-drawer-main"]'),
    ).filter(floating);
    if (buttons.length === 0) buttons = xAppFloatingButtons();
    return buttons.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  }

  /** The page background the wallet button last took X's look for: it changes with X's theme. */
  let mirroredFor = "";

  /**
   * Look like X's own floating buttons, in whichever theme X is showing. Copied from one at rest, since a
   * hovered button is lighter and X fades them when the theme changes.
   */
  function mirrorFloating(buttons: HTMLElement[]): void {
    const page = getComputedStyle(document.body).backgroundColor;
    if (page === mirroredFor) return;
    const button = buttons.find((each) => !each.matches(":hover") && each.getAnimations().length === 0);
    if (!button) {
      setTimeout(schedule, 250);
      return;
    }
    mirroredFor = page;
    const from = getComputedStyle(button);
    const host = walletHost.style;
    host.setProperty("--dots-bg", from.backgroundColor);
    host.setProperty("--dots-border", `${from.borderTopWidth} ${from.borderTopStyle} ${from.borderTopColor}`);
    host.setProperty("--dots-radius", from.borderTopLeftRadius);
    host.setProperty("--dots-shadow", from.boxShadow);
    host.setProperty("--dots-backdrop", from.backdropFilter);
    host.setProperty("--dots-icon", from.color);
  }

  type Slot = { x: number; y: number; size: number };

  /** The wallet button's home: above Grok, the same size, as far above it as Chat is below it. */
  function homeSlot(buttons: HTMLElement[]): Slot | null {
    const [top, next] = buttons;
    if (!top) return null;
    const box = top.getBoundingClientRect();
    const gap = next ? clamp(next.getBoundingClientRect().top - box.bottom, 4, 24) : 12;
    return { x: box.left, y: box.top - gap - box.height, size: box.width };
  }

  /** The home slot the button was last placed against, for working out where a drop settles. */
  let home: Slot | null = null;

  /**
   * Where a dragged button settles: home again if dropped near it, or anywhere below it on the right, where
   * X's own buttons are; otherwise against the nearer side of the window, at the height it was dropped.
   */
  function dropSpot(): FloatingSpot | null {
    if (!home) return null;
    const box = walletHost.getBoundingClientRect();
    const view = document.documentElement;
    const right = box.left + box.width / 2 > view.clientWidth / 2;
    if (right && (Math.hypot(box.left - home.x, box.top - home.y) < 72 || box.top > home.y)) return null;
    return { side: right ? "right" : "left", y: clamp(box.top / view.clientHeight, 0, 1) };
  }

  function globalSlot(): Slot {
    const view = document.documentElement;
    return {
      x: Math.max(GLOBAL_ORB_MARGIN, view.clientWidth - GLOBAL_ORB_SIZE - GLOBAL_ORB_MARGIN),
      y: Math.max(GLOBAL_ORB_MARGIN, view.clientHeight - GLOBAL_ORB_SIZE - GLOBAL_ORB_MARGIN),
      size: GLOBAL_ORB_SIZE,
    };
  }

  /** Put the wallet button where it belongs (home, or where it was moved to), or take it away. */
  function placeWallet(): void {
    // While it's being dragged, the pointer places it.
    if (press?.moved) return;
    const view = document.documentElement;
    const buttons = onX ? floatingButtons() : [];
    const slot = onX ? (homeSlot(buttons) ?? home ?? globalSlot()) : globalSlot();
    if (!prefs || prefs.hidden || !slot || slot.y < 8) {
      idle.teardown();
      orbPill.teardown();
      toastStack.teardown();
      notifyStackDom.teardown();
      orbNotificationDom.refreshVisibility();
      walletHost.remove();
      walletMounted = false;
      return;
    }
    home = slot;
    let { x, y } = slot;
    if (prefs.spot) {
      // The same distance from the edge as the docked slot, on whichever side it was dropped.
      const inset = view.clientWidth - slot.x - slot.size;
      x = prefs.spot.side === "left" ? inset : slot.x;
      y = clamp(prefs.spot.y * view.clientHeight, 8, view.clientHeight - slot.size - 8);
      // On the right it can't sit lower than home.
      if (prefs.spot.side === "right") y = Math.min(y, slot.y);
    }
    const host = walletHost.style;
    host.left = `${x}px`;
    host.top = `${y}px`;
    host.width = `${slot.size}px`;
    host.height = `${slot.size}px`;
    host.setProperty("--dots-size", `${slot.size}px`);
    // The pill opens toward the middle of the window.
    walletHost.dataset.side = x + slot.size / 2 > view.clientWidth / 2 ? "right" : "left";
    const wasConnected = walletHost.isConnected;
    // On X's old app the orb sits inside #layers so dialogs and opened drawers cover it, at z-index 0.
    // The new app has no #layers: the orb mounts at the end of body with global stacking (z-index
    // 2147483646), so the page's own fixed chrome - cards, top bars, sidebars - can never cover the orb,
    // its pill, or the notification stack. Everywhere else it mounts at documentElement as before.
    if (onX) {
      const layers = document.getElementById("layers");
      if (layers) {
        delete walletHost.dataset.global;
        if (walletHost.parentNode !== layers) layers.prepend(walletHost);
      } else {
        walletHost.dataset.global = "";
        if (walletHost.parentNode !== document.body) document.body.append(walletHost);
      }
      mirrorFloating(buttons);
    } else {
      walletHost.dataset.global = "";
      if (walletHost.parentNode !== document.documentElement) document.documentElement.append(walletHost);
    }
    walletMounted = true;
    if (!wasConnected) idle.start();
    if (!pillWidth && !("notify" in walletButton.dataset)) {
      pillWidth = Math.max(walletLabel.scrollWidth, walletLabel.offsetWidth, 205);
      host.setProperty("--dots-pill", `${pillWidth}px`);
    }
    if (pendingNotifyItems.length > 0 && !sheetOpen) {
      const flushed = pendingNotifyItems.splice(0, pendingNotifyItems.length);
      deliverOrbNotificationItems(flushed);
    }
    // Anchor the stack to the orb's target immediately, then keep it glued frame-by-frame
    // while the orb's edge-snap transition plays out.
    syncPortalPosition({ left: x, top: y, right: x + slot.size, bottom: y + slot.size, width: slot.size, height: slot.size });
    if (x !== lastOrbX || y !== lastOrbY) trackOrbAnchor();
    lastOrbX = x;
    lastOrbY = y;
    lookSoon();
  }

  /** X re-renders often, so this runs again and again. */
  function place(): void {
    if (!extensionContextValid()) return teardown();
    pay?.place();
    xProfileWidget?.place();
    placeWallet();
  }

  let scheduled = false;
  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      place();
    });
  }

  const observer = new MutationObserver(schedule);
  const themeObserver = new MutationObserver(schedule);

  function deliverOrbNotificationItems(items: OrbNotificationItem[]): boolean {
    if (sheetOpen || items.length === 0) return false;
    if (!prefs) {
      pendingNotifyItems.push(...items);
      return true;
    }
    if (prefs.hidden) return false;
    if (!walletHost.isConnected) {
      place();
    }
    if (!walletHost.isConnected) return false;
    // Incoming-call items stay on the pinned row-0 pill; every other notification becomes a toast row.
    const callItems = items.filter((item) => isIncomingCallNotification(item));
    const toastItems = items.filter((item) => !isIncomingCallNotification(item));
    if (callItems.length > 0) orbPill.enqueue(callItems);
    if (toastItems.length > 0) toastStack.enqueue(toastItems);
    return true;
  }

  function onRuntimeMessage(
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ): void {
    if (isXProfileInvalidateMessage(message)) {
      xProfileWidget?.invalidate({ handle: message.handle ?? null, force: true });
      sendResponse({ invalidated: true });
      return;
    }
    if (isFloatingToggleMessage(message)) {
      // The toolbar click in floating mode, routed here by the worker: open when closed, close when open.
      if (!extensionContextValid()) return;
      if (sheetOpen) closeSheet();
      else openSheet();
      sendResponse({ toggled: true });
      return;
    }
    if (isFloatingCloseMessage(message)) {
      closeSheet();
      sendResponse({ closed: true });
      return;
    }
    if (isOrbNotifyMessage(message)) {
      sendResponse({ displayed: deliverOrbNotificationItems(message.items) });
      return;
    }
    if (
      typeof message === "object" &&
      message !== null &&
      (message as { type?: unknown }).type === CALL_STATE_MESSAGE
    ) {
      orbCallPill.update(asCallIslandState((message as { state?: unknown }).state));
      sendResponse({ rendered: orbCallPill.isActive() });
      return;
    }
    if (
      typeof message === "object" &&
      message !== null &&
      (message as { type?: unknown }).type === ORB_CALL_ENDED_MESSAGE
    ) {
      const callId = (message as { callId?: unknown }).callId;
      const resolvedCallId = typeof callId === "string" ? callId : null;
      orbPill.dismissCall(resolvedCallId);
      if ((message as { preserveLiveCall?: unknown }).preserveLiveCall !== true) {
        orbCallPill.clearIfCall(resolvedCallId);
      }
      sendResponse({ dismissed: true });
      return;
    }
    if (typeof IS_PRODUCTION !== "undefined" && IS_PRODUCTION === false && isTestOrbNotifyTrigger(message)) {
      sendResponse({
        displayed: deliverOrbNotificationItems([createSyntheticOrbNotificationItem(message.summary, WEB_ORIGIN)]),
      });
    }
  }

  function onWindowMessage(event: MessageEvent): void {
    if (event.source !== window || event.origin !== window.location.origin) return;
    if (typeof IS_PRODUCTION !== "undefined" && IS_PRODUCTION === false && isTestOrbNotifyTrigger(event.data)) {
      deliverOrbNotificationItems([createSyntheticOrbNotificationItem(event.data.summary, WEB_ORIGIN)]);
    }
  }

  let stackProbeFrame = 0;
  /**
   * Writes the stack's live row rects plus the orb anchor they were placed against onto the
   * notify host, so outside pages (and tests) can measure per-frame adjacency through the
   * closed shadow root. Anchor and rows always describe the same frame.
   */
  function writeStackProbe(anchor?: { left: number; top: number; width: number; height: number }): void {
    // Probe rows are instrumentation for development and tests only: in production the host
    // never carries live notification geometry an outside page could measure activity through.
    if (typeof IS_PRODUCTION === "undefined" || IS_PRODUCTION) return;
    try {
      stackProbeFrame += 1;
      notifyHost.dataset.frame = String(stackProbeFrame);
      if (anchor) {
        notifyHost.dataset.anchor = JSON.stringify({
          x: Math.round(anchor.left * 10) / 10,
          y: Math.round(anchor.top * 10) / 10,
          w: Math.round(anchor.width * 10) / 10,
          h: Math.round(anchor.height * 10) / 10,
        });
      }
      notifyHost.dataset.rows = JSON.stringify(
        notifyStackDom.probeRects().map((row) => ({
          kind: row.kind,
          id: row.id,
          x: Math.round(row.rect.x * 10) / 10,
          y: Math.round(row.rect.y * 10) / 10,
          w: Math.round(row.rect.width * 10) / 10,
          h: Math.round(row.rect.height * 10) / 10,
        })),
      );
    } catch {
      // Probe is best-effort; never break the stack for it.
    }
  }

  /** Mirrors the inside-shadow hover pill's expanded state onto the host for external probes. */
  function updatePillProbe(): void {
    if (typeof IS_PRODUCTION === "undefined" || IS_PRODUCTION) return;
    try {
      const rect = walletPill.getBoundingClientRect();
      walletHost.dataset.pillExpanded = rect.width > 80 && rect.height > 20 ? "true" : "false";
      walletHost.dataset.pillRect = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    } catch {
      // Probe is best-effort.
    }
  }

  function syncPortalPosition(orbRect?: { left: number; top: number; right: number; bottom: number; width: number; height: number }): void {
    orbNotificationDom.syncPosition(orbRect);
    writeStackProbe();
  }

  /** Window resize/scroll listener entry point: re-reads the orb rect internally. */
  function onViewportGeometryChanged(): void {
    syncPortalPosition();
  }

  /**
   * While the orb's own left/top transition runs (edge snap, resize settle), keep re-reading its
   * live rect each frame and re-anchoring the stack, so pills stay glued throughout the spring.
   */
  let anchorFrame = 0;
  let anchorUntil = 0;
  let lastOrbX = -1;
  let lastOrbY = -1;
  function trackOrbAnchor(durationMs = 420): void {
    if (!walletHost.isConnected) return;
    anchorUntil = Math.max(anchorUntil, performance.now() + durationMs);
    if (anchorFrame) return;
    const step = () => {
      anchorFrame = 0;
      syncPortalPosition();
      if (performance.now() < anchorUntil && walletHost.isConnected) {
        anchorFrame = requestAnimationFrame(step);
      }
    };
    anchorFrame = requestAnimationFrame(step);
  }

  /**
   * Fullscreen video: the orb and its stack hide while the document is fullscreen so they never
   * sit over a video, and the tamper watch exempts the intentional hide (see expectVisible).
   */
  let inFullscreen = false;

  function onFullscreenChange(): void {
    inFullscreen = isDocumentFullscreen(document);
    if (inFullscreen) {
      closeSheet();
      walletHost.style.display = "none";
      notifyHost.style.display = "none";
      tamperWatch.pause();
    } else {
      walletHost.style.display = "";
      notifyHost.style.display = "";
      tamperWatch.resume();
      schedule();
    }
  }

  /**
   * The sheet's frame either proves it booted (FLOAT_ALIVE ping from its own window) within
   * SHEET_CSP_FALLBACK_MS, or the page's CSP blocked it and the worker opens the side panel
   * instead so the user always gets a working wallet surface.
   */
  function handleSheetFrameBlocked(): void {
    if (!sheetAliveWatch.isArmed()) return;
    sheetAliveWatch.cancel();
    closeSheet();
    if (!extensionContextValid()) return teardown();
    void sendRuntimeMessage({ type: ORB_CSP_FALLBACK_MESSAGE });
  }

  const sheetAliveWatch = createSheetAliveWatch({
    setTimeoutFn: (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    onExpired: handleSheetFrameBlocked,
  });

  function onFloatAliveMessage(event: MessageEvent): void {
    if (isFloatAliveMessage(event.data, event.source, sheetFrame?.contentWindow)) {
      sheetAliveWatch.cancel();
    }
  }

  /**
   * Everything the orb needs only while it is shown: pointer tracking, geometry listeners,
   * fullscreen handling, the blink timer, X's DOM observers, the float-alive listener and the
   * live call-state query. A hidden orb attaches none of it; flipping the setting back on
   * reattaches and remounts without a page reload.
   */
  const activeResources = createOrbActiveResources({
    win: window,
    doc: document,
    handlers: {
      onPointerMove: (event) => onPointerMove(event as PointerEvent),
      onPointerOut: (event) => onPointerOut(event as PointerEvent),
      onViewportGeometryChanged,
      onResizeSchedule: schedule,
      onResizeRefit: refitSheet,
      onFullscreenChange,
    },
    startBlink: () => {
      blinkTimer = setTimeout(blink, 1800);
      return blinkTimer;
    },
    startObservers: () => {
      if (!onX) return;
      observer.observe(document.documentElement, { childList: true, subtree: true });
      // X flips light/dark by rewriting inline styles on html/body, not the tree: watch those
      // attributes too so the Pay button and orb re-mirror the new theme without a reload. This
      // must be a separate observer: re-observing the same target would replace the childList
      // registration above.
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
      if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ["style", "class"] });
    },
    stopObservers: () => {
      observer.disconnect();
      themeObserver.disconnect();
    },
    onAttach: () => {
      window.addEventListener("message", onFloatAliveMessage);
      tamperWatch.resume();
      queryLiveCallState();
      place();
    },
    onDetach: () => {
      window.removeEventListener("message", onFloatAliveMessage);
      sheetAliveWatch.cancel();
      closeSheet();
      idle.teardown();
      orbPill.teardown();
      toastStack.teardown();
      notifyStackDom.teardown();
      orbNotificationDom.hide();
      orbNotificationDom.refreshVisibility();
      tamperWatch.pause();
      inFullscreen = false;
      notifyHost.remove();
      walletHost.remove();
      sheetHost.remove();
      walletMounted = false;
    },
  });

  /** Attach or detach the orb's active resources so they exist exactly when the orb is on. */
  function syncOrbActiveState(): void {
    const active = Boolean(prefs) && prefs?.hidden !== true;
    if (active === activeResources.isAttached()) return;
    if (active) activeResources.attach();
    else activeResources.detach();
  }

  let tornDown = false;

  /**
   * The orb floats inside pages Fazer does not control, and its hosts are plain page DOM: a
   * hostile page can make them invisible yet clickable (the clickjacker's primitive), restyle
   * or detach them. Legitimate host state is constant - activity lives inside the closed
   * shadow tree now - so any deviation is manipulation, and the only safe answer is removing
   * every interactive orb surface from the page for the rest of its lifetime.
   */
  const tamperWatch = createOrbTamperWatch({
    hosts: () => [
      {
        element: walletHost as never,
        // The user can hide the orb entirely in settings, and before preferences load it is
        // legitimately unmounted - only a mounted-should-be-visible orb is protected.
        expectVisible: () => walletMounted && Boolean(prefs) && !prefs?.hidden && !inFullscreen,
        zIndexes: () => ["0", "2147483646"],
      },
      {
        element: notifyHost as never,
        expectVisible: () => !notifyHost.hidden && !inFullscreen,
        expectPointerEventsNone: true,
        zIndexes: () => ["2147483647"],
      },
    ],
    onTamper: (reason) => {
      console.warn("[fazer] orb host tampered with, tearing down:", reason);
      teardown();
    },
  });

  function teardown(): void {
    if (tornDown) return;
    tornDown = true;
    tamperWatch.teardown();
    removeRuntimeMessageListener(onRuntimeMessage);
    removeStorageChangedListener(onStorageChanged);
    removeEventListener("message", onWindowMessage);
    activeResources.detach();
    sheetAliveWatch.cancel();
    clearTimeout(blinkTimer);
    pillProbeObserver.disconnect();
    if (anchorFrame) {
      cancelAnimationFrame(anchorFrame);
      anchorFrame = 0;
    }
    idle.teardown();
    orbCallPill.teardown();
    orbPill.teardown();
    toastStack.teardown();
    notifyStackDom.teardown();
    orbNotificationDom.hide();
    pay?.teardown();
    xProfileWidget?.teardown();
    notifyHost.remove();
    walletHost.remove();
    sheetHost.remove();
  }

  // The orb starts paused: the tamper watch only resumes while the orb is attached, so a hidden
  // orb's removed hosts can never read as a false-positive tamper.
  tamperWatch.pause();
  addRuntimeMessageListener(onRuntimeMessage);
  addEventListener("message", onWindowMessage);

  // Measured again once page fonts load - only while the orb is actually attached.
  void document.fonts.ready.then(() => {
    pillWidth = 0;
    if (activeResources.isAttached()) schedule();
  });
}

if (shouldMountFloatingOrb(location.href, window.top === window.self, WEB_ORIGIN) && extensionContextValid()) {
  initFloatingOrb();
}
