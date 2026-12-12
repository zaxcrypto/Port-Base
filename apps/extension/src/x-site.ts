import { handleFromPath } from "./handle.ts";
import { applyPayButtonThemeVars, type PayButtonTheme, type PayButtonThemeVars, type PaySite } from "./pay-button.ts";

/** The profile header on screen, if it's this handle's and not a stale one from the page before. */
function profileHeader(handle: string): HTMLElement | null {
  const name = document.querySelector<HTMLElement>('[data-testid="primaryColumn"] [data-testid="UserName"]');
  const at = `@${handle.toLowerCase()}`;
  const ours = name && Array.from(name.querySelectorAll("span")).some((span) => span.textContent?.trim().toLowerCase() === at);
  return ours ? name : null;
}

/** Every element under `node`, in tree order, including `node` itself when it is an element. */
function* walkElements(node: Node): Generator<Element> {
  if (node.nodeType === 1) yield node as Element;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) yield* walkElements(child);
  }
}

/** An element inside a post/card container, which the profile header logic must skip. */
function insidePost(element: Element): boolean {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (node.tagName === "ARTICLE" || node.hasAttribute("data-post-avatar")) return true;
  }
  return false;
}

/** True when a descendant element exists (real DOM and the tests' fake elements both report this). */
function hasElementChild(element: Element): boolean {
  for (const each of walkElements(element)) {
    if (each !== element) return true;
  }
  return false;
}

/** X's round "More" overflow button: its three-dots icon first, its label only as a last resort. */
function isMoreButton(element: Element): boolean {
  if (element.tagName !== "BUTTON") return false;
  for (const use of walkElements(element)) {
    if (use.tagName.toLowerCase() === "use" && (use.getAttribute("href") ?? "").endsWith("icon-more-dots-hor")) return true;
  }
  return (element.getAttribute("aria-label") ?? "").trim().toLowerCase() === "more";
}

/** X's own-profile Edit control, in old and new markup. Paying yourself makes no sense. */
function isEditProfile(element: Element): boolean {
  if (element.getAttribute("data-testid") === "editProfileButton") return true;
  if (element.tagName === "A" && (element.getAttribute("href") ?? "").endsWith("/settings/profile")) return true;
  return element.tagName === "BUTTON" && /^edit profile$/i.test(element.textContent?.trim() ?? "");
}

/**
 * The new X web app's profile "More" button: the new frontend has no data-testids, so the profile is
 * proven by the leaf span reading exactly `@handle` inside a block that also holds the profile's `h1`,
 * and the More button is the round overflow button after that span and before the profile tablist or
 * first post - never one of the per-post More buttons inside an article. Returns null on the old app,
 * on your own profile, or when the header on screen is stale.
 */
export function xProfileMoreButton(root: Node, handle: string): Element | null {
  const main = Array.from(walkElements(root)).find((el) => el.tagName === "MAIN");
  if (!main) return null;
  const at = `@${handle.toLowerCase()}`;
  const order = Array.from(walkElements(main));
  const spanIndex = order.findIndex((el) => {
    if (el.tagName !== "SPAN" || insidePost(el) || hasElementChild(el)) return false;
    if (el.textContent?.trim().toLowerCase() !== at) return false;
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (Array.from(walkElements(node)).some((each) => each.tagName === "H1")) return true;
    }
    return false;
  });
  if (spanIndex < 0) return null;
  // The profile's action row (More, notify) can come before the name in the markup while sitting beside the
  // avatar on screen, so the header is everything in main up to the tabs or the first post, not only what
  // follows the handle.
  const boundary = order.findIndex(
    (el, index) => index > spanIndex && (el.getAttribute("role") === "tablist" || el.tagName === "ARTICLE"),
  );
  const headerSlice = order.slice(0, boundary < 0 ? order.length : boundary);
  // Your own profile shows Edit profile, not More.
  if (headerSlice.some(isEditProfile)) return null;
  for (let index = headerSlice.length - 1; index >= 0; index -= 1) {
    const el = headerSlice[index];
    if (!insidePost(el) && isMoreButton(el)) return el;
  }
  return null;
}

/** X's "More" button in someone else's profile header: the Pay button goes just before it. */
function moreButton(handle: string): HTMLElement | null {
  if (profileHeader(handle)) {
    const column = document.querySelector('[data-testid="primaryColumn"]');
    // Your own profile has Edit profile instead, and paying yourself makes no sense.
    if (!column || column.querySelector('[data-testid="editProfileButton"]')) return null;
    const actions = column.querySelector<HTMLElement>('[data-testid="userActions"]');
    if (actions) return actions;
  }
  return xProfileMoreButton(document, handle) as HTMLElement | null;
}

/**
 * The Pay button's theme on X. `x-native` (the default) mirrors X's own circular action buttons, following
 * X's light/dark mode live; `arc-blue` keeps Fazer's cobalt sphere. Settings can later expose this pick -
 * the presets stay structured here so it is a one-line switch plus a stored preference.
 */
export const X_PAY_BUTTON_THEME: PayButtonTheme = "x-native";

type Rgb = { r: number; g: number; b: number; a: number };

/** Parses `rgb(...)`/`rgba(...)` as serialized by getComputedStyle; null for anything else. */
export function parseCssColor(color: string): Rgb | null {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)/.exec(color);
  if (!match) return null;
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: match[4] === undefined ? 1 : Number(match[4]) };
}

/** Rough relative luminance, 0 (black) to 1 (white). */
function luminance({ r, g, b }: Rgb): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

const css = ({ r, g, b }: Rgb): string => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;

/** Mixes `amount` of `toward` into `base`, for hover tints. */
function mix(base: Rgb, toward: Rgb, amount: number): Rgb {
  return {
    r: base.r + (toward.r - base.r) * amount,
    g: base.g + (toward.g - base.g) * amount,
    b: base.b + (toward.b - base.b) * amount,
    a: 1,
  };
}

/** What X's own buttons tell us, read live from the page. */
export type XNativeSample = {
  /** The page background color (pure black/white on X's dark/light, dim blue-grey on Dim). */
  surface: string;
  /** A native circle button's icon color. */
  ink: string;
  borderColor: string;
  borderWidth: string;
  borderStyle: string;
};

/**
 * The `x-native` theme for one sample of X's own chrome: the circle's surface is the page's own background
 * (black in lights-out, dim blue-grey in Dim, white in light), the F mark takes the native buttons' exact
 * icon color - white in dark mode, near-black in light - and the border copies the native circle's, so the
 * button is indistinguishable in geometry and finish from the More and Message circles beside it. Hover is
 * a faint tint of the ink over the surface, X's own hover feel.
 */
export function xNativeThemeVars(sample: XNativeSample): PayButtonThemeVars {
  const surface = parseCssColor(sample.surface);
  const ink = parseCssColor(sample.ink);
  // The mode is read from the page background first; if that's missing or transparent, light icons mean dark mode.
  const dark = surface && surface.a > 0 ? luminance(surface) < 0.5 : ink ? luminance(ink) >= 0.5 : false;
  const bg: Rgb = surface && surface.a > 0 ? surface : dark ? { r: 0, g: 0, b: 0, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  const fg: Rgb = ink && ink.a > 0 ? ink : dark ? { r: 255, g: 255, b: 255, a: 1 } : { r: 15, g: 20, b: 25, a: 1 };
  const width = parseFloat(sample.borderWidth) > 0 ? sample.borderWidth : "1px";
  const style = sample.borderStyle && sample.borderStyle !== "none" ? sample.borderStyle : "solid";
  const border = parseCssColor(sample.borderColor);
  const borderColor = border && border.a > 0 ? sample.borderColor : dark ? "rgb(83, 100, 113)" : "rgb(207, 217, 222)";
  return {
    "--fazer-btn-bg": css(bg),
    "--fazer-btn-ink": css(fg),
    "--fazer-btn-border": `${width} ${style} ${borderColor}`,
    "--fazer-btn-hover-bg": css(mix(bg, fg, 0.09)),
    "--fazer-btn-hover-filter": "none",
    "--fazer-btn-shadow": "none",
    "--fazer-btn-icon-shadow": "none",
  };
}

/**
 * The page's own surface color. The new X app can leave `body` transparent and paint the app frame
 * instead, so it falls back to `[data-app-frame]` and then `html`.
 */
export function pageSurfaceColor(root: Document, styles: (element: Element) => CSSStyleDeclaration): string {
  const body = styles(root.body).backgroundColor;
  if (parseCssColor(body)?.a) return body;
  const frame = root.querySelector("[data-app-frame]");
  if (frame) {
    const painted = styles(frame).backgroundColor;
    if (parseCssColor(painted)?.a) return painted;
  }
  return styles(root.documentElement).backgroundColor;
}

/** Reads X's own theme off the page and restyles the button to match; cheap enough to run every placement. */
function applyXNativeTheme(host: HTMLElement, native: HTMLElement, from: CSSStyleDeclaration): void {
  if (X_PAY_BUTTON_THEME !== "x-native") {
    applyPayButtonThemeVars(host, null);
    return;
  }
  const surface = pageSurfaceColor(document, getComputedStyle);
  const vars = xNativeThemeVars({
    surface,
    ink: from.color,
    borderColor: from.borderTopColor,
    borderWidth: from.borderTopWidth,
    borderStyle: from.borderTopStyle,
  });
  const signature = Object.values(vars).join("|");
  if ((host as unknown as { xThemeSig?: string }).xThemeSig === signature) return;
  (host as unknown as { xThemeSig?: string }).xThemeSig = signature;
  applyPayButtonThemeVars(host, vars);
}

/**
 * The visual gap between More and its neighbour in the action row: to the next sibling (looking up a few
 * wrappers), or failing that from the previous one. Zero or implausible gaps fall back to X's usual 8px.
 */
export function actionGap(more: HTMLElement, host: HTMLElement): number {
  const box = more.getBoundingClientRect();
  const sideways = (neighbor: Element | null, towardRight: boolean): number | null => {
    if (!neighbor || neighbor === host) return null;
    const other = neighbor.getBoundingClientRect();
    if (other.width === 0 || other.height === 0) return null;
    return towardRight ? other.left - box.right : box.left - other.right;
  };
  let next: Element | null = more;
  for (let level = 0; level < 3 && next; level += 1, next = next.parentElement) {
    const gap = sideways(next.nextElementSibling, true);
    if (gap !== null && gap >= 0 && gap <= 40) return gap;
  }
  const previous = more.previousElementSibling === host ? host.previousElementSibling : more.previousElementSibling;
  const gap = sideways(previous, false);
  if (gap !== null && gap >= 0 && gap <= 40) return gap;
  return 8;
}

/** X: the Pay button sits in a profile's row of round buttons (More, Message, X Money's $), their size and spacing. */
export const X_SITE: PaySite = {
  platform: "x",
  usernameFromPath: handleFromPath,
  place(handle, host) {
    const more = moreButton(handle);
    if (!more) return false;
    if (host.nextElementSibling !== more) more.before(host);
    const from = getComputedStyle(more);
    // The new app spaces its round buttons from outside the More button itself (a wrapper or the next
    // button's own margin), so copying More's margins leaves the Pay circle touching it: measure the real gap.
    const gap = Math.max(parseFloat(from.marginRight) || 0, actionGap(more, host));
    host.style.margin = `${from.marginTop} ${gap}px ${from.marginBottom} ${from.marginLeft}`;
    host.style.setProperty("--dots-size", from.height);
    applyXNativeTheme(host, more, from);
    return true;
  },
  label: (handle) => `Pay @${handle} with Fazer`,
};
