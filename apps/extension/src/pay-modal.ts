import { BRAND_PALETTES, FAZER_MARK_SVG } from "./brand.ts";
import { asSyncHint, DEFAULT_SYNC_HINT, isClose, isProfile, isReady, SYNC_KEY, type Profile, type SyncHint } from "./messages.ts";
import { ORB_OPEN_URL_MESSAGE } from "./orb-notifications.ts";
import { DEV_ORIGIN_OVERRIDE_KEY, resolveRuntimeOrigin } from "./origin.ts";
import {
  addStorageChangedListener,
  extensionContextValid,
  extensionUrl,
  readLocalStorage,
  removeStorageChangedListener,
  sendRuntimeMessage,
} from "./extension-context.ts";

declare const WEB_ORIGIN: string;
declare const IS_PRODUCTION: boolean;

export const PAY_MODAL_SLOW_MS = 3_500;
/**
 * How long the splash stays calm before offering recovery. The frame boots the full website inside
 * float.html - first paint on a slow network or a cold tab can take most of ten seconds - and the
 * float shell's own watchdog is 12s, so a shorter timeout here only flashes a premature error that
 * the late ready message then has to clear. Kept level with the inner watchdog on purpose.
 */
export const PAY_MODAL_READY_TIMEOUT_MS = 12_000;
export const PAY_MODAL_STATUS_STEP_MS = 1_200;

export function payModalStatusSteps(handle?: string | null): readonly [string, string, string] {
  // Usernames never contain @, so a handle that already carries one is an email and stands alone.
  const named = handle?.includes("@") ? handle : `@${handle}`;
  return handle
    ? [`Verifying ${named}...`, "Checking wallet session...", "Almost complete..."]
    : ["Preparing Fazer...", "Checking wallet session...", "Almost complete..."];
}

/** The page's own light or dark look, so the modal's edge matches what it sits on. */
export function detectPageTheme(): "light" | "dark" {
  for (const element of [document.body, document.documentElement]) {
    const color = getComputedStyle(element).backgroundColor;
    const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(color.trim());
    if (!match || Number(match[4] ?? "1") === 0) continue;
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    return luminance < 0.45 ? "dark" : "light";
  }
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

const STYLE = `
:host {
  all: initial; position: fixed; inset: 0; z-index: 2147483647; display: flex;
  align-items: flex-end; justify-content: center; padding: 0 16px; box-sizing: border-box;
}
.backdrop {
  position: absolute; inset: 0; background: var(--modal-scrim);
  opacity: 0; transition: opacity 260ms ease-out;
}
.card {
  position: relative; width: min(440px, 100%); height: min(82dvh, 680px);
  border-radius: 36px 36px 0 0; border-bottom-left-radius: 0; border-bottom-right-radius: 0;
  overflow: hidden; background: var(--modal-bg);
  box-shadow: 0 -16px 48px -12px rgba(0, 0, 0, 0.28), 0 0 0 1px var(--modal-edge);
  transform: translateY(100%); will-change: transform;
  transition: transform 380ms cubic-bezier(0.22, 1, 0.36, 1);
  font-family: "Instrument Sans", ui-sans-serif, system-ui, -apple-system, sans-serif;
}
.splash {
  position: absolute; inset: 0; z-index: 2;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 14px; padding: 24px; background: var(--modal-bg);
}
:host([data-ready]) .splash { display: none; }
.splash-badge {
  width: 56px; height: 56px; border-radius: 16px;
  display: flex; align-items: center; justify-content: center; flex-shrink: 0;
  color: #ffffff; background: #0000ff;
  box-shadow: none; filter: none; border: none; outline: none;
}
.splash-badge svg {
  width: 32px; height: 26px; display: block; fill: currentColor; filter: none;
}
.splash-wordmark {
  font-size: 26px; font-weight: 600; letter-spacing: -0.03em; line-height: 1;
  background-image: linear-gradient(100deg, var(--modal-fg) 38%, rgba(128, 128, 128, 0.35) 50%, var(--modal-fg) 62%);
  background-size: 200% 100%; background-clip: text; -webkit-background-clip: text; color: transparent;
  animation: splash-shimmer 2.6s ease-in-out infinite;
}
@keyframes splash-shimmer {
  from { background-position: 200% 0; }
  to { background-position: -200% 0; }
}
.splash-status {
  margin: 0; text-align: center; font-size: 13.5px; font-weight: 500; letter-spacing: -0.01em;
  color: var(--modal-muted); transition: opacity 180ms ease, transform 180ms ease;
}
.splash-status[data-switching] { opacity: 0; transform: translateY(4px); }
.splash-recovery {
  display: none; align-items: center; justify-content: center; gap: 10px;
  margin-top: 8px; flex-wrap: wrap;
}
.splash-recovery[data-visible] { display: flex; }
.splash-btn {
  height: 40px; padding: 0 20px; border-radius: 9999px; border: 0; cursor: pointer;
  font-family: inherit; font-size: 13.5px; font-weight: 600; letter-spacing: -0.01em;
  transition: opacity 150ms ease, transform 120ms ease;
}
.splash-btn:active { transform: scale(0.97); }
.splash-btn-primary { background: var(--modal-btn-bg); color: var(--modal-btn-fg); }
.splash-btn-primary:hover { opacity: 0.92; }
.splash-btn-secondary {
  background: var(--modal-secondary-bg); color: var(--modal-secondary-fg);
  border: 1px solid var(--modal-secondary-edge);
}
:host([data-open]) .backdrop { opacity: 1; }
:host([data-open]) .card { transform: translateY(0); }
:host([data-open][data-settled]) .card { transform: none; will-change: auto; }
:host([data-closing]) .backdrop { opacity: 0; transition: opacity 220ms ease-in; }
:host([data-closing]) .card {
  transform: translateY(100%);
  transition: transform 300ms cubic-bezier(0.32, 0.72, 0, 1);
}
iframe { display: block; width: 100%; height: 100%; border: 0; }
@media (prefers-reduced-motion: reduce) {
  .backdrop, .card, .splash-status, .splash-wordmark, .splash-btn,
  :host([data-closing]) .backdrop, :host([data-closing]) .card { transition: none; animation: none; }
  .splash-wordmark { color: var(--modal-fg); background: none; }
}
@media print { :host { display: none; } }
`;

/**
 * The Fazer Send Wizard as a bottom-anchored FAZER_WIZARD sheet on the page itself. It is one extension page
 * inside one website page, in a closed shadow root: the page underneath can neither read nor script either
 * frame, and only the exact close message from the extension frame closes it.
 */
export function preconnectWebOrigin(origin: string = WEB_ORIGIN, doc: Document | undefined = typeof document !== "undefined" ? document : undefined): void {
  if (!doc || !origin || !doc.head) return;
  let normalized = origin;
  try {
    normalized = new URL(origin).origin;
  } catch {
    return;
  }
  const existing = doc.head.querySelector(`link[rel="preconnect"][data-fazer-origin="${normalized}"]`);
  if (existing) return;
  const link = doc.createElement("link");
  link.rel = "preconnect";
  link.href = normalized;
  link.crossOrigin = "use-credentials";
  link.setAttribute("data-fazer-origin", normalized);
  doc.head.appendChild(link);
}

export function createPayModal(options?: { onClose?: () => void }): { open(profile: Profile): void; close(): void; isOpen(): boolean; teardown(): void } {
  preconnectWebOrigin();
  let host: HTMLDivElement | null = null;
  let card: HTMLDivElement | null = null;
  let frame: HTMLIFrameElement | null = null;
  let previousOverflow: string | null = null;
  let closing = false;
  let openRaf1 = 0;
  let openRaf2 = 0;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let openTimer: ReturnType<typeof setTimeout> | null = null;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  let swapTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let statusTimers: Array<ReturnType<typeof setTimeout>> = [];
  let onOpenTransitionEnd: ((event: TransitionEvent) => void) | null = null;
  let onTransitionEnd: ((event: TransitionEvent) => void) | null = null;
  let sync: SyncHint = DEFAULT_SYNC_HINT;
  let devOriginOverride: unknown = null;

  const syncChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== "local") return;
    if (DEV_ORIGIN_OVERRIDE_KEY in changes) {
      devOriginOverride = changes[DEV_ORIGIN_OVERRIDE_KEY].newValue;
    }
    if (SYNC_KEY in changes) {
      sync = asSyncHint(changes[SYNC_KEY].newValue);
      if (host && typeof host.style?.setProperty === "function") {
        host.style.setProperty("--modal-btn-bg", BRAND_PALETTES[sync.palette].base);
      }
    }
  };

  if (extensionContextValid()) {
    void readLocalStorage([SYNC_KEY, DEV_ORIGIN_OVERRIDE_KEY]).then((stored) => {
      sync = asSyncHint(stored[SYNC_KEY]);
      devOriginOverride = stored[DEV_ORIGIN_OVERRIDE_KEY];
    });
    addStorageChangedListener(syncChanged);
  }

  function clearBootTimers(): void {
    if (readyTimer) clearTimeout(readyTimer);
    readyTimer = null;
    if (swapTimer) clearTimeout(swapTimer);
    swapTimer = null;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    for (const timer of statusTimers) clearTimeout(timer);
    statusTimers = [];
  }

  function stopOpenTransition(): void {
    if (openTimer) clearTimeout(openTimer);
    openTimer = null;
    if (card && onOpenTransitionEnd) card.removeEventListener("transitionend", onOpenTransitionEnd);
    onOpenTransitionEnd = null;
  }

  function settleOpen(): void {
    if (!host || closing || !host.hasAttribute("data-open")) return;
    host.setAttribute("data-settled", "");
    stopOpenTransition();
  }

  function markReady(): void {
    clearBootTimers();
    if (!host || closing) return;
    host.removeAttribute("data-timed-out");
    host.setAttribute("data-ready", "");
  }

  function cleanupHost(): void {
    clearBootTimers();
    stopOpenTransition();
    if (openRaf1) cancelAnimationFrame(openRaf1);
    if (openRaf2) cancelAnimationFrame(openRaf2);
    openRaf1 = 0;
    openRaf2 = 0;
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = null;
    if (card && onTransitionEnd) card.removeEventListener("transitionend", onTransitionEnd);
    onTransitionEnd = null;
    window.removeEventListener("message", onMessage);
    window.removeEventListener("keydown", onKeyDown, true);
    if (previousOverflow !== null) document.documentElement.style.overflow = previousOverflow;
    previousOverflow = null;
    host?.remove();
    host = null;
    card = null;
    frame = null;
    closing = false;
  }

  function close(): void {
    if (!host || closing) return;
    options?.onClose?.();
    clearBootTimers();
    window.removeEventListener("message", onMessage);
    window.removeEventListener("keydown", onKeyDown, true);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !card) {
      cleanupHost();
      return;
    }
    closing = true;
    stopOpenTransition();
    host.removeAttribute("data-settled");
    if (openRaf1) cancelAnimationFrame(openRaf1);
    if (openRaf2) cancelAnimationFrame(openRaf2);
    openRaf1 = 0;
    openRaf2 = 0;
    host.removeAttribute("data-open");
    host.setAttribute("data-closing", "");
    const closingCard = card;
    onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === closingCard && event.propertyName === "transform") cleanupHost();
    };
    closingCard.addEventListener("transitionend", onTransitionEnd);
    closeTimer = setTimeout(cleanupHost, 360);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    event.preventDefault();
    close();
  }

  function onMessage(event: MessageEvent): void {
    if (!frame || event.source !== frame.contentWindow) return;
    if (!extensionContextValid()) return close();
    const base = extensionUrl("");
    if (!base) return close();
    const baseUrl = new URL(base);
    const extensionOrigin = baseUrl.origin !== "null" ? baseUrl.origin : `${baseUrl.protocol}//${baseUrl.host}`;
    if (event.origin !== extensionOrigin) return;
    if (isClose(event.data)) {
      close();
      return;
    }
    if (isReady(event.data)) markReady();
  }

  function open(profile: Profile): void {
    if (!isProfile(profile) || !extensionContextValid()) return;
    cleanupHost();
    const theme = sync.theme;
    host = document.createElement("div");
    host.dataset.fazerPay = "modal";
    const root = host.attachShadow({ mode: "closed" });
    const dark = theme === "dark";
    root.host.setAttribute(
      "style",
      [
        `--modal-bg: ${dark ? "#0d0916" : "#ffffff"}`,
        `--modal-edge: ${dark ? "rgba(255, 255, 255, 0.14)" : "rgba(15, 23, 42, 0.12)"}`,
        `--modal-scrim: ${dark ? "rgba(0, 0, 0, 0.52)" : "rgba(0, 0, 0, 0.28)"}`,
        `--modal-fg: ${dark ? "#f4f2f8" : "#0d1017"}`,
        `--modal-muted: ${dark ? "#a39bb2" : "#5e6573"}`,
        `--modal-btn-bg: ${BRAND_PALETTES[sync.palette].base}`,
        "--modal-btn-fg: #ffffff",
        `--modal-secondary-bg: ${dark ? "#16161c" : "#ffffff"}`,
        `--modal-secondary-fg: ${dark ? "#ffffff" : "#0d1017"}`,
        `--modal-secondary-edge: ${dark ? "rgba(255, 255, 255, 0.15)" : "rgba(13, 16, 23, 0.12)"}`,
      ].join("; ") + ";",
    );
    const style = document.createElement("style");
    style.textContent = STYLE;
    const backdrop = document.createElement("div");
    backdrop.className = "backdrop";
    card = document.createElement("div");
    card.className = "card";

    const splash = document.createElement("div");
    splash.className = "splash";
    splash.setAttribute("role", "status");
    const splashBadge = document.createElement("div");
    splashBadge.className = "splash-badge";
    splashBadge.setAttribute("aria-hidden", "true");
    splashBadge.innerHTML = FAZER_MARK_SVG;
    const splashWordmark = document.createElement("span");
    splashWordmark.className = "splash-wordmark";
    splashWordmark.textContent = "Fazer";
    const splashStatus = document.createElement("p");
    splashStatus.className = "splash-status";
    const recovery = document.createElement("div");
    recovery.className = "splash-recovery";
    const retryBtn = document.createElement("button");
    retryBtn.className = "splash-btn splash-btn-primary";
    retryBtn.setAttribute("type", "button");
    retryBtn.textContent = "Retry";
    const openOnFazerBtn = document.createElement("button");
    openOnFazerBtn.className = "splash-btn splash-btn-secondary";
    openOnFazerBtn.setAttribute("type", "button");
    openOnFazerBtn.textContent = "Open on Fazer";
    const closeRecoveryBtn = document.createElement("button");
    closeRecoveryBtn.className = "splash-btn splash-btn-secondary";
    closeRecoveryBtn.setAttribute("type", "button");
    closeRecoveryBtn.textContent = "Close";
    closeRecoveryBtn.addEventListener("click", close);
    recovery.append(retryBtn, openOnFazerBtn, closeRecoveryBtn);
    splash.append(splashBadge, splashWordmark, splashStatus, recovery);

    const isProd = typeof IS_PRODUCTION === "boolean" && IS_PRODUCTION;
    const activeOrigin = resolveRuntimeOrigin(WEB_ORIGIN, devOriginOverride, isProd);
    const allowExtra = activeOrigin !== WEB_ORIGIN ? ` ${activeOrigin}` : "";
    frame = document.createElement("iframe");
    frame.title = "Pay with Fazer";
    frame.setAttribute(
      "allow",
      `publickey-credentials-get 'src' ${WEB_ORIGIN}${allowExtra}; publickey-credentials-create 'src' ${WEB_ORIGIN}${allowExtra}; clipboard-write 'src' ${WEB_ORIGIN}${allowExtra}; camera 'src' ${WEB_ORIGIN}${allowExtra}`,
    );
    const floatUrl = extensionUrl(
      `float.html?mode=pay&platform=${encodeURIComponent(profile.platform)}&to=${encodeURIComponent(profile.handle)}&theme=${theme}`,
    );
    if (!floatUrl) {
      cleanupHost();
      return;
    }
    const steps = payModalStatusSteps(profile.handle);

    const setStatusText = (nextText: string, animate: boolean) => {
      if (!host || closing || host.hasAttribute("data-ready")) return;
      if (!animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
        splashStatus.textContent = nextText;
        splashStatus.removeAttribute("data-switching");
        return;
      }
      splashStatus.setAttribute("data-switching", "");
      if (swapTimer) clearTimeout(swapTimer);
      swapTimer = setTimeout(() => {
        swapTimer = null;
        if (!host || closing || host.hasAttribute("data-ready")) return;
        splashStatus.textContent = nextText;
        splashStatus.removeAttribute("data-switching");
      }, 180);
    };

    const showRecovery = (message: string) => {
      if (!host || closing || host.hasAttribute("data-ready")) return;
      clearBootTimers();
      host.setAttribute("data-timed-out", "");
      splashStatus.removeAttribute("data-switching");
      splashStatus.textContent = message;
      recovery.setAttribute("data-visible", "");
    };

    const startBootProgress = () => {
      clearBootTimers();
      host?.removeAttribute("data-ready");
      host?.removeAttribute("data-timed-out");
      recovery.removeAttribute("data-visible");
      splashStatus.removeAttribute("data-switching");
      splashStatus.textContent = steps[0];
      for (let index = 1; index < steps.length; index += 1) {
        const timer = setTimeout(() => {
          setStatusText(steps[index], true);
        }, index * PAY_MODAL_STATUS_STEP_MS);
        statusTimers.push(timer);
      }
      statusTimers.push(
        setTimeout(() => {
          setStatusText("Still loading Fazer...", true);
        }, PAY_MODAL_SLOW_MS),
      );
      readyTimer = setTimeout(() => {
        readyTimer = null;
        showRecovery("Unable to reach Fazer right now.");
      }, PAY_MODAL_READY_TIMEOUT_MS);
    };

    frame.addEventListener("error", () => {
      showRecovery("Unable to reach Fazer right now.");
    });

    retryBtn.addEventListener("click", () => {
      if (!frame || !extensionContextValid()) return;
      startBootProgress();
      // A frame stuck on chrome-error:// does not reliably re-navigate when src is assigned the
      // same URL it already carries; parking on about:blank first forces a genuine fresh load.
      frame.src = "about:blank";
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!frame || !extensionContextValid()) return;
        frame.src = floatUrl;
      }, 40);
    });

    openOnFazerBtn.addEventListener("click", () => {
      const route = `/send/${encodeURIComponent(profile.platform)}/${encodeURIComponent(profile.handle)}`;
      // window.open from inside a framed wizard is at the mercy of popup blocking and loses the
      // user gesture across the iframe boundary; the worker opens or focuses the tab itself.
      void sendRuntimeMessage({ type: ORB_OPEN_URL_MESSAGE, url: route }).then((response) => {
        if ((response as { ok?: unknown } | undefined)?.ok === true) return;
        window.open(new URL(route, activeOrigin).toString(), "_blank", "noopener,noreferrer");
      }).catch(() => {
        window.open(new URL(route, activeOrigin).toString(), "_blank", "noopener,noreferrer");
      });
      close();
    });

    frame.src = floatUrl;
    startBootProgress();
    card.append(frame, splash);
    root.append(style, backdrop, card);
    backdrop.addEventListener("click", close);
    previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    document.documentElement.append(host);
    window.addEventListener("message", onMessage);
    window.addEventListener("keydown", onKeyDown, true);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      host.setAttribute("data-open", "");
      settleOpen();
    } else {
      void card.offsetHeight;
      openRaf1 = requestAnimationFrame(() => {
        openRaf1 = 0;
        openRaf2 = requestAnimationFrame(() => {
          openRaf2 = 0;
          if (host && card && !closing) {
            const openingCard = card;
            onOpenTransitionEnd = (event: TransitionEvent) => {
              if (event.target === openingCard && event.propertyName === "transform") settleOpen();
            };
            card.addEventListener("transitionend", onOpenTransitionEnd);
            host.setAttribute("data-open", "");
            openTimer = setTimeout(settleOpen, 440);
          }
        });
      });
    }
  }

  function teardown(): void {
    cleanupHost();
    removeStorageChangedListener(syncChanged);
  }

  return {
    open,
    close,
    isOpen: () => host !== null && !closing,
    teardown,
  };
}
