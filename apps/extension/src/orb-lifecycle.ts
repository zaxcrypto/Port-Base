/**
 * Orb lifecycle: the listeners, timers and watchers the orb only needs while it is actually
 * shown. When the floating button is switched off (`prefs.hidden`), every one of them detaches
 * - no pointer tracking, no resize handlers, no observers, no blink timer, no call-state query -
 * and flips back on cleanly when the orb is switched back on, without a page reload.
 */

/** From the framed wallet page (float.html) up to the content script: the frame is alive. */
export const FLOAT_ALIVE_MESSAGE = "fazer/float-alive";

/**
 * From the content script to the worker: the wallet sheet's frame never came alive (a strict
 * host-page CSP or a missing web-accessible resource blocked float.html) - open the side panel
 * as the wallet surface instead.
 */
export const ORB_CSP_FALLBACK_MESSAGE = "fazer/orb-csp-fallback";

/** How long the sheet frame gets to prove it booted before falling back to the side panel. */
export const SHEET_CSP_FALLBACK_MS = 2_500;

/** True while the document is in fullscreen (standard or WebKit-prefixed). */
export function isDocumentFullscreen(doc: {
  fullscreenElement?: unknown;
  webkitFullscreenElement?: unknown;
}): boolean {
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

/** The minimal event-target surface the lifecycle attaches to; window and document both qualify. */
export interface OrbEventTarget {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
}

export interface OrbActiveHandlers {
  onPointerMove(event: Event): void;
  onPointerOut(event: Event): void;
  onViewportGeometryChanged(): void;
  onResizeSchedule(): void;
  onResizeRefit(): void;
  onFullscreenChange(): void;
}

/**
 * Owns the pointer/geometry/fullscreen listeners, the blink timer, the DOM observers and the
 * tamper watch that only run while the orb is shown. `attach` is idempotent and `detach` removes
 * every listener it added, so the hidden orb leaves zero active work on the page.
 */
export function createOrbActiveResources(options: {
  win: OrbEventTarget;
  doc: OrbEventTarget;
  handlers: OrbActiveHandlers;
  /** Starts the blink loop and returns its first timer, cleared on detach. */
  startBlink: () => ReturnType<typeof setTimeout>;
  /** Observer set up on attach (e.g. X's subtree and theme mirrors); disconnected on detach. */
  startObservers?: () => void;
  stopObservers?: () => void;
  onAttach?: () => void;
  onDetach?: () => void;
}): { attach: () => void; detach: () => void; isAttached: () => boolean } {
  const { win, doc, handlers } = options;
  let attached = false;
  let blinkTimer: ReturnType<typeof setTimeout> | undefined;

  function attach(): void {
    if (attached) return;
    attached = true;
    win.addEventListener("pointermove", handlers.onPointerMove, { passive: true });
    doc.addEventListener("pointerout", handlers.onPointerOut);
    win.addEventListener("scroll", handlers.onViewportGeometryChanged, { passive: true, capture: true });
    win.addEventListener("resize", handlers.onResizeSchedule);
    win.addEventListener("resize", handlers.onViewportGeometryChanged);
    win.addEventListener("resize", handlers.onResizeRefit);
    doc.addEventListener("fullscreenchange", handlers.onFullscreenChange);
    doc.addEventListener("webkitfullscreenchange", handlers.onFullscreenChange);
    options.startObservers?.();
    blinkTimer = options.startBlink();
    options.onAttach?.();
  }

  function detach(): void {
    if (!attached) return;
    attached = false;
    win.removeEventListener("pointermove", handlers.onPointerMove);
    doc.removeEventListener("pointerout", handlers.onPointerOut);
    win.removeEventListener("scroll", handlers.onViewportGeometryChanged, true);
    win.removeEventListener("resize", handlers.onResizeSchedule);
    win.removeEventListener("resize", handlers.onViewportGeometryChanged);
    win.removeEventListener("resize", handlers.onResizeRefit);
    doc.removeEventListener("fullscreenchange", handlers.onFullscreenChange);
    doc.removeEventListener("webkitfullscreenchange", handlers.onFullscreenChange);
    options.stopObservers?.();
    clearTimeout(blinkTimer);
    blinkTimer = undefined;
    options.onDetach?.();
  }

  return { attach, detach, isAttached: () => attached };
}

export interface OrbSheetAliveWatch {
  arm(): void;
  cancel(): void;
  isArmed(): boolean;
}

/**
 * The strict-CSP watchdog for the wallet sheet's frame: armed when the sheet loads float.html,
 * cancelled when the frame's FLOAT_ALIVE ping arrives or the sheet closes. On expiry it asks the
 * worker to fall back to the side panel.
 */
export function createSheetAliveWatch(options: {
  timeoutMs?: number;
  setTimeoutFn: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn: (timer: unknown) => void;
  onExpired: () => void;
}): OrbSheetAliveWatch {
  const timeoutMs = options.timeoutMs ?? SHEET_CSP_FALLBACK_MS;
  let timer: unknown = null;

  return {
    arm() {
      if (timer !== null) options.clearTimeoutFn(timer);
      timer = options.setTimeoutFn(() => {
        timer = null;
        options.onExpired();
      }, timeoutMs);
    },
    cancel() {
      if (timer === null) return;
      options.clearTimeoutFn(timer);
      timer = null;
    },
    isArmed: () => timer !== null,
  };
}

/** True when `data` is the frame's liveness ping coming from the sheet's own frame window. */
export function isFloatAliveMessage(data: unknown, source: unknown, frameWindow: unknown): boolean {
  return (
    source === frameWindow &&
    typeof data === "object" &&
    data !== null &&
    (data as { type?: unknown }).type === FLOAT_ALIVE_MESSAGE
  );
}
