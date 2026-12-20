import { BRAND_PALETTES } from "./brand.ts";
import { postToFrame } from "./frame-post.ts";
import { addStorageChangedListener, readLocalStorage, sendRuntimeMessage, writeLocalStorage } from "./extension-context.ts";
import {
  isOpenSidePanelMessage,
  OPEN_SIDE_PANEL_MESSAGE,
} from "./extension-mode.ts";
import { ORB_OPEN_OPTIONS_MESSAGE } from "./orb-sites.ts";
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

/**
 * The website's settings, in the side panel, can show and change the floating orb toggle that
 * belongs to the extension. Only messages from this page's own frame, at the Fazer site's origin,
 * count.
 *
 * It also relays the website's one navigation request - open the wallet in the browser's side
 * panel - to the worker. The message carries nothing but its type, so there is nothing to
 * validate beyond the exact shape.
 */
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
    } else if (
      typeof message === "object" &&
      message !== null &&
      Object.keys(message).length === 1 &&
      (message as Record<string, unknown>).type === ORB_OPEN_OPTIONS_MESSAGE
    ) {
      void sendRuntimeMessage({ type: ORB_OPEN_OPTIONS_MESSAGE });
    }
  });

  addStorageChangedListener((changes, area) => {
    if (area !== "local") return;
    if (SYNC_KEY in changes) {
      const sync = asSyncHint(changes[SYNC_KEY].newValue);
      document.documentElement.dataset.theme = sync.theme;
      document.documentElement.style.setProperty("--fazer-brand", BRAND_PALETTES[sync.palette].base);
      postToFrame(frame, webOrigin, { type: FAZER_THEME, theme: sync.theme, palette: sync.palette });
    }
  });

  applySyncHint();
}
