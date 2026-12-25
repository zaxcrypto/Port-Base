import { isDiscordUserId } from "./handle.ts";
import { applyNativePayButtonTheme } from "./pay-button.ts";

/**
 * Discord profiles on discord.com, for the Pay button there. Discord is a single-page app with no
 * profile URLs, so unlike X or GitHub there is no path to read: the button appears only inside the two
 * transient surfaces Discord draws for a user, the profile popout and the full profile modal, and never
 * in chat rows, member lists or sidebars. The numeric user ID it carries comes from the profile's own
 * avatar or banner CDN URL (`cdn.discordapp.com/avatars/<id>/...`), and it is only a hint: the website
 * reads the account fresh from Discord by that ID before any money moves.
 */

/** Stamped on a profile root once the button is in it, with the user ID it was injected for. */
export const FAZER_INJECTED_ATTR = "data-fazer-injected";

/**
 * The surfaces a Pay button may live in: Discord's user profile popout and full profile modal. Discord's
 * current design uses stable kebab-case classes (`.user-profile-popout`, `.user-profile-modal`); the
 * `[class*=...]` forms catch the hashed-class builds. Chat messages, member list rows and the DM sidebar
 * panel never match, which keeps every injection strictly inside a profile surface.
 */
const POPOUT_CLASS_HINTS = ["user-profile-popout", "userPopoutOuter"];
const MODAL_CLASS_HINTS = ["user-profile-modal", "userProfileModalOuter"];

/**
 * The account popout Discord draws for yourself from the bottom-left panel: paying yourself makes no
 * sense, and it shares the profile popout's look, so it is excluded by its own class hint.
 */
const SELF_POPOUT_HINTS = ["accountProfilePopout"];

/** Mutual-friend rows, tab panels and connected accounts inside a profile can carry other users' avatars. */
const FOREIGN_CONTENT_HINTS = ["mutual", "listRow", "connectedAccount", "activity"];

function classText(element: Element): string {
  return element.getAttribute("class") ?? "";
}

function hasClassHint(element: Element, hints: readonly string[]): boolean {
  const text = classText(element);
  return hints.some((hint) => text.includes(hint));
}

/** Every element under `node`, in tree order, including `node` itself when it is an element. */
function* walkElements(node: Node): Generator<Element> {
  if (node.nodeType === 1) yield node as Element;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) yield* walkElements(child);
  }
}

/** The surface a root is, for sizing and placement. */
export type DiscordProfileKind = "popout" | "modal";

export function discordProfileKind(root: Element): DiscordProfileKind | null {
  if (hasClassHint(root, MODAL_CLASS_HINTS)) return "modal";
  if (hasClassHint(root, POPOUT_CLASS_HINTS)) return "popout";
  return null;
}

/**
 * The outermost profile popout/modal roots in the document. Nested matches (a modal renders popout-like
 * parts inside it) collapse to their outermost ancestor, so each profile surface is injected exactly once.
 */
export function findDiscordProfileRoots(doc: Document | Element): Element[] {
  const matches: Element[] = [];
  for (const element of walkElements(doc)) {
    if (!discordProfileKind(element)) continue;
    if (hasClassHint(element, SELF_POPOUT_HINTS)) continue;
    matches.push(element);
  }
  return matches.filter((element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (matches.includes(parent)) return false;
    }
    return true;
  });
}

/**
 * The numeric user ID inside a Discord CDN URL, or null. Avatars (`/avatars/<id>/`), guild member
 * avatars (`/guilds/<guild>/users/<id>/avatars/`) and profile banners (`/banners/<id>/`) all carry the
 * ID; default avatars (`/embed/avatars/<n>.png`) don't, and neither does any other host.
 */
export function discordUserIdFromCdnUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.hostname !== "cdn.discordapp.com" && parsed.hostname !== "media.discordapp.net") return null;
  const fromUsers = /\/users\/(\d{17,20})\/(?:avatars|banner)\b/.exec(parsed.pathname);
  const fromDirect = /\/(?:avatars|banners)\/(\d{17,20})\//.exec(parsed.pathname);
  const id = fromUsers?.[1] ?? fromDirect?.[1] ?? null;
  return id && isDiscordUserId(id) ? id : null;
}

/** Whether an element sits inside mutual-friend rows, tab panels or other content that isn't the profile's owner. */
function insideForeignContent(element: Element, root: Element): boolean {
  for (let current: Element | null = element; current && current !== root; current = current.parentElement) {
    if (current.getAttribute("role") === "tabpanel") return true;
    if (hasClassHint(current, FOREIGN_CONTENT_HINTS)) return true;
  }
  return false;
}

/** CDN image URLs a profile surface shows for its owner: avatar `<img>` sources and banner `background-image` styles, in tree order. */
function ownerImageUrls(root: Element): string[] {
  const urls: string[] = [];
  for (const element of walkElements(root)) {
    if (insideForeignContent(element, root)) continue;
    if (element.tagName === "IMG") {
      const src = element.getAttribute("src");
      if (src) urls.push(src);
    }
    const style = element.getAttribute("style");
    if (style && style.includes("background-image")) {
      const match = /url\(["']?(https?:\/\/[^"')]+)["']?\)/.exec(style);
      if (match) urls.push(match[1]);
    }
  }
  return urls;
}

/**
 * The numeric user ID of the profile a popout/modal shows, read from its own avatar or banner image.
 * Null when the profile has only a default avatar and no banner: without the ID there is nobody safe to
 * pay, so no button is injected at all rather than guessing from page text.
 */
export function extractDiscordUserId(root: Element): string | null {
  for (const url of ownerImageUrls(root)) {
    const id = discordUserIdFromCdnUrl(url);
    if (id) return id;
  }
  return null;
}

/** The first avatar URL the profile surface shows for its owner, for the wizard prefill. */
export function extractDiscordAvatarUrl(root: Element): string | null {
  for (const element of walkElements(root)) {
    if (insideForeignContent(element, root)) continue;
    if (element.tagName !== "IMG") continue;
    const src = element.getAttribute("src");
    if (src && discordUserIdFromCdnUrl(src)) return src;
  }
  return null;
}

function firstTextIn(root: Element, hints: readonly string[], excludeHints: readonly string[]): string | null {
  for (const element of walkElements(root)) {
    if (insideForeignContent(element, root)) continue;
    if (!hasClassHint(element, hints)) continue;
    if (excludeHints.length && hasClassHint(element, excludeHints)) continue;
    // Wrappers match the same hints as the text leaf inside them; the leaf is what reads cleanly.
    let wrapper = false;
    for (const descendant of walkElements(element)) {
      if (descendant !== element && hasClassHint(descendant, hints)) {
        wrapper = true;
        break;
      }
    }
    if (wrapper) continue;
    const text = element.textContent?.trim() ?? "";
    if (text && text.length <= 64) return text;
  }
  return null;
}

/** A Discord username as the platform shapes it (2 to 32 lowercase letters, digits, `_` or `.`, no `..`). */
const DISCORD_USERNAME = /^(?!.*\.\.)[a-z0-9_.]{2,32}$/;

/**
 * Who the profile is about, as readable text: the exact unique username beneath the display name (for the
 * button's label) and the display name itself. Both are display-only hints; the payment always goes by
 * the numeric ID from the profile's images.
 */
export function extractDiscordNames(root: Element): { username: string | null; displayName: string | null } {
  let username: string | null = null;
  for (const element of walkElements(root)) {
    if (insideForeignContent(element, root)) continue;
    if (!hasClassHint(element, ["userTagUsername", "username"])) continue;
    if (hasClassHint(element, ["displayName"])) continue;
    let wrapper = false;
    for (const descendant of walkElements(element)) {
      if (descendant !== element && hasClassHint(descendant, ["userTagUsername", "username"])) {
        wrapper = true;
        break;
      }
    }
    if (wrapper) continue;
    const text = (element.textContent?.trim() ?? "").replace(/^@/, "");
    if (DISCORD_USERNAME.test(text)) {
      username = text;
      break;
    }
  }
  const displayName = firstTextIn(root, ["displayName", "globalName"], []);
  return { username, displayName };
}

/** Everything a profile surface says about its owner. */
export interface DiscordProfileHint {
  userId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  kind: DiscordProfileKind;
}

export function extractDiscordProfile(root: Element): DiscordProfileHint | null {
  const userId = extractDiscordUserId(root);
  const kind = discordProfileKind(root);
  if (!userId || !kind) return null;
  const { username, displayName } = extractDiscordNames(root);
  return { userId, username, displayName, avatarUrl: extractDiscordAvatarUrl(root), kind };
}

const DEFAULT_BUTTON_PX = 32;

/**
 * Measures a button's true CSS layout size, immune to CSS `transform: scale(...)` open animations
 * that cause `getBoundingClientRect()` to return shrunk dimensions (e.g. 27px instead of 36px).
 */
function measureUntransformedButtonSize(el: Element): number | null {
  const htmlEl = el as HTMLElement;
  const offH = typeof htmlEl.offsetHeight === "number" ? htmlEl.offsetHeight : 0;
  const offW = typeof htmlEl.offsetWidth === "number" ? htmlEl.offsetWidth : 0;
  if (offH >= 20 && offH <= 48) {
    return Math.round(offW >= 20 && offW <= 48 && Math.abs(offW - offH) <= 6 ? Math.max(offH, offW) : offH);
  }
  if (typeof getComputedStyle === "function") {
    const cs = getComputedStyle(htmlEl);
    const ch = parseFloat(cs.height ?? "");
    const cw = parseFloat(cs.width ?? "");
    if (Number.isFinite(ch) && ch >= 20 && ch <= 48) {
      return Math.round(
        Number.isFinite(cw) && cw >= 20 && cw <= 48 && Math.abs(cw - ch) <= 6 ? Math.max(ch, cw) : ch,
      );
    }
  }
  const box = typeof htmlEl.getBoundingClientRect === "function" ? htmlEl.getBoundingClientRect() : null;
  if (box && box.height >= 20 && box.height <= 48) {
    return Math.round(
      box.width >= 20 && box.width <= 48 && Math.abs(box.width - box.height) <= 6
        ? Math.max(box.height, box.width)
        : box.height,
    );
  }
  return null;
}

/** Every innermost element carrying the circular banner button class (the buttons themselves, never their wrappers). */
function innermostBannerButtons(root: Element): Element[] {
  const buttons: Element[] = [];
  for (const element of walkElements(root)) {
    if (!classText(element).includes("bannerButton")) continue;
    let innermost = true;
    for (const descendant of walkElements(element)) {
      if (descendant !== element && classText(descendant).includes("bannerButton")) {
        innermost = false;
        break;
      }
    }
    if (innermost) buttons.push(element);
  }
  return buttons;
}

/** The deepest element inside `root` that is an ancestor of both `a` and `b`. */
function lowestCommonAncestor(a: Element, b: Element, root: Element): Element | null {
  const chain = new Set<Element>();
  for (let current: Element | null = a; current && current !== root; current = current.parentElement) {
    chain.add(current);
  }
  for (let current: Element | null = b; current && current !== root; current = current.parentElement) {
    if (chain.has(current)) return current;
  }
  return null;
}

/**
 * The horizontal row of circular action buttons Discord draws over a popout's banner (Add Friend, More):
 * each button sits in its own wrapper, and the wrappers are direct siblings in one flex row. That row is
 * the lowest common ancestor of every circular button, so the Pay button lands as a direct sibling of the
 * wrappers - never inside one wrapper, where it would stack vertically above its button.
 */
export function findPopoutCircularRow(root: Element): HTMLElement | null {
  const buttons = innermostBannerButtons(root);
  if (buttons.length === 0) return null;
  let row: Element | null;
  if (buttons.length === 1) {
    // One circular button: when it sits alone in its parent, that parent is a dedicated wrapper and the
    // row is one level up; a parent with several children is already the row itself.
    const parent = buttons[0].parentElement;
    if (!parent) return null;
    let elementChildren = 0;
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) elementChildren += 1;
    }
    row = elementChildren <= 1 ? parent.parentElement : parent;
  } else {
    row = buttons[0].parentElement;
    for (const button of buttons.slice(1)) {
      row = row ? lowestCommonAncestor(row, button, root) : null;
      if (!row) break;
    }
  }
  if (row && typeof (row as HTMLElement).insertBefore === "function") return row as HTMLElement;
  return null;
}

/** Kept for tests and older callers: the circular banner row of a popout. */
export function findBannerActionRow(root: Element): HTMLElement | null {
  return findPopoutCircularRow(root);
}

/** The size Discord's own circular banner buttons render at, for `--dots-size`; 32px when unknown. */
export function bannerButtonSize(root: Element): number {
  for (const element of innermostBannerButtons(root)) {
    const size = measureUntransformedButtonSize(element);
    if (size !== null) return size;
  }
  return DEFAULT_BUTTON_PX;
}

/**
 * The profile action row inside the full profile modal's left pane: the one holding `Add Friend` /
 * `Message` / `More (...)`. Anchored on the `profileButtons` container class, with an English-text
 * fallback that climbs from the `Add Friend` / `Message` button to the row holding its siblings.
 */
export function findModalActionRow(root: Element): HTMLElement | null {
  for (const element of walkElements(root)) {
    if (!classText(element).includes("profileButtons")) continue;
    let innermost = true;
    for (const descendant of walkElements(element)) {
      if (descendant !== element && classText(descendant).includes("profileButtons")) {
        innermost = false;
        break;
      }
    }
    if (innermost && typeof (element as HTMLElement).appendChild === "function") return element as HTMLElement;
  }

  // Fallback: a leaf button reading exactly "Add Friend" or "Message", then the row that holds its siblings.
  for (const element of walkElements(root)) {
    const text = element.textContent?.trim() ?? "";
    if (text !== "Add Friend" && text !== "Message") continue;
    if (element.tagName !== "BUTTON" && element.getAttribute("role") !== "button") continue;
    for (let row = element.parentElement; row && row !== root; row = row.parentElement) {
      let branches = 0;
      for (let child = row.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        if (child === element || containsButtonish(child as Element)) branches += 1;
      }
      if (branches >= 2 && typeof (row as HTMLElement).appendChild === "function") return row as HTMLElement;
    }
  }
  return null;
}

function containsButtonish(element: Element): boolean {
  for (const descendant of walkElements(element)) {
    if (descendant.tagName === "BUTTON" || descendant.getAttribute("role") === "button") return true;
  }
  return false;
}

/** The height the modal's action row buttons render at, measured off its non-host children; 32px when unknown. */
function actionRowButtonSize(row: Element, skip?: Element): number {
  let best = 0;
  for (let child = lastElementChild(row); child; child = previousElementSibling(child)) {
    if (child === skip) continue;
    const size = measureUntransformedButtonSize(child);
    if (size !== null && size > best) best = size;
  }
  return best > 0 ? best : DEFAULT_BUTTON_PX;
}

function lastElementChild(element: Element): Element | null {
  let last: Element | null = null;
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) last = child as Element;
  }
  return last;
}

function previousElementSibling(element: Element): Element | null {
  // Fixtures and real DOM both order siblings through parentElement children; walk from the parent.
  const parent = element.parentElement;
  if (!parent) return null;
  let previous: Element | null = null;
  for (let child = parent.firstChild; child && child !== element; child = child.nextSibling) {
    if (child.nodeType === 1) previous = child as Element;
  }
  return previous;
}

/** Whether the row already spaces its children itself with a flex gap, so no margin is needed. */
function rowHasGap(row: Element): boolean {
  if (typeof getComputedStyle !== "function") return false;
  const gap = getComputedStyle(row as HTMLElement).gap;
  return typeof gap === "string" && gap !== "" && gap !== "normal" && !/^0(px)?$/.test(gap);
}

/**
 * Puts the Pay button's `host` in a profile surface and returns true.
 *
 * Popout: as a direct sibling inside the outer horizontal flex row of circular banner buttons, first in
 * line (`[Fazer] [Add Friend] [...]`) at their exact size, on one straight horizontal row. With no
 * circular buttons at all it falls back to the banner's top-right corner, which a popout leaves empty.
 *
 * Full profile modal: appended at the end of the left pane's `Add Friend` / `Message` / `More` action row
 * (`[Add Friend] [Chat] [...] [Fazer]`), matching its 32px height and 8px spacing. The modal never uses
 * the absolute top-right fallback: that corner belongs to Discord's close (X) button, so when the action
 * row hasn't rendered yet there is simply no injection until it has.
 */
export function placeDiscordPayButton(root: Element, host: HTMLElement): boolean {
  const kind = discordProfileKind(root);
  host.style.flexShrink = "0";
  host.style.alignSelf = "center";

  if (kind === "modal") {
    const row = findModalActionRow(root);
    if (!row) return false;
    // Prefer the trailing secondary/icon button (e.g. "...") right beside Fazer, even if wrapped.
    const buttons: Element[] = [];
    const collect = (node: Node) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1 || child === host) continue;
        const el = child as Element;
        if (el.tagName === "BUTTON" || el.getAttribute("role") === "button") {
          buttons.push(el);
        } else {
          collect(el);
        }
      }
    };
    collect(row);
    const nativeSibling = buttons[buttons.length - 1] ?? row.querySelector?.("button, [role='button']") ?? null;
    // Measure all sibling action buttons using untransformed layout size and match the tallest
    // valid action button (prevents shrinking when Discord animates the modal open or has a smaller
    // nested icon button at the end of the row).
    let bestSize = 0;
    for (const btn of buttons) {
      const measured = measureUntransformedButtonSize(btn);
      if (measured !== null && measured > bestSize) bestSize = measured;
    }
    const size = bestSize > 0 ? bestSize : actionRowButtonSize(row, host);
    host.style.setProperty("--dots-size", `${size}px`);
    host.style.margin = rowHasGap(row) ? "0" : "0 0 0 8px";
    host.style.position = "";
    host.style.top = "";
    host.style.right = "";
    host.style.zIndex = "";
    if (host.parentElement !== row || lastElementChild(row) !== host) row.appendChild(host);
    applyNativePayButtonTheme(host, nativeSibling, { surfaceFrom: root, fallback: "surface" });
    return true;
  }

  const row = findPopoutCircularRow(root);
  host.style.setProperty("--dots-size", `${bannerButtonSize(root)}px`);
  if (row) {
    host.style.margin = rowHasGap(row) ? "0" : "0 8px 0 0";
    host.style.position = "";
    host.style.top = "";
    host.style.right = "";
    host.style.zIndex = "";
    if (row.firstChild !== host) row.insertBefore(host, row.firstChild);
    let nativeSibling: Element | null = null;
    for (let child = row.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1 || child === host) continue;
      const el = child as Element;
      if (el.tagName === "BUTTON" || el.getAttribute("role") === "button") {
        nativeSibling = el;
        break;
      }
      const inner = el.querySelector?.("button, [role='button']");
      if (inner) {
        nativeSibling = inner;
        break;
      }
    }
    applyNativePayButtonTheme(host, nativeSibling ?? row.querySelector?.("button, [role='button']") ?? null, {
      surfaceFrom: row,
      fallback: "translucent-dark",
    });
    return true;
  }
  if (kind !== "popout") return false;
  // Popout-only fallback: no circular actions yet, so mirror where they sit over the banner's top-right
  // corner. Never applied to the modal, whose top-right corner carries the close (X) button.
  const container = root as HTMLElement;
  if (typeof container.appendChild !== "function") return false;
  const computed = typeof getComputedStyle === "function" ? getComputedStyle(container) : null;
  if (computed && computed.position === "static") container.style.position = "relative";
  host.style.position = "absolute";
  host.style.top = "12px";
  host.style.right = "12px";
  host.style.zIndex = "2";
  host.style.margin = "0";
  if (host.parentElement !== container) container.appendChild(host);
  applyNativePayButtonTheme(host, null, { surfaceFrom: root, fallback: "translucent-dark" });
  return true;
}

/** The button's accessible name and the wizard's working copy, from the profile hint. */
export function discordPayLabel(profile: DiscordProfileHint): string {
  const who = profile.username ? `@${profile.username}` : profile.displayName;
  return who ? `Pay ${who} on Discord with Fazer` : "Pay on Discord with Fazer";
}
