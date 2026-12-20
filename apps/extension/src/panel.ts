import { BRAND_PALETTES } from "./brand.ts";
import { revealWhenReady } from "./frame-reveal.ts";
import {
  asConsumedAt,
  asSyncHint,
  DEFAULT_SYNC_HINT,
  isUnconsumedOpenRequest,
  OPEN_CONSUMED_KEY,
  OPEN_KEY,
  type OpenRequest,
  type PanelView,
  panelUrl,
  SYNC_KEY,
  type SyncHint,
} from "./messages.ts";
import { connectUnifiedIframeBridge } from "./iframe-bridge.ts";
import { connectSettings } from "./settings-bridge.ts";
import { asUnifiedState, UNIFIED_STATE_KEY } from "./sync-store.ts";

/** Website origin, injected at build time (FAZER_WEB_ORIGIN). */
declare const WEB_ORIGIN: string;

/**
 * The side panel: the Fazer website in a frame, pointed at whoever Pay was pressed for, or at the wallet.
 * The website does everything else, with its own session, which is why the extension has access to the
 * Fazer site.
 */

const frame = document.getElementById("site") as HTMLIFrameElement;
const load = revealWhenReady(frame, WEB_ORIGIN);
let sync: SyncHint = DEFAULT_SYNC_HINT;
let unifiedSignedIn = false;

function applySync(): void {
  document.documentElement.dataset.theme = sync.theme;
  document.documentElement.style.setProperty("--fazer-brand", BRAND_PALETTES[sync.palette].base);
}

function show(view: PanelView): void {
  applySync();
  const signedInHint = sync.signedIn || unifiedSignedIn;
  load(
    sync.updatedAt > 0
      ? panelUrl(WEB_ORIGIN, view, sync.theme, { surface: "sidepanel", palette: sync.palette, signedInHint })
      : panelUrl(WEB_ORIGIN, view, undefined, { surface: "sidepanel", signedInHint }),
  );
}

/** The press on screen, by when it happened. */
let shownAt = 0;

/**
 * Newest press timestamp this panel has shown, mirrored into session storage. A press is consumed
 * exactly once across bare reopenings: closing the panel and opening it again inside the freshness
 * window never replays a payment nobody just asked for.
 */
let consumedAt = 0;

/** Each press shows its view once. A new press loads even the same page again, since that page may have moved on to another view. */
function follow(request: OpenRequest): void {
  if (request.at === shownAt) return;
  shownAt = request.at;
  if (request.at > consumedAt) {
    consumedAt = request.at;
    void chrome.storage.session.set({ [OPEN_CONSUMED_KEY]: request.at }).catch(() => {});
  }
  show(request);
}

connectSettings(frame, WEB_ORIGIN);
connectUnifiedIframeBridge(frame, WEB_ORIGIN);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (UNIFIED_STATE_KEY in changes) {
    unifiedSignedIn = asUnifiedState(changes[UNIFIED_STATE_KEY].newValue).auth.authenticated;
  }
  if (SYNC_KEY in changes) {
    sync = asSyncHint(changes[SYNC_KEY].newValue);
    applySync();
  }
});

// A press of Pay or of the wallet button while the panel is open moves it there.
chrome.storage.session.onChanged.addListener((changes) => {
  const request: unknown = changes[OPEN_KEY]?.newValue;
  if (!isUnconsumedOpenRequest(request, Date.now(), consumedAt)) return;
  follow(request);
});

// Opening: only an explicit press (the in-page Pay button, or the wallet button) decides the view.
// Merely opening the panel always lands on the wallet - never on a profile payment screen, and no
// profile is ever probed just because the tab beside the panel happens to be on one.
void (async () => {
  const [storedLocal, stored] = await Promise.all([
    chrome.storage.local.get([SYNC_KEY, UNIFIED_STATE_KEY]),
    chrome.storage.session.get([OPEN_KEY, OPEN_CONSUMED_KEY]),
  ]);
  sync = asSyncHint(storedLocal[SYNC_KEY]);
  unifiedSignedIn = asUnifiedState(storedLocal[UNIFIED_STATE_KEY]).auth.authenticated;
  applySync();
  consumedAt = asConsumedAt(stored[OPEN_CONSUMED_KEY]);
  const request: unknown = stored[OPEN_KEY];
  if (isUnconsumedOpenRequest(request, Date.now(), consumedAt)) return follow(request);
  show({ view: "wallet" });
})();
