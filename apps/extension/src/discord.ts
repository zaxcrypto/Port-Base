import { applyBrandVars, FAZER_LOGO_PALETTE } from "./brand.ts";
import {
  discordPayLabel,
  extractDiscordProfile,
  FAZER_INJECTED_ATTR,
  findDiscordProfileRoots,
  placeDiscordPayButton,
} from "./discord-site.ts";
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
 * Fazer on discord.com: a Pay button in user profile popouts and full profile modals only, alongside the
 * circular banner action buttons (discord-site.ts). Nothing is injected into chat rows, member lists or
 * sidebars. The button opens the same Fazer Send Wizard sheet used on X and GitHub, pointed at the
 * profile's numeric user ID; the website reads the account fresh from Discord before any money moves, so
 * the ID read here is only a hint. The extension holds no wallet, keys or money.
 */

interface Injected {
  host: HTMLSpanElement;
  userId: string;
}

const modal = createPayModal();
const injected = new Map<Element, Injected>();
/** Avatars can land a beat after the surface itself, so each surface is retried for a short window. */
const firstSeenAt = new WeakMap<Element, number>();
const RETRY_WINDOW_MS = 2_000;
const RETRY_STEP_MS = 300;
/** Discord re-renders constantly; scans coalesce to at most one per this interval. */
const SCAN_THROTTLE_MS = 150;

let sync: SyncHint = DEFAULT_SYNC_HINT;
let scanQueued = false;
let lastScanAt = 0;
let throttleTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let observer: MutationObserver | null = null;
/** True while a profile surface is open but not injected yet, so image attribute changes stay relevant. */
let awaitingImageRoots = false;

function brandHost(host: HTMLSpanElement): void {
  applyBrandVars(host, FAZER_LOGO_PALETTE, sync.theme);
}

function injectInto(root: Element): boolean {
  const profile = extractDiscordProfile(root);
  const existing = injected.get(root);

  if (!profile) {
    // Nothing safe to pay yet: either the images are still loading (a retry will look again) or the
    // profile has only a default avatar and no banner, in which case there is never a button.
    return false;
  }

  if (existing && existing.userId === profile.userId && root.contains(existing.host)) {
    root.setAttribute(FAZER_INJECTED_ATTR, profile.userId);
    return true;
  }

  // A stale button (the surface was reused for someone else, or React re-rendered it away) goes first.
  existing?.host.remove();
  injected.delete(root);

  const { host, button } = createPayButton();
  brandHost(host);
  button.setAttribute("aria-label", discordPayLabel(profile));
  button.addEventListener("click", () => {
    if (!extensionContextValid()) return teardown();
    modal.open({ platform: "discord", handle: profile.userId });
  });

  if (!placeDiscordPayButton(root, host)) return false;
  root.setAttribute(FAZER_INJECTED_ATTR, profile.userId);
  injected.set(root, { host, userId: profile.userId });
  // One-shot re-measure after Discord's open animation/font layout settles so size and theme always match.
  setTimeout(() => {
    if (!extensionContextValid()) return;
    if (!document.documentElement?.contains(root) || !root.contains(host)) return;
    placeDiscordPayButton(root, host);
  }, 300);
  return true;
}

function scan(): void {
  scanQueued = false;
  lastScanAt = Date.now();
  const roots = findDiscordProfileRoots(document);

  // Popouts and modals are transient: once their root leaves the document its entry can be forgotten.
  for (const [root, entry] of injected) {
    if (!document.documentElement?.contains(root)) {
      entry.host.remove();
      injected.delete(root);
    }
  }

  let retryDue = false;
  awaitingImageRoots = false;
  const now = Date.now();
  for (const root of roots) {
    if (injectInto(root)) continue;
    const seen = firstSeenAt.get(root) ?? now;
    if (!firstSeenAt.has(root)) firstSeenAt.set(root, seen);
    if (now - seen < RETRY_WINDOW_MS) {
      retryDue = true;
      awaitingImageRoots = true;
    }
  }
  if (retryDue) {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      scan();
    }, RETRY_STEP_MS);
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
    // Only added nodes can open a profile surface, and only while a surface waits on its images do
    // src/style attribute changes matter; the rest of Discord's constant re-rendering can't.
    for (const mutation of mutations) {
      if (mutation.type === "childList" && mutation.addedNodes.length > 0) return schedule();
      if (mutation.type === "attributes" && awaitingImageRoots) return schedule();
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src", "style"],
  });
  scan();
}

function teardown(): void {
  observer?.disconnect();
  observer = null;
  if (throttleTimer) clearTimeout(throttleTimer);
  throttleTimer = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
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
