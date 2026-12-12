import { applyBrandVars, FAZER_LOGO_PALETTE } from "./brand.ts";
import {
  FAZER_INJECTED_ATTR,
  findGmailSenders,
  gmailPayLabel,
  placeGmailPayButton,
} from "./gmail-site.ts";
import {
  addStorageChangedListener,
  extensionContextValid,
  readLocalStorage,
  removeStorageChangedListener,
} from "./extension-context.ts";
import { asSyncHint, SYNC_KEY, type SyncHint, DEFAULT_SYNC_HINT } from "./messages.ts";
import { createPayButton } from "./pay-button.ts";
import { createPayModal } from "./pay-modal.ts";

/**
 * Fazer on mail.google.com: a small inline Pay button beside the sender's name in expanded email
 * headers only (gmail-site.ts). Nothing is injected into inbox rows, collapsed summaries or compose
 * windows, and automated addresses (noreply, mailer-daemon) never get one. The button opens the same
 * Fazer Send Wizard sheet used on X, GitHub and Discord, pointed at the sender's email address; the
 * website re-validates everything before any money moves, so the address read here is only a hint.
 * The extension holds no wallet, keys or money.
 */

interface Injected {
  host: HTMLSpanElement;
  email: string;
}

const modal = createPayModal();
/** Keyed by the sender span: when Gmail re-renders a header the old span leaves the document with it. */
const injected = new Map<Element, Injected>();
/** Gmail re-renders constantly while scrolling; scans coalesce to at most one per this interval. */
const SCAN_THROTTLE_MS = 150;

let sync: SyncHint = DEFAULT_SYNC_HINT;
let scanQueued = false;
let lastScanAt = 0;
let throttleTimer: ReturnType<typeof setTimeout> | null = null;
let observer: MutationObserver | null = null;

function brandHost(host: HTMLSpanElement): void {
  applyBrandVars(host, FAZER_LOGO_PALETTE, sync.theme);
}

function injectInto(email: string, span: Element, container: Element): boolean {
  const existing = injected.get(span);

  if (existing && existing.email === email && document.documentElement?.contains(existing.host)) {
    container.setAttribute(FAZER_INJECTED_ATTR, email);
    return true;
  }

  existing?.host.remove();
  injected.delete(span);

  const { host, button } = createPayButton();
  brandHost(host);
  const label = gmailPayLabel(email);
  button.setAttribute("aria-label", label);
  button.title = label;
  button.addEventListener("click", () => {
    if (!extensionContextValid()) return teardown();
    modal.open({ platform: "google", handle: email });
  });

  if (!placeGmailPayButton(span, host)) return false;
  container.setAttribute(FAZER_INJECTED_ATTR, email);
  injected.set(span, { host, email });
  return true;
}

function scan(): void {
  scanQueued = false;
  lastScanAt = Date.now();

  // Headers are transient: once a span leaves the document its button goes with it.
  for (const [span, entry] of injected) {
    if (!document.documentElement?.contains(span)) {
      entry.host.remove();
      injected.delete(span);
    }
  }

  for (const sender of findGmailSenders(document)) {
    injectInto(sender.email, sender.span, sender.container);
  }
}

function schedule(): void {
  if (scanQueued) return;
  scanQueued = true;
  const wait = Math.max(0, SCAN_THROTTLE_MS - (Date.now() - lastScanAt));
  throttleTimer = setTimeout(() => {
    throttleTimer = null;
    scan();
  }, wait);
}

function start(): void {
  void readLocalStorage(SYNC_KEY).then((stored) => {
    sync = asSyncHint(stored[SYNC_KEY]);
    for (const entry of injected.values()) brandHost(entry.host);
  });
  observer = new MutationObserver((mutations) => {
    // Only added nodes can open or expand a message; the rest of Gmail's re-rendering can't.
    for (const mutation of mutations) {
      if (mutation.type === "childList" && mutation.addedNodes.length > 0) return schedule();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  scan();
}

function teardown(): void {
  observer?.disconnect();
  observer = null;
  if (throttleTimer) clearTimeout(throttleTimer);
  throttleTimer = null;
  scanQueued = false;
  modal.teardown();
  for (const entry of injected.values()) entry.host.remove();
  injected.clear();
}

const syncBrand = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
  if (area !== "local" || !(SYNC_KEY in changes)) return;
  sync = asSyncHint(changes[SYNC_KEY].newValue);
  for (const entry of injected.values()) brandHost(entry.host);
};
addStorageChangedListener(syncBrand);

start();

// An extension update cuts this context off mid-session: everything it drew leaves the page.
if (!extensionContextValid()) {
  removeStorageChangedListener(syncBrand);
  teardown();
}
