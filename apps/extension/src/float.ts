import { BRAND_PALETTES } from "./brand.ts";
import { revealWhenReady } from "./frame-reveal.ts";
import { connectUnifiedIframeBridge } from "./iframe-bridge.ts";
import { ALLOWED_EMBED_ORIGINS, asSyncHint, FAZER_CLOSE, FAZER_READY, isClose, isProfile, panelUrl, SYNC_KEY } from "./messages.ts";
import { ORB_OPEN_URL_MESSAGE } from "./orb-notifications.ts";
import { FLOAT_ALIVE_MESSAGE } from "./orb-lifecycle.ts";
import { readLocalStorage, sendRuntimeMessage } from "./extension-context.ts";
import { connectSettings } from "./settings-bridge.ts";

/** Website origin, injected at build time (FAZER_WEB_ORIGIN). */
declare const WEB_ORIGIN: string;

/**
 * The wallet on X: the content script draws a card on x.com that frames this page, and this page frames
 * the Fazer website, the same page as the popup. X's page can't read or script this page, and the website
 * only listens to this page, by its extension origin, so X can't pass for either. The website sees x.com
 * above it, though, and asks for more there: a passkey on every payment, and Send in plain view.
 *
 * With `mode=pay`, this same page is the in-page Send Wizard's middle frame: it points the website at the
 * recipient, and forwards only the exact close message up to the content script's modal.
 */

const frame = document.getElementById("site") as HTMLIFrameElement;
const params = new URLSearchParams(location.search);
const mode = params.get("mode");
let stageTimer: ReturnType<typeof setTimeout> | null = null;
let swapTimer: ReturnType<typeof setTimeout> | null = null;
let currentUrl = "";
let payPlatform: string | null = null;
let payHandle: string | null = null;

function cancelBootStage(): void {
  if (stageTimer) clearTimeout(stageTimer);
  if (swapTimer) clearTimeout(swapTimer);
  stageTimer = null;
  swapTimer = null;
}

function resetBootBrand(): void {
  const boot = document.querySelector<HTMLElement>(".boot");
  const brand = document.querySelector<HTMLElement>(".boot-brand");
  const logo = document.querySelector<HTMLImageElement>(".boot-logo");
  const wordmark = document.querySelector<HTMLElement>(".boot-wordmark");
  brand?.classList.remove("switching");
  if (logo) {
    logo.src = "fazer-icon-3d.svg";
    logo.classList.remove("boot-logo-platform");
  }
  if (wordmark) {
    wordmark.textContent = "Fazer";
    wordmark.classList.remove("boot-wordmark-status");
  }
  boot?.setAttribute("aria-label", "Loading Fazer");
}

function hideRecovery(): void {
  const statusEl = document.querySelector<HTMLElement>(".boot-status");
  const recoveryEl = document.querySelector<HTMLElement>(".boot-recovery");
  if (statusEl) {
    statusEl.textContent = "";
    statusEl.hidden = true;
  }
  if (recoveryEl) recoveryEl.hidden = true;
}

function showSlowStatus(): void {
  if (document.body.classList.contains("ready")) return;
  const statusEl = document.querySelector<HTMLElement>(".boot-status");
  if (statusEl) {
    statusEl.textContent = "Still loading Fazer...";
    statusEl.hidden = false;
  }
}

function showRecovery(): void {
  cancelBootStage();
  resetBootBrand();
  const statusEl = document.querySelector<HTMLElement>(".boot-status");
  const recoveryEl = document.querySelector<HTMLElement>(".boot-recovery");
  if (statusEl) {
    statusEl.textContent = "Unable to reach Fazer right now.";
    statusEl.hidden = false;
  }
  if (recoveryEl) recoveryEl.hidden = false;
}

function scheduleProfileVerificationSplash(platform: string): void {
  cancelBootStage();
  stageTimer = setTimeout(() => {
    stageTimer = null;
    if (document.body.classList.contains("ready")) return;
    const boot = document.querySelector<HTMLElement>(".boot");
    const brand = document.querySelector<HTMLElement>(".boot-brand");
    const logo = document.querySelector<HTMLImageElement>(".boot-logo");
    const wordmark = document.querySelector<HTMLElement>(".boot-wordmark");
    if (!brand || !logo || !wordmark) return;
    const apply = () => {
      if (document.body.classList.contains("ready")) return;
      logo.src = `brand/${platform}.svg`;
      logo.classList.add("boot-logo-platform");
      wordmark.textContent = "Verifying user profile";
      wordmark.classList.add("boot-wordmark-status");
      boot?.setAttribute("aria-label", "Verifying user profile");
      brand.classList.remove("switching");
    };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      apply();
      return;
    }
    brand.classList.add("switching");
    swapTimer = setTimeout(() => {
      swapTimer = null;
      apply();
    }, 180);
  }, 850);
}

function tellParentReady(): void {
  const parentOrigin = window.location.ancestorOrigins?.[0];
  if (mode === "pay" && parentOrigin && ALLOWED_EMBED_ORIGINS.has(parentOrigin) && window.parent !== window) {
    window.parent.postMessage({ type: FAZER_READY }, parentOrigin);
  }
  tellParentAlive();
}

/**
 * The content script's CSP watchdog arms when this frame starts loading float.html: a page whose
 * strict frame-src CSP (or a missing web-accessible resource) blocks the load can never run this
 * code, so silence itself is the signal. The ping carries no data, only proof the frame booted.
 */
function tellParentAlive(): void {
  if (window.parent === window) return;
  const parentOrigin = window.location.ancestorOrigins?.[0] ?? "*";
  window.parent.postMessage({ type: FLOAT_ALIVE_MESSAGE }, parentOrigin);
}

// Ping immediately so the watchdog resolves on the earliest boot, and again once the framed
// website reports ready (covered by tellParentReady inside revealWhenReady's callback).
tellParentAlive();

connectSettings(frame, WEB_ORIGIN);
connectUnifiedIframeBridge(frame, WEB_ORIGIN);
const load = revealWhenReady(
  frame,
  WEB_ORIGIN,
  mode === "pay",
  () => {
    cancelBootStage();
    hideRecovery();
    tellParentReady();
  },
  showRecovery,
  mode === "pay" ? undefined : showSlowStatus,
);

function loadUrl(url: string): void {
  currentUrl = url;
  hideRecovery();
  resetBootBrand();
  load(url);
}

document.querySelector<HTMLButtonElement>("[data-boot-retry]")?.addEventListener("click", () => {
  if (!currentUrl) return;
  if (mode === "pay" && payPlatform) scheduleProfileVerificationSplash(payPlatform);
  // A frame stuck on chrome-error:// does not reliably re-navigate when src is assigned the
  // same URL it already carries, so park it on about:blank first: the next assignment is then
  // guaranteed to be a genuine fresh navigation instead of a silent no-op.
  frame.src = "about:blank";
  setTimeout(() => loadUrl(currentUrl), 40);
});

document.querySelector<HTMLButtonElement>("[data-boot-open]")?.addEventListener("click", () => {
  const route =
    mode === "pay" && payPlatform && payHandle
      ? `/send/${encodeURIComponent(payPlatform)}/${encodeURIComponent(payHandle)}`
      : "/";
  // This page usually sits inside a frame on someone else's site, where window.open is at the
  // mercy of popup blocking and loses the user gesture across the iframe boundary. The worker
  // focuses an existing Fazer tab or opens a new one with chrome.tabs instead - window.open
  // only survives as the last-resort fallback if the message itself fails.
  void sendRuntimeMessage({ type: ORB_OPEN_URL_MESSAGE, url: route })
    .then((response) => {
      if ((response as { ok?: unknown } | undefined)?.ok === true) return;
      window.open(new URL(route, WEB_ORIGIN).toString(), "_blank", "noopener,noreferrer");
    })
    .catch(() => {
      window.open(new URL(route, WEB_ORIGIN).toString(), "_blank", "noopener,noreferrer");
    });
});

function tellParentToClose(): void {
  const parentOrigin = window.location.ancestorOrigins?.[0];
  if (parentOrigin && ALLOWED_EMBED_ORIGINS.has(parentOrigin) && window.parent !== window) {
    window.parent.postMessage({ type: FAZER_CLOSE }, parentOrigin);
  }
}

window.addEventListener("message", (event) => {
  if (event.source !== frame.contentWindow || event.origin !== WEB_ORIGIN) return;
  if (isClose(event.data)) tellParentToClose();
});

if (mode === "pay") {
  document.documentElement.dataset.mode = "pay";
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    tellParentToClose();
  });
}

void readLocalStorage(SYNC_KEY).then((stored) => {
  const sync = asSyncHint(stored[SYNC_KEY]);
  const theme = sync.theme;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.setProperty("--fazer-brand", BRAND_PALETTES[sync.palette].base);

  if (mode === "pay") {
    const platform = params.get("platform") ?? "x";
    const to = params.get("to") ?? "";
    const profile = { platform, handle: to };
    if (isProfile(profile)) {
      payPlatform = profile.platform;
      payHandle = profile.handle;
      scheduleProfileVerificationSplash(profile.platform);
      loadUrl(
        panelUrl(WEB_ORIGIN, { view: "pay", platform: profile.platform, handle: profile.handle }, theme, {
          modal: true,
          palette: sync.palette,
          signedInHint: sync.signedIn,
        }),
      );
    } else {
      loadUrl(panelUrl(WEB_ORIGIN, { view: "wallet" }, theme, { surface: "float", palette: sync.palette, signedInHint: sync.signedIn }));
    }
  } else {
    loadUrl(panelUrl(WEB_ORIGIN, { view: "wallet" }, theme, { surface: "float", palette: sync.palette, signedInHint: sync.signedIn }));
  }
});
