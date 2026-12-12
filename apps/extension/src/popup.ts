import { BRAND_PALETTES } from "./brand.ts";
import { revealWhenReady } from "./frame-reveal.ts";
import { asSyncHint, panelUrl, SYNC_KEY } from "./messages.ts";
import { asExtensionMode, EXT_MODE_KEY, isOpenSidePanelMessage, POPUP_OPENED_MESSAGE } from "./extension-mode.ts";
import { connectUnifiedIframeBridge } from "./iframe-bridge.ts";
import { connectSettings } from "./settings-bridge.ts";

/** Website origin, injected at build time (FAZER_WEB_ORIGIN). */
declare const WEB_ORIGIN: string;

/**
 * The popup: the Fazer wallet under the toolbar icon, like other wallets. It is the Fazer website in a frame,
 * the same page as the side panel, so it has the same session and the website does everything else.
 *
 * One wallet surface at a time: opening here tells the worker (which closes every floating sheet), and
 * if the display mode flips to `floating` while the popup is open, the popup closes itself - no browser
 * API can close someone else's popup, but this page can always close its own window.
 */

const frame = document.getElementById("site") as HTMLIFrameElement;
connectSettings(frame, WEB_ORIGIN);
connectUnifiedIframeBridge(frame, WEB_ORIGIN);
const load = revealWhenReady(frame, WEB_ORIGIN);

void chrome.runtime.sendMessage({ type: POPUP_OPENED_MESSAGE }).catch(() => { });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(EXT_MODE_KEY in changes)) return;
  if (asExtensionMode(changes[EXT_MODE_KEY].newValue) === "floating") window.close();
});

let currentWindowId: number | null = null;
void chrome.sidePanel?.setOptions?.({ enabled: true }).catch(() => { });

// Open the Side Panel synchronously inside the user-gesture message turn from the embedded
// Fazer header button (before any await drops transient user activation in Chrome MV3).
// Close the popup only after `sidePanel.open` resolves so the popup never disappears silently.
window.addEventListener("message", (event) => {
  if (event.source !== frame.contentWindow || event.origin !== WEB_ORIGIN) return;
  if (!isOpenSidePanelMessage(event.data)) return;
  if (currentWindowId !== null && typeof chrome.sidePanel?.open === "function") {
    void chrome.sidePanel
      .open({ windowId: currentWindowId })
      .then(() => window.close())
      .catch((err) => {
        console.warn("[fazer] popup sidePanel.open failed", err);
      });
    return;
  }
  void chrome.windows
    .getCurrent()
    .then(async (win) => {
      if (typeof win?.id === "number" && typeof chrome.sidePanel?.open === "function") {
        await chrome.sidePanel.open({ windowId: win.id });
        window.close();
      }
    })
    .catch((err) => {
      console.warn("[fazer] popup sidePanel.open fallback failed", err);
    });
});

void Promise.all([
  chrome.storage.local.get(SYNC_KEY),
  chrome.windows.getCurrent().catch(() => null),
]).then(async ([stored, win]) => {
  if (typeof win?.id === "number") currentWindowId = win.id;
  // The side panel already open means this click was its toggle-off: Chrome opened the popup
  // before anyone could stop it, so the popup closes the panel and itself without ever loading
  // the framed website - zero backend requests, and no second wallet surface ever stacks up.
  try {
    const runtimeWithContexts = chrome.runtime as unknown as {
      getContexts?: (filter: { contextTypes: string[] }) => Promise<{ contextType?: string }[]>;
    };
    if (typeof runtimeWithContexts.getContexts === "function") {
      const contexts = await runtimeWithContexts.getContexts({ contextTypes: ["SIDE_PANEL"] });
      if (contexts.some((context) => context.contextType === "SIDE_PANEL")) {
        await chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});
        await chrome.sidePanel.setOptions({ enabled: true }).catch(() => {});
        window.close();
        return;
      }
    }
  } catch {
    // Context detection is best-effort; failure falls through to the normal popup.
  }
  const sync = asSyncHint(stored[SYNC_KEY]);
  document.documentElement.dataset.theme = sync.theme;
  document.documentElement.style.setProperty("--fazer-brand", BRAND_PALETTES[sync.palette].base);
  load(
    sync.updatedAt > 0
      ? panelUrl(WEB_ORIGIN, { view: "wallet" }, sync.theme, { surface: "popup", palette: sync.palette })
      : panelUrl(WEB_ORIGIN, { view: "wallet" }, undefined, { surface: "popup" }),
  );
});
