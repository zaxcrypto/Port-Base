import { BRAND_PALETTES } from "./brand.ts";
import { MIKA_KEY, MIKA_SIZE_KEY, mikaSize, validMikaSize } from "./mika.ts";
import { EXTENSION_CALL_OWNER_MESSAGE, EXTENSION_OFFSCREEN_OWNER_SESSION_KEY } from "./offscreen-call-crypto.ts";
import { postToFrame } from "./frame-post.ts";
import { addStorageChangedListener, readLocalStorage, sendRuntimeMessage, writeLocalStorage } from "./extension-context.ts";
import {
  isOpenSidePanelMessage,
  OPEN_SIDE_PANEL_MESSAGE,
} from "./extension-mode.ts";
import {
  ALL_SITES_ORIGINS,
  asOrbSitesPrefs,
  domainToMatchPatterns,
  MAX_CUSTOM_ORB_DOMAINS,
  normalizeCustomDomain,
  ORB_OPEN_OPTIONS_MESSAGE,
  ORB_SITES_ADD_MESSAGE,
  ORB_SITES_GET_MESSAGE,
  ORB_SITES_KEY,
  ORB_SITES_REMOVE_MESSAGE,
  ORB_SITES_SET_ALL_MESSAGE,
  ORB_SITES_STATE_MESSAGE,
  ORB_SITES_SYNC_MESSAGE,
  type OrbSitesPrefs,
} from "./orb-sites.ts";
import {
  asFloatingPrefs,
  asSyncHint,
  FAZER_THEME,
  FLOATING_KEY,
  type FloatingState,
  isFloatingGet,
  isFloatingSet,
  isSyncMessage,
  SYNC_KEY,
} from "./messages.ts";

let activePermissionSheet: HTMLElement | null = null;

function showPermissionConfirmSheet(origins: string[], label: string): Promise<boolean> {
  if (typeof document === "undefined" || !document.body) return Promise.resolve(false);
  activePermissionSheet?.remove();
  activePermissionSheet = null;

  return new Promise((resolve) => {
    const isDark = document.documentElement.dataset.theme === "dark";
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--fazer-brand").trim() || "#33b7dd";

    const host = document.createElement("div");
    host.setAttribute("data-fazer-orb-permission", "true");
    host.style.cssText = [
      "position:fixed",
      "inset:0",
      "z-index:2147483647",
      "display:flex",
      "flex-direction:column",
      "justify-content:flex-end",
      "align-items:center",
      "backdrop-filter:blur(12px)",
      "-webkit-backdrop-filter:blur(12px)",
      "background:transparent",
      "font-family:'Instrument Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
    ].join(";");

    const sheet = document.createElement("div");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.style.cssText = [
      "width:100%",
      "max-width:480px",
      "border-radius:36px 36px 0 0",
      `background:${isDark ? "#0d0d11" : "#ffffff"}`,
      `color:${isDark ? "#f4f2f8" : "#0d1017"}`,
      `border-top:1px solid ${isDark ? "#202327" : "#e3e6eb"}`,
      "box-shadow:0 -12px 40px rgba(0,0,0,0.18)",
      "padding:12px 20px 24px",
      "display:flex",
      "flex-direction:column",
      "gap:16px",
      "box-sizing:border-box",
    ].join(";");

    const handle = document.createElement("div");
    handle.style.cssText = [
      "width:48px",
      "height:6px",
      "border-radius:9999px",
      `background:${isDark ? "#334155" : "#cbd5e1"}`,
      "margin:0 auto",
    ].join(";");

    const title = document.createElement("h2");
    title.textContent = `Allow ${label}`;
    title.style.cssText = [
      "margin:0",
      "text-align:center",
      "font-size:17px",
      "font-weight:700",
      "letter-spacing:-0.02em",
      "overflow:hidden",
      "text-overflow:ellipsis",
      "white-space:nowrap",
    ].join(";");

    const actions = document.createElement("div");
    actions.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:10px;";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancel";
    cancelBtn.style.cssText = [
      "height:42px",
      "border-radius:9999px",
      `border:1px solid ${isDark ? "rgba(255,255,255,0.15)" : "rgba(0,0,0,0.1)"}`,
      `background:${isDark ? "#12151c" : "#ffffff"}`,
      `color:${isDark ? "#ffffff" : "#0d1017"}`,
      "font:600 14px/1 inherit",
      "cursor:pointer",
    ].join(";");

    const allowBtn = document.createElement("button");
    allowBtn.type = "button";
    allowBtn.textContent = "Allow";
    allowBtn.style.cssText = [
      "height:42px",
      "border-radius:9999px",
      "border:0",
      `background:${accent}`,
      "color:#ffffff",
      "font:600 14px/1 inherit",
      "cursor:pointer",
    ].join(";");

    let settled = false;
    const finish = (granted: boolean): void => {
      if (settled) return;
      settled = true;
      host.remove();
      if (activePermissionSheet === host) activePermissionSheet = null;
      resolve(granted);
    };

    host.addEventListener("click", (event) => {
      if (event.target === host) finish(false);
    });
    cancelBtn.addEventListener("click", () => finish(false));
    allowBtn.addEventListener("click", () => {
      void chrome.permissions
        .request({ origins })
        .then((granted) => finish(granted))
        .catch(() => finish(false));
    });

    actions.append(cancelBtn, allowBtn);
    sheet.append(handle, title, actions);
    host.append(sheet);
    document.body.append(host);
    activePermissionSheet = host;
  });
}

async function requestHostPermissionWithFallback(origins: string[], label: string): Promise<boolean> {
  if (!chrome.permissions?.request) return false;
  const already = await chrome.permissions.contains?.({ origins }).catch(() => false);
  if (already) return true;
  try {
    return await chrome.permissions.request({ origins });
  } catch {
    return await showPermissionConfirmSheet(origins, label);
  }
}

/**
 * The website's settings, in the side panel, can show and change the floating orb toggle and
 * Orb Websites allowlist that belong to the extension. Only messages from this page's own frame,
 * at the Fazer site's origin, count.
 *
 * It also relays the website's navigation requests - open the wallet in the browser's side
 * panel, or open the Orb Websites options tab - to the worker.
 */
const CALL_OWNER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParsedCallOwnerResponse =
  | { status: "owned"; callId: string }
  | { status: "absent"; callId: null }
  | { status: "unknown"; callId: null };

/**
 * Classifies the worker's EXTENSION_CALL_OWNER_MESSAGE reply strictly.
 * Only an authoritative `{ ok: true, callId: null }` means confirmed absent;
 * transport failure, missing `ok: true`, `{ ok: false }`, or invalid payloads stay "unknown".
 */
export function parseCallOwnerResponse(response: unknown): ParsedCallOwnerResponse {
  if (typeof response !== "object" || response === null) {
    return { status: "unknown", callId: null };
  }
  const record = response as Record<string, unknown>;
  if (record.ok !== true || !("callId" in record)) {
    return { status: "unknown", callId: null };
  }
  if (record.callId === null) {
    return { status: "absent", callId: null };
  }
  if (typeof record.callId === "string" && CALL_OWNER_UUID_RE.test(record.callId)) {
    return { status: "owned", callId: record.callId };
  }
  return { status: "unknown", callId: null };
}

export function connectSettings(frame: HTMLIFrameElement, webOrigin: string): void {
  function applySyncHint(): void {
    void readLocalStorage(SYNC_KEY).then((stored) => {
      const sync = asSyncHint(stored[SYNC_KEY]);
      document.documentElement.dataset.theme = sync.theme;
      document.documentElement.style.setProperty("--fazer-brand", BRAND_PALETTES[sync.palette].base);
    });
  }

  async function tellFloating(): Promise<void> {
    const stored = await readLocalStorage(FLOATING_KEY);
    const state: FloatingState = { type: "fazer/floating", visible: !asFloatingPrefs(stored[FLOATING_KEY]).hidden };
    postToFrame(frame, webOrigin, state);
  }

  async function tellSize(): Promise<void> {
    const stored = await readLocalStorage(MIKA_SIZE_KEY);
    postToFrame(frame, webOrigin, { type: "fazer/companion-size/state", size: mikaSize(stored[MIKA_SIZE_KEY]) });
  }

  async function tellCompanion(): Promise<void> {
    const stored = await readLocalStorage(MIKA_KEY);
    const companion = stored[MIKA_KEY] === true ? "mika" : "orb";
    postToFrame(frame, webOrigin, { type: "fazer/companion/state", companion });
  }

  let latestCallOwnerSeq = 0;
  let appliedCallOwnerSeq = 0;

  async function tellCallOwner(reqId?: number): Promise<void> {
    const seq = ++latestCallOwnerSeq;
    const response = await sendRuntimeMessage({ type: EXTENSION_CALL_OWNER_MESSAGE, query: true });
    // Drop late async replies if a newer ownership query or storage event already resolved.
    if (seq <= appliedCallOwnerSeq) return;
    appliedCallOwnerSeq = seq;
    const parsed = parseCallOwnerResponse(response);
    postToFrame(frame, webOrigin, {
      type: "fazer/call-owner/state",
      status: parsed.status,
      callId: parsed.callId,
      seq,
      ...(typeof reqId === "number" && Number.isFinite(reqId) ? { reqId } : {}),
    });
  }

  async function readOrbSites(): Promise<OrbSitesPrefs> {
    const stored = await readLocalStorage(ORB_SITES_KEY);
    return asOrbSitesPrefs(stored[ORB_SITES_KEY]);
  }

  async function tellOrbSites(error: string | null = null): Promise<void> {
    const prefs = await readOrbSites();
    postToFrame(frame, webOrigin, { type: ORB_SITES_STATE_MESSAGE, prefs, error });
  }

  async function saveOrbSites(next: OrbSitesPrefs): Promise<void> {
    await writeLocalStorage({ [ORB_SITES_KEY]: next });
    void sendRuntimeMessage({ type: ORB_SITES_SYNC_MESSAGE });
    await tellOrbSites(null);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.origin !== webOrigin) return;
    const message: unknown = event.data;
    if (isSyncMessage(message)) {
      void (async () => {
        const stored = await readLocalStorage(SYNC_KEY);
        const prev = asSyncHint(stored[SYNC_KEY]);
        const next = {
          signedIn: typeof message.signedIn === "boolean" ? message.signedIn : prev.signedIn,
          theme: message.theme,
          palette: message.palette,
          // The network mode is never rewritten here: it belongs to the explicit-intent channel,
          // and echoing a frame's mirrored copy back would let a stale surface flip the system.
          networkMode: prev.networkMode,
          updatedAt: Date.now(),
        };
        if (prev.signedIn !== next.signedIn || prev.theme !== next.theme || prev.palette !== next.palette) {
          await writeLocalStorage({ [SYNC_KEY]: next });
        }
      })();
    } else if (isFloatingGet(message)) {
      void tellFloating();
    } else if (isFloatingSet(message)) {
      void (async () => {
        const stored = await readLocalStorage(FLOATING_KEY);
        const { spot } = asFloatingPrefs(stored[FLOATING_KEY]);
        await writeLocalStorage({ [FLOATING_KEY]: message.visible ? { spot } : { hidden: true, spot } });
        await tellFloating();
      })();
    } else if (isOpenSidePanelMessage(message)) {
      void sendRuntimeMessage({ type: OPEN_SIDE_PANEL_MESSAGE });
    } else if (typeof message === "object" && message !== null) {
      const data = message as Record<string, unknown>;
      const keys = Object.keys(data);
      if (keys.length === 1 && data.type === ORB_OPEN_OPTIONS_MESSAGE) {
        void sendRuntimeMessage({ type: ORB_OPEN_OPTIONS_MESSAGE });
      } else if (
        data.type === "fazer/call-owner/get" &&
        (keys.length === 1 || (keys.length === 2 && typeof data.reqId === "number" && Number.isFinite(data.reqId)))
      ) {
        void tellCallOwner(typeof data.reqId === "number" ? data.reqId : undefined);
      } else if (keys.length === 1 && data.type === "fazer/companion-size/get") {
        void tellSize();
      } else if (keys.length === 2 && data.type === "fazer/companion-size/set" && validMikaSize(data.size)) {
        void writeLocalStorage({ [MIKA_SIZE_KEY]: data.size }).then(tellSize);
      } else if (keys.length === 1 && data.type === "fazer/companion/get") {
        void tellCompanion();
      } else if (
        keys.length === 2 &&
        data.type === "fazer/companion/set" &&
        (data.companion === "orb" || data.companion === "mika")
      ) {
        const nextMika = data.companion === "mika";
        void (async () => {
          await writeLocalStorage({ [MIKA_KEY]: nextMika });
          await tellCompanion();
        })();
      } else if (keys.length === 1 && data.type === ORB_SITES_GET_MESSAGE) {
        void tellOrbSites(null);
      } else if (data.type === ORB_SITES_ADD_MESSAGE && typeof data.domain === "string") {
        void (async () => {
          const clean = normalizeCustomDomain(data.domain as string);
          if (!clean) {
            await tellOrbSites("Enter a valid domain like tradingview.com.");
            return;
          }
          const prefs = await readOrbSites();
          if (prefs.customDomains.includes(clean)) {
            await tellOrbSites("Already added.");
            return;
          }
          if (prefs.customDomains.length >= MAX_CUSTOM_ORB_DOMAINS) {
            await tellOrbSites(`You can add up to ${MAX_CUSTOM_ORB_DOMAINS} websites.`);
            return;
          }
          const granted = await requestHostPermissionWithFallback(domainToMatchPatterns(clean), clean);
          if (!granted) {
            await tellOrbSites("Permission not granted.");
            return;
          }
          await saveOrbSites({ ...prefs, customDomains: [...prefs.customDomains, clean] });
        })();
      } else if (data.type === ORB_SITES_REMOVE_MESSAGE && typeof data.domain === "string") {
        void (async () => {
          const clean = normalizeCustomDomain(data.domain as string);
          if (!clean) {
            await tellOrbSites(null);
            return;
          }
          const prefs = await readOrbSites();
          const next: OrbSitesPrefs = {
            ...prefs,
            customDomains: prefs.customDomains.filter((entry) => entry !== clean),
          };
          await saveOrbSites(next);
          if (!next.allSites) {
            void chrome.permissions?.remove?.({ origins: domainToMatchPatterns(clean) }).catch(() => {});
          }
        })();
      } else if (data.type === ORB_SITES_SET_ALL_MESSAGE && typeof data.allSites === "boolean") {
        const nextAllSites = data.allSites;
        void (async () => {
          const prefs = await readOrbSites();
          if (nextAllSites) {
            const granted = await requestHostPermissionWithFallback([...ALL_SITES_ORIGINS], "All Websites");
            if (!granted) {
              await tellOrbSites("Permission not granted.");
              return;
            }
          } else {
            await chrome.permissions?.remove?.({ origins: [...ALL_SITES_ORIGINS] }).catch(() => {});
          }
          await saveOrbSites({ ...prefs, allSites: nextAllSites });
        })();
      }
    }
  });

  addStorageChangedListener((changes, area) => {
    if (area === "session" && EXTENSION_OFFSCREEN_OWNER_SESSION_KEY in changes) {
      void tellCallOwner();
      return;
    }
    if (area !== "local") return;
    if (SYNC_KEY in changes) {
      const sync = asSyncHint(changes[SYNC_KEY].newValue);
      document.documentElement.dataset.theme = sync.theme;
      document.documentElement.style.setProperty("--fazer-brand", BRAND_PALETTES[sync.palette].base);
      postToFrame(frame, webOrigin, { type: FAZER_THEME, theme: sync.theme, palette: sync.palette });
    }
    if (ORB_SITES_KEY in changes) {
      void tellOrbSites(null);
    }
    if (MIKA_SIZE_KEY in changes) void tellSize();
    if (MIKA_KEY in changes) {
      void tellCompanion();
    }
  });

  applySyncHint();
}
