import { applyBrandVars, FAZER_LOGO_PALETTE, sphereGradient } from "./brand.ts";
import { asSyncHint, SYNC_KEY, type Platform } from "./messages.ts";
import { createPayModal } from "./pay-modal.ts";
import {
  addStorageChangedListener,
  extensionContextValid,
  readLocalStorage,
  removeStorageChangedListener,
} from "./extension-context.ts";

/**
 * The Pay button the extension puts on profiles, on X and on Farcaster: round like the buttons beside it.
 * Its look is themeable through the presets below: `x-native` mirrors the host site's own circular action
 * buttons (surface, border, icon ink and hover, following the site's light/dark mode live), while
 * `arc-blue` is Fazer's classic cobalt sphere with the white F mark. `arc-blue` stays as a first-class
 * preset so Settings can later offer it (and future custom themes) as a user pick. The button lives in a
 * closed shadow root: page scripts and styles can't reach into it.
 */

/** Pay button theme presets. Default on X is `x-native`; `arc-blue` is the brand sphere look. */
export const PAY_BUTTON_THEMES = ["x-native", "arc-blue"] as const;
export type PayButtonTheme = (typeof PAY_BUTTON_THEMES)[number];

/**
 * The CSS custom properties a theme drives on the button's host. Anything left unset falls back to the
 * `arc-blue` sphere look baked into the button's stylesheet, so clearing the vars restores the brand theme.
 */
export type PayButtonThemeVars = {
  "--fazer-btn-bg": string;
  "--fazer-btn-ink": string;
  "--fazer-btn-border": string;
  "--fazer-btn-hover-bg": string;
  "--fazer-btn-hover-filter": string;
  "--fazer-btn-shadow": string;
  "--fazer-btn-icon-shadow": string;
};

/** The property names a theme can set, so clearing knows what to remove. */
const PAY_BUTTON_VAR_DEFAULTS: PayButtonThemeVars = {
  "--fazer-btn-bg": "",
  "--fazer-btn-ink": "",
  "--fazer-btn-border": "",
  "--fazer-btn-hover-bg": "",
  "--fazer-btn-hover-filter": "",
  "--fazer-btn-shadow": "",
  "--fazer-btn-icon-shadow": "",
};

/** Writes theme vars onto the button host; `null` clears them, restoring the `arc-blue` preset. */
export function applyPayButtonThemeVars(host: HTMLElement, vars: PayButtonThemeVars | null): void {
  const keys = Object.keys(PAY_BUTTON_VAR_DEFAULTS) as (keyof PayButtonThemeVars)[];
  for (const key of keys) {
    if (vars) host.style.setProperty(key, vars[key]);
    else host.style.removeProperty(key);
  }
}

export const DOT = sphereGradient(FAZER_LOGO_PALETTE);

const SVG_NS = "http://www.w3.org/2000/svg";

export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string>,
  ...children: SVGElement[]
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

const BUTTON_STYLE = `
:host { all: initial; display: inline-flex; }
button {
  display: grid; place-items: center; box-sizing: border-box; margin: 0; padding: 0;
  width: var(--dots-size, 36px); height: var(--dots-size, 36px); border-radius: 9999px;
  border: var(--fazer-btn-border, 0 solid transparent);
  background: var(--fazer-btn-bg, var(--fazer-sphere, ${DOT})); color: var(--fazer-btn-ink, #fff); cursor: pointer;
  box-shadow: var(--fazer-btn-shadow, inset 0 -2px 5px rgb(0 0 0 / 0.22), inset 0 1.5px 2.5px rgb(255 255 255 / 0.35), 0 3px 10px -2px rgb(13 16 23 / 0.28));
  transition: filter 200ms, scale 160ms, background-color 160ms, border-color 160ms; -webkit-tap-highlight-color: transparent;
}
button:hover {
  background: var(--fazer-btn-hover-bg, var(--fazer-btn-bg, var(--fazer-sphere, ${DOT})));
  filter: var(--fazer-btn-hover-filter, brightness(1.12) saturate(1.05));
}
button:active { scale: 0.94; }
button:focus-visible { outline: 2px solid var(--fazer-ring); outline-offset: 2px; }
svg { display: block; width: 52%; height: 52%; fill: currentColor; filter: var(--fazer-btn-icon-shadow, drop-shadow(0 1px 1.5px rgb(0 0 0 / 0.22))); }
@media (prefers-reduced-motion: reduce) { button { transition: none; } button:active { scale: none; } }
@media print { :host { display: none; } }
`;

const FAZER_MARK_PATH =
  "M205.802 836.233 L438.256 620.612 L659.488 574.923 L478.334 550.876 L476.731 548.471 L699.566 522.02 L824.611 418.618 L459.097 475.529 L353.29 615.803 L274.737 711.189 L288.363 683.134 L338.06 598.97 L404.59 493.965 L451.883 425.03 L804.571 349.683 L921.6 256.701 L402.186 272.733 L133.661 194.179 L102.4 187.767 L301.188 366.516 L499.977 345.675 L548.872 343.27 L322.831 406.594Z";

/** Fazer's swept-blade F mark in white, matching wordmark.tsx. */
function fazerMarkIcon(): SVGSVGElement {
  return svg(
    "svg",
    {
      viewBox: "96 180 832 664",
      fill: "currentColor",
      "aria-hidden": "true",
    },
    svg("path", { d: FAZER_MARK_PATH }),
  );
}

/** A new Pay button: `host` goes into the page, `button` takes the click. */
export function createPayButton(): { host: HTMLSpanElement; button: HTMLButtonElement } {
  const host = document.createElement("span");
  host.dataset.dotsPay = "button";
  const root = host.attachShadow({ mode: "closed" });
  const button = document.createElement("button");
  button.type = "button";
  button.title = "Pay with Fazer";
  button.append(fazerMarkIcon());
  const style = document.createElement("style");
  style.textContent = BUTTON_STYLE;
  root.append(style, button);
  return { host, button };
}

/**
 * One site's profile pages, for the Pay button there: which username a page is about, and where on the
 * page the button goes. Each site has its own (x-site.ts, farcaster-site.ts); the rest is shared here.
 */
export interface PaySite {
  platform: Platform;
  /** The username a page is about, from its address, or null away from profiles. Only a hint: the website checks it. */
  usernameFromPath(pathname: string): string | null;
  /**
   * Puts the button's `host` on that username's profile, among the profile's own buttons and at their
   * size, and returns true; returns false when that profile isn't on screen, or it's your own.
   */
  place(username: string, host: HTMLElement): boolean;
  /** What the button says to a screen reader: "Pay @jack with Fazer". */
  label(username: string): string;
}

/**
 * The Pay button on a site's profiles. A press opens the Fazer Send Wizard on the page itself; nothing
 * else ever reads the page's profile - opening a wallet surface is never a reason to probe one.
 * `place` follows the page; `onStale` runs once an extension update has cut this old script off.
 */
export function payButtonFor(
  site: PaySite,
  onStale: () => void,
  options?: { onBeforeOpen?: () => void; onAfterClose?: () => void },
): { place(): void; teardown(): void } {
  const { host, button } = createPayButton();
  applyBrandVars(host, FAZER_LOGO_PALETTE, "light");
  const modal = createPayModal({ onClose: options?.onAfterClose });
  let username: string | null = null;

  const syncBrand = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== "local" || !(SYNC_KEY in changes)) return;
    const sync = asSyncHint(changes[SYNC_KEY].newValue);
    applyBrandVars(host, FAZER_LOGO_PALETTE, sync.theme);
  };
  void readLocalStorage(SYNC_KEY).then((stored) => {
    const sync = asSyncHint(stored[SYNC_KEY]);
    applyBrandVars(host, FAZER_LOGO_PALETTE, sync.theme);
  });
  addStorageChangedListener(syncBrand);

  button.addEventListener("click", () => {
    if (!extensionContextValid()) return onStale();
    if (!username) return;
    options?.onBeforeOpen?.();
    modal.open({ platform: site.platform, handle: username });
  });

  return {
    place() {
      const current = site.usernameFromPath(location.pathname);
      if (!current || !site.place(current, host)) {
        host.remove();
        username = null;
        return;
      }
      if (username !== current) {
        username = current;
        button.setAttribute("aria-label", site.label(current));
      }
    },
    teardown() {
      modal.teardown();
      host.remove();
      removeStorageChangedListener(syncBrand);
    },
  };
}

/** Calls `update` at most once a frame while the page changes, since these sites redraw without navigating. */
export function watchPage(update: () => void): { schedule(): void; stop(): void } {
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      update();
    });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  return { schedule, stop: () => observer.disconnect() };
}
