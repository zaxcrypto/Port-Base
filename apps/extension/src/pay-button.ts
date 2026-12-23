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
  "--fazer-btn-radius"?: string;
};

/** The property names a theme can set, so clearing knows what to remove. */
const PAY_BUTTON_VAR_DEFAULTS: Required<PayButtonThemeVars> = {
  "--fazer-btn-bg": "",
  "--fazer-btn-ink": "",
  "--fazer-btn-border": "",
  "--fazer-btn-hover-bg": "",
  "--fazer-btn-hover-filter": "",
  "--fazer-btn-shadow": "",
  "--fazer-btn-icon-shadow": "",
  "--fazer-btn-radius": "",
};

/** Writes theme vars onto the button host; `null` clears them, restoring the `arc-blue` preset. */
export function applyPayButtonThemeVars(host: HTMLElement, vars: PayButtonThemeVars | null): void {
  const keys = Object.keys(PAY_BUTTON_VAR_DEFAULTS) as (keyof PayButtonThemeVars)[];
  for (const key of keys) {
    const val = vars?.[key];
    if (val) host.style.setProperty(key, val);
    else host.style.removeProperty?.(key);
  }
}

type RgbColor = { r: number; g: number; b: number; a: number };

function parseColor(color: string): RgbColor | null {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)/.exec(color);
  if (!match) return null;
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: match[4] === undefined ? 1 : Number(match[4]) };
}

function colorLuminance({ r, g, b }: RgbColor): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function formatColor({ r, g, b, a }: RgbColor): string {
  const rr = Math.round(r);
  const gg = Math.round(g);
  const bb = Math.round(b);
  return a < 0.999 ? `rgba(${rr}, ${gg}, ${bb}, ${Number(a.toFixed(3))})` : `rgb(${rr}, ${gg}, ${bb})`;
}

function blendColor(base: RgbColor, toward: RgbColor, amount: number): RgbColor {
  return {
    r: base.r + (toward.r - base.r) * amount,
    g: base.g + (toward.g - base.g) * amount,
    b: base.b + (toward.b - base.b) * amount,
    a: Math.min(1, base.a + (1 - base.a) * (amount * 0.6)),
  };
}

export type NativeButtonSample = {
  backgroundColor?: string;
  surfaceColor?: string;
  inkColor?: string;
  borderColor?: string;
  borderWidth?: string;
  borderStyle?: string;
  borderRadius?: string;
  /** Default look when no sibling button style is available. */
  fallback?: "translucent-dark" | "surface";
};

/**
 * Computes native-matching button CSS vars from a neighboring host-site control (or page surface).
 * Always returns a complete set of vars so the button never accidentally falls back to the cobalt sphere.
 */
export function nativeButtonThemeVars(sample: NativeButtonSample): PayButtonThemeVars {
  const rawBg = parseColor(sample.backgroundColor ?? "");
  const rawSurface = parseColor(sample.surfaceColor ?? "");
  const rawInk = parseColor(sample.inkColor ?? "");

  if (sample.fallback === "translucent-dark" && (!rawBg || rawBg.a < 0.08)) {
    const bg: RgbColor = { r: 17, g: 18, b: 20, a: 0.62 };
    const fg: RgbColor = rawInk && rawInk.a > 0 ? rawInk : { r: 255, g: 255, b: 255, a: 1 };
    return {
      "--fazer-btn-bg": formatColor(bg),
      "--fazer-btn-ink": formatColor(fg),
      "--fazer-btn-border": "1px solid rgba(255, 255, 255, 0.08)",
      "--fazer-btn-hover-bg": "rgba(17, 18, 20, 0.8)",
      "--fazer-btn-hover-filter": "none",
      "--fazer-btn-shadow": "none",
      "--fazer-btn-icon-shadow": "none",
    };
  }

  const baseBg = rawBg && rawBg.a > 0.05 ? rawBg : null;
  const dark = baseBg
    ? colorLuminance(baseBg) < 0.5
    : rawSurface && rawSurface.a > 0
      ? colorLuminance(rawSurface) < 0.5
      : rawInk
        ? colorLuminance(rawInk) >= 0.5
        : false;

  const bg: RgbColor = baseBg
    ? baseBg
    : rawSurface && rawSurface.a > 0
      ? blendColor(rawSurface, dark ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 }, dark ? 0.1 : 0.05)
      : dark
        ? { r: 43, g: 45, b: 49, a: 1 }
        : { r: 242, g: 243, b: 245, a: 1 };

  const fg: RgbColor = rawInk && rawInk.a > 0 ? rawInk : dark ? { r: 242, g: 243, b: 245, a: 1 } : { r: 24, g: 24, b: 27, a: 1 };
  const rawBorder = parseColor(sample.borderColor ?? "");
  const hasBorder = Boolean(rawBorder && rawBorder.a > 0 && parseFloat(sample.borderWidth ?? "0") > 0 && sample.borderStyle !== "none");
  const border = hasBorder
    ? `${sample.borderWidth} ${sample.borderStyle || "solid"} ${sample.borderColor}`
    : dark
      ? "1px solid rgba(255, 255, 255, 0.12)"
      : "1px solid rgba(15, 20, 25, 0.14)";

  const hoverTarget: RgbColor = dark ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 };
  const radius = sample.borderRadius && sample.borderRadius !== "" ? sample.borderRadius : undefined;
  return {
    "--fazer-btn-bg": formatColor(bg),
    "--fazer-btn-ink": formatColor(fg),
    "--fazer-btn-border": border,
    "--fazer-btn-hover-bg": formatColor(blendColor(bg, hoverTarget, baseBg && baseBg.a < 0.9 ? 0.18 : 0.09)),
    "--fazer-btn-hover-filter": "none",
    "--fazer-btn-shadow": "none",
    "--fazer-btn-icon-shadow": "none",
    ...(radius ? { "--fazer-btn-radius": radius } : {}),
  };
}

/** Finds the first non-transparent background color starting from `el` up to `documentElement`. */
function nearestSurfaceColor(el: Element | null): string {
  if (typeof getComputedStyle !== "function") return "";
  for (let current: Element | null = el; current; current = current.parentElement) {
    const bg = getComputedStyle(current).backgroundColor;
    const parsed = parseColor(bg);
    if (parsed && parsed.a > 0.05) return bg;
  }
  return "";
}

const nativeThemeSig = new WeakMap<HTMLElement, string>();

/** Applies native-matched button theme vars from a sibling control (or fallback surface), memoized per host. */
export function applyNativePayButtonTheme(
  host: HTMLElement,
  sibling: Element | null,
  options?: { surfaceFrom?: Element | null; fallback?: NativeButtonSample["fallback"] },
): void {
  const computed = sibling && typeof getComputedStyle === "function" ? getComputedStyle(sibling) : null;
  const vars = nativeButtonThemeVars({
    backgroundColor: computed?.backgroundColor,
    surfaceColor: nearestSurfaceColor(options?.surfaceFrom ?? sibling ?? host.parentElement),
    inkColor: computed?.color,
    borderColor: computed?.borderTopColor,
    borderWidth: computed?.borderTopWidth,
    borderStyle: computed?.borderTopStyle,
    borderRadius: computed?.borderTopLeftRadius,
    fallback: options?.fallback,
  });
  const sig = Object.values(vars).join("|");
  if (nativeThemeSig.get(host) === sig) return;
  nativeThemeSig.set(host, sig);
  applyPayButtonThemeVars(host, vars);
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
  width: var(--dots-size, 36px); height: var(--dots-size, 36px); border-radius: var(--fazer-btn-radius, 9999px);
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
svg { display: block; width: var(--fazer-btn-icon-size, 62%); height: var(--fazer-btn-icon-size, 62%); fill: currentColor; filter: var(--fazer-btn-icon-shadow, drop-shadow(0 1px 1.5px rgb(0 0 0 / 0.22))); }
@media (prefers-reduced-motion: reduce) { button { transition: none; } button:active { scale: none; } }
@media print { :host { display: none; } }
`;

const FAZER_MARK_PATH =
  "M149.3 187.8 L149.7 190.8 L152.8 196.5 L182.6 231.7 L212.2 262.3 L238.3 286.3 L265.7 308.8 L294.5 329.5 L321.6 346.2 L340.7 355.6 L347.5 357.2 L351.0 357.1 L392.6 348.3 L427.5 342.0 L480.2 334.9 L543.9 329.5 L572.2 328.9 L568.3 330.9 L516.8 343.3 L458.6 359.0 L404.5 376.2 L378.1 386.3 L352.5 398.6 L337.5 408.0 L327.5 417.9 L324.5 424.2 L321.4 434.4 L277.4 602.5 L232.5 777.6 L220.8 825.9 L219.3 836.2 L226.0 830.4 L289.2 753.8 L331.6 706.0 L382.9 652.1 L423.9 612.8 L433.7 609.3 L493.4 601.2 L524.9 595.8 L538.7 592.7 L559.2 586.7 L582.3 577.8 L598.3 570.2 L619.7 557.6 L636.9 545.2 L634.6 544.2 L628.3 544.0 L582.4 548.8 L547.0 550.5 L511.5 550.8 L497.5 550.5 L492.8 549.6 L530.6 540.0 L638.0 516.7 L661.6 509.0 L681.0 500.3 L696.2 491.2 L710.6 480.9 L724.4 469.7 L739.8 455.0 L753.9 439.1 L764.7 425.0 L776.7 407.5 L781.4 398.2 L775.2 398.7 L734.5 410.9 L682.9 423.7 L547.1 449.9 L498.6 460.5 L481.4 465.0 L465.0 471.7 L456.4 477.9 L440.9 492.4 L412.5 524.1 L379.6 565.9 L323.7 643.7 L315.6 652.9 L327.5 623.4 L347.3 581.8 L362.6 553.8 L381.3 523.7 L399.7 497.6 L415.2 478.3 L435.1 458.0 L454.3 442.4 L472.1 430.8 L487.8 422.4 L500.7 416.6 L524.1 408.3 L565.4 398.3 L652.7 382.7 L690.9 374.7 L725.2 365.8 L742.0 360.1 L755.0 354.5 L770.8 346.4 L785.9 337.1 L800.3 326.7 L816.6 313.1 L831.9 298.3 L848.4 279.7 L863.7 260.2 L875.3 242.5 L865.0 242.0 L783.8 250.3 L716.6 255.8 L617.4 261.0 L550.0 262.9 L496.7 263.1 L418.7 260.9 L386.9 257.6 L362.4 253.6 L334.7 247.7 L296.8 238.1 L235.8 219.4 L149.3 187.8 Z";

/** Fazer's swept-blade F mark in white, matching wordmark.tsx. */
function fazerMarkIcon(): SVGSVGElement {
  return svg(
    "svg",
    {
      viewBox: "145 184 735 656",
      "shape-rendering": "geometricPrecision",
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
