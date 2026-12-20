/**
 * Fazer extension surface helpers.
 *
 * The extension uses Chrome's Side Panel as its single wallet surface: the toolbar icon opens
 * and closes the panel natively (`openPanelOnActionClick: true`), and the floating orb sends
 * `OPEN_SIDE_PANEL_MESSAGE` to open the panel directly. There is no floating wallet sheet and no
 * toolbar popup wallet.
 */

/**
 * False where content scripts cannot run: browser-internal pages, the Chrome Web Store, and
 * non-web schemes.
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
 * False where the floating orb can never mount: everything `canInjectContentScript` rejects,
 * plus Fazer's own origin where the orb is suppressed by policy.
 */
export function isFloatingOrbSupportedUrl(url: unknown, webOrigin?: string): boolean {
  if (!canInjectContentScript(url)) return false;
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

/** From the content script (orb press) or an extension frame: open the wallet in the side panel. */
export const OPEN_SIDE_PANEL_MESSAGE = "fazer/open-side-panel";

function isExactType(message: unknown, type: string): boolean {
  if (typeof message !== "object" || message === null) return false;
  return Object.keys(message).length === 1 && (message as Record<string, unknown>).type === type;
}

export function isOpenSidePanelMessage(message: unknown): boolean {
  return isExactType(message, OPEN_SIDE_PANEL_MESSAGE);
}
