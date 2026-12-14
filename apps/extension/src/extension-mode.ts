/**
 * The extension's display mode: which single wallet surface the user picked.
 *
 * `floating` - the toolbar icon toggles the in-page floating wallet sheet on the active tab
 *   (falling back to the side panel where content scripts cannot run), and the orb keeps
 *   toggling that same sheet. The toolbar popup never opens.
 * `popup` - the toolbar icon opens the classic toolbar popup, and the orb asks the worker
 *   to open that same popup (`chrome.action.openPopup`, with a side-panel fallback). The
 *   floating sheet never opens.
 *
 * Either way exactly one wallet surface is ever open: switching to `popup` closes every open
 * floating sheet, an opening popup closes them too, and an open popup closes itself the moment
 * the mode flips to `floating`. The orb itself always stays mounted for notifications and
 * incoming/active calls in both modes.
 */
export type ExtensionMode = "floating" | "popup";

/** Where the mode lives, in local storage, next to the floating button's own prefs. */
export const EXT_MODE_KEY = "extensionMode";

export const DEFAULT_EXTENSION_MODE: ExtensionMode = "floating";

/** Stored values are read back defensively: anything unexpected means the default. */
export function asExtensionMode(value: unknown): ExtensionMode {
  return value === "popup" ? "popup" : "floating";
}

/**
 * What the toolbar action's popup must be for the mode. An empty popup is what makes a click
 * fire `chrome.action.onClicked` instead of opening popup.html, which is how floating mode
 * routes the click to the in-page sheet.
 */
export function popupPathForMode(mode: ExtensionMode): string {
  return mode === "popup" ? "popup.html" : "";
}

/**
 * False where content scripts cannot run, so the floating sheet cannot mount there either:
 * browser-internal pages, the Chrome Web Store, and non-web schemes. The toolbar click in
 * floating mode falls back to the side panel on these (and on any tab where the toggle
 * message itself fails, which this cheap pre-check only short-circuits).
 */
export function canInjectContentScript(url: unknown): boolean {
  if (typeof url !== "string" || url.length === 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "chrome.google.com" || host === "chromewebstore.google.com") return false;
  return true;
}

/**
 * False where the floating orb can never mount, so a toolbar click there has no sheet to
 * toggle: everything canInjectContentScript rejects, plus Fazer's own origin where the orb
 * is suppressed by policy. An empty or unreadable URL counts as unsupported too: inside
 * chrome.action.onClicked the click itself is the activeTab invocation grant, so normal
 * pages always arrive with a visible URL and only pages closed to the extension stay blank.
 * The classifier is pure and synchronous so the click listener can branch before any await,
 * while Chromium's transient user gesture is unquestionably alive.
 */
export function isFloatingOrbSupportedUrl(url: unknown, webOrigin?: string): boolean {
  if (!canInjectContentScript(url)) return false;
  // canInjectContentScript already validated the parse, so this cannot throw.
  const parsed = new URL(url as string);
  const host = parsed.hostname.toLowerCase();
  if (host === "fazer.pro" || host.endsWith(".fazer.pro")) return false;
  if (webOrigin) {
    try {
      if (parsed.origin === new URL(webOrigin).origin) return false;
    } catch {
      // Invalid build-time origin; the fazer.pro check above still applies.
    }
  }
  return true;
}

/** From the website inside an extension frame: open the side panel, and close the surface it was asked from. */
export const OPEN_SIDE_PANEL_MESSAGE = "fazer/open-side-panel";

/** From the worker to a tab's content script: toggle the floating wallet sheet (open when closed, close when open). */
export const FLOATING_TOGGLE_MESSAGE = "fazer/floating/toggle";

/** From the worker to content scripts: close any open floating wallet sheet. */
export const FLOATING_CLOSE_MESSAGE = "fazer/floating/close";

/** From the content script to the worker: the orb was pressed in popup mode - open the toolbar popup. */
export const ORB_OPEN_POPUP_MESSAGE = "fazer/orb/open-popup";

/** From the popup page to the worker, on every load: the toolbar popup just opened. */
export const POPUP_OPENED_MESSAGE = "fazer/popup/opened";

/** From the website in an extension frame: read the display mode. The frame answers with an ExtensionModeState. */
export const EXT_MODE_GET = "fazer/extension-mode/get";

/** From the website in an extension frame: pick the display mode. */
export interface ExtensionModeSetMessage {
  type: "fazer/extension-mode/set";
  mode: ExtensionMode;
}

/** From the frame to the website in it: which display mode is active. */
export interface ExtensionModeState {
  type: "fazer/extension-mode";
  mode: ExtensionMode;
}

function isExactType(message: unknown, type: string): boolean {
  if (typeof message !== "object" || message === null) return false;
  return Object.keys(message).length === 1 && (message as Record<string, unknown>).type === type;
}

export function isOpenSidePanelMessage(message: unknown): boolean {
  return isExactType(message, OPEN_SIDE_PANEL_MESSAGE);
}

export function isFloatingToggleMessage(message: unknown): boolean {
  return isExactType(message, FLOATING_TOGGLE_MESSAGE);
}

export function isFloatingCloseMessage(message: unknown): boolean {
  return isExactType(message, FLOATING_CLOSE_MESSAGE);
}

export function isOrbOpenPopupMessage(message: unknown): boolean {
  return isExactType(message, ORB_OPEN_POPUP_MESSAGE);
}

export function isPopupOpenedMessage(message: unknown): boolean {
  return isExactType(message, POPUP_OPENED_MESSAGE);
}

export function isExtensionModeGet(message: unknown): boolean {
  return isExactType(message, EXT_MODE_GET);
}

export function isExtensionModeSet(message: unknown): message is ExtensionModeSetMessage {
  if (typeof message !== "object" || message === null) return false;
  const { type, mode } = message as Record<string, unknown>;
  return Object.keys(message).length === 2 && type === "fazer/extension-mode/set" && (mode === "floating" || mode === "popup");
}
