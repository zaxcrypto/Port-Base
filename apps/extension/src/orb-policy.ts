export const ORB_IDLE_DIM_MS = 10_000;
export const ORB_IDLE_OPACITY = 0.5;
export const GLOBAL_ORB_SIZE = 54;
export const GLOBAL_ORB_MARGIN = 20;

export function isXHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "x.com" || host.endsWith(".x.com") || host === "twitter.com" || host.endsWith(".twitter.com");
}

/**
 * True when a tab URL is a surface where Fazer activity matters to the signed-in user:
 * X/Twitter, fazer.pro, or the configured web origin (including localhost dev origins).
 * Idle background polling pauses when no such tab is open anywhere.
 */
export function isPollingRelevantTabUrl(rawUrl: string, webOrigin?: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (isXHost(host)) return true;
  if (host === "fazer.pro" || host.endsWith(".fazer.pro")) return true;
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return true;
  if (webOrigin) {
    try {
      if (url.origin === new URL(webOrigin).origin) return true;
    } catch {
      // Invalid build-time origin; the host checks above still apply.
    }
  }
  return false;
}

/**
 * True when any open tab is polling-relevant. Tabs whose URL is hidden from the extension
 * fail open (counted as relevant) so notifications are never missed because Chrome redacted
 * a URL the worker could not classify.
 */
export function anyPollingRelevantTab(tabs: readonly { url?: string }[], webOrigin?: string): boolean {
  return tabs.some((tab) => {
    if (typeof tab.url !== "string" || tab.url.length === 0) return true;
    return isPollingRelevantTabUrl(tab.url, webOrigin);
  });
}

/** Whether the floating Fazer orb may mount on this document. Excludes Fazer origins, nested frames, and browser-internal pages. */
export function shouldMountFloatingOrb(href: string, isTopFrame: boolean, webOrigin: string): boolean {
  if (!isTopFrame) return false;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (host === "fazer.pro" || host.endsWith(".fazer.pro")) return false;
  try {
    const parsedWebOrigin = new URL(webOrigin);
    if (url.origin === parsedWebOrigin.origin) return false;
  } catch {
    // Ignore invalid build-time webOrigin fallback; fazer.pro check above still applies.
  }
  return true;
}

/**
 * True when the focused window's active tab is the Fazer site itself (fazer.pro or the
 * configured web origin). Non-call orb alerts are then already visible live inside that tab,
 * so the worker suppresses duplicate pill and OS notifications for them.
 */
export function isFazerTabFocused(tabs: readonly { active?: boolean; url?: string }[], webOrigin: string): boolean {
  let expectedOrigin: string | null = null;
  try {
    expectedOrigin = new URL(webOrigin).origin;
  } catch {
    expectedOrigin = null;
  }
  return tabs.some((tab) => {
    if (tab.active !== true || typeof tab.url !== "string") return false;
    try {
      const url = new URL(tab.url);
      const host = url.hostname.toLowerCase();
      if (host === "fazer.pro" || host.endsWith(".fazer.pro")) return true;
      return expectedOrigin !== null && url.origin === expectedOrigin;
    } catch {
      return false;
    }
  });
}

export interface OrbIdleController {
  start(): void;
  setHovered(value: boolean): void;
  setFocused(value: boolean, opts?: { focusVisible?: boolean }): void;
  setPanelOpen(value: boolean): void;
  setDragging(value: boolean): void;
  notifyInteraction(): void;
  isDimmed(): boolean;
  teardown(): void;
}

/** Manages the 10-second idle auto-dimming state for the floating orb while the wallet panel is closed. */
export function createOrbIdleController(options: {
  onDimChange: (dimmed: boolean) => void;
  delayMs?: number;
}): OrbIdleController {
  const delayMs = options.delayMs ?? ORB_IDLE_DIM_MS;
  let hovered = false;
  let focused = false;
  let panelOpen = false;
  let dragging = false;
  let dimmed = false;
  let started = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function sync(): void {
    clearTimer();
    if (!started) return;
    if (hovered || focused || panelOpen || dragging) {
      if (dimmed) {
        dimmed = false;
        options.onDimChange(false);
      }
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      if (!started || hovered || focused || panelOpen || dragging) return;
      dimmed = true;
      options.onDimChange(true);
    }, delayMs);
  }

  return {
    start() {
      started = true;
      dimmed = false;
      options.onDimChange(false);
      sync();
    },
    setHovered(value: boolean) {
      hovered = value;
      sync();
    },
    setFocused(value: boolean, opts?: { focusVisible?: boolean }) {
      focused = Boolean(value && opts?.focusVisible !== false);
      sync();
    },
    setPanelOpen(value: boolean) {
      panelOpen = value;
      sync();
    },
    setDragging(value: boolean) {
      dragging = value;
      sync();
    },
    notifyInteraction() {
      if (dimmed) {
        dimmed = false;
        options.onDimChange(false);
      }
      sync();
    },
    isDimmed() {
      return dimmed;
    },
    teardown() {
      started = false;
      clearTimer();
    },
  };
}

