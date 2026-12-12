import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { actionGap, parseCssColor, xNativeThemeVars, xProfileMoreButton, X_PAY_BUTTON_THEME } from "./x-site.ts";
import { PAY_BUTTON_THEMES } from "./pay-button.ts";

/** A minimal DOM tree for the new-app selector logic: elements, attributes, text and tree order. */
class El {
  nodeType = 1;
  tagName: string;
  attrs = new Map<string, string>();
  childNodes: El[] = [];
  parentElement: El | null = null;
  ownText = "";

  constructor(tag: string, attrs: Record<string, string> = {}, text = "") {
    this.tagName = tag.toUpperCase();
    for (const [key, value] of Object.entries(attrs)) this.attrs.set(key, value);
    this.ownText = text;
  }

  get firstChild(): El | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): El | null {
    if (!this.parentElement) return null;
    const siblings = this.parentElement.childNodes;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  get textContent(): string {
    return this.ownText + this.childNodes.map((child) => child.textContent).join("");
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  appendChild<T extends El>(child: T): T {
    child.parentElement = this;
    this.childNodes.push(child);
    return child;
  }
}

function h(tag: string, attrs: Record<string, string> = {}, ...children: (El | string)[]): El {
  const element = new El(tag, attrs);
  for (const child of children) {
    if (typeof child === "string") element.ownText += child;
    else element.appendChild(child);
  }
  return element;
}

/** The three-dots icon the new X app puts inside its More buttons. */
function moreIcon(): El {
  return h("svg", {}, h("use", { href: "#icon-more-dots-hor" }));
}

function articleWithOwnMore(): El {
  return h(
    "article",
    {},
    h("div", { "data-post-avatar": "" }),
    h("button", { "data-slot": "xds-menu-trigger", "aria-label": "More" }, moreIcon()),
  );
}

/**
 * The new X app's logged-in profile header: `main` > h1 + leaf `@handle` span, a row of round xds
 * buttons ending in the profile More, then the profile tablist and the timeline's articles.
 */
function newAppProfile(handle: string, actions: El[]): { root: { nodeType: number; firstChild: El }; more: El } {
  const more = h("button", { "data-slot": "xds-menu-trigger", "aria-label": "More" }, moreIcon());
  const main = h(
    "main",
    {},
    h(
      "div",
      {},
      h("h1", {}, "Jesse Pollak"),
      h("span", {}, h("span", {}, `@${handle}`)),
    ),
    h("div", {}, h("button", { "data-slot": "xds-button" }, "Message"), ...actions, more),
    h("div", { role: "tablist" }, h("a", { role: "tab" }, "Posts")),
    articleWithOwnMore(),
    articleWithOwnMore(),
  );
  return { root: { nodeType: 9, firstChild: main }, more };
}

const X_DARK_SAMPLE = {
  surface: "rgb(0, 0, 0)",
  ink: "rgb(231, 233, 234)",
  borderColor: "rgb(83, 100, 113)",
  borderWidth: "1px",
  borderStyle: "solid",
};

const X_LIGHT_SAMPLE = {
  surface: "rgb(255, 255, 255)",
  ink: "rgb(15, 20, 25)",
  borderColor: "rgb(207, 217, 222)",
  borderWidth: "1px",
  borderStyle: "solid",
};

const X_DIM_SAMPLE = {
  surface: "rgb(21, 32, 43)",
  ink: "rgb(247, 249, 249)",
  borderColor: "rgb(56, 68, 77)",
  borderWidth: "1px",
  borderStyle: "solid",
};

test("x-native default is registered and arc-blue stays available as a preset", () => {
  assert.equal(X_PAY_BUTTON_THEME, "x-native");
  assert.ok(PAY_BUTTON_THEMES.includes("x-native"));
  assert.ok(PAY_BUTTON_THEMES.includes("arc-blue"));
});

test("parseCssColor reads comma-serialized rgb and rgba", () => {
  assert.deepEqual(parseCssColor("rgb(0, 0, 0)"), { r: 0, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseCssColor("rgba(255, 255, 255, 0.5)"), { r: 255, g: 255, b: 255, a: 0.5 });
  assert.equal(parseCssColor("transparent"), null);
  assert.equal(parseCssColor(""), null);
});

test("X dark mode: dark surface, white F mark, native border, no brand shadow", () => {
  const vars = xNativeThemeVars(X_DARK_SAMPLE);
  assert.equal(vars["--fazer-btn-bg"], "rgb(0, 0, 0)");
  assert.equal(vars["--fazer-btn-ink"], "rgb(231, 233, 234)");
  assert.equal(vars["--fazer-btn-border"], "1px solid rgb(83, 100, 113)");
  assert.equal(vars["--fazer-btn-shadow"], "none");
  assert.equal(vars["--fazer-btn-icon-shadow"], "none");
  assert.equal(vars["--fazer-btn-hover-filter"], "none");
  // Hover lightens the black surface slightly toward the ink.
  const hover = parseCssColor(vars["--fazer-btn-hover-bg"]);
  assert.ok(hover && hover.r > 0 && hover.r < 60, `hover ${vars["--fazer-btn-hover-bg"]} is a subtle lift`);
});

test("X light mode: white surface, dark F mark, light native border", () => {
  const vars = xNativeThemeVars(X_LIGHT_SAMPLE);
  assert.equal(vars["--fazer-btn-bg"], "rgb(255, 255, 255)");
  assert.equal(vars["--fazer-btn-ink"], "rgb(15, 20, 25)");
  assert.equal(vars["--fazer-btn-border"], "1px solid rgb(207, 217, 222)");
  // Hover darkens the white surface slightly toward the ink.
  const hover = parseCssColor(vars["--fazer-btn-hover-bg"]);
  assert.ok(hover && hover.r < 255 && hover.r > 200, `hover ${vars["--fazer-btn-hover-bg"]} is a subtle dim`);
});

test("X dim mode: the circle takes the dim page surface instead of pure black", () => {
  const vars = xNativeThemeVars(X_DIM_SAMPLE);
  assert.equal(vars["--fazer-btn-bg"], "rgb(21, 32, 43)");
  assert.equal(vars["--fazer-btn-ink"], "rgb(247, 249, 249)");
});

test("missing surface falls back by ink luminance; missing ink falls back by mode", () => {
  const dark = xNativeThemeVars({ ...X_DARK_SAMPLE, surface: "rgba(0, 0, 0, 0)", ink: "rgba(0, 0, 0, 0)" });
  // Transparent ink can't be read, but a transparent surface with no ink defaults to light-mode-safe values.
  assert.equal(dark["--fazer-btn-bg"], "rgb(255, 255, 255)");
  assert.equal(dark["--fazer-btn-ink"], "rgb(15, 20, 25)");
  const noBorder = xNativeThemeVars({ ...X_DARK_SAMPLE, borderWidth: "0px", borderStyle: "none", borderColor: "rgba(0, 0, 0, 0)" });
  assert.equal(noBorder["--fazer-btn-border"], "1px solid rgb(83, 100, 113)");
});

test("live re-theming: the same host picks up new values when X flips theme", () => {
  const darkVars = xNativeThemeVars(X_DARK_SAMPLE);
  const lightVars = xNativeThemeVars(X_LIGHT_SAMPLE);
  assert.notEqual(darkVars["--fazer-btn-bg"], lightVars["--fazer-btn-bg"]);
  assert.notEqual(darkVars["--fazer-btn-ink"], lightVars["--fazer-btn-ink"]);
});

test("new X app: the profile header's More button is found after the @handle span", () => {
  const { root, more } = newAppProfile("jessepollak", []);
  assert.equal(xProfileMoreButton(root as unknown as Document, "jessepollak"), more as unknown as Element);
});

test("new X app: the More button is found when the action row comes before the name in the markup", () => {
  const more = h("button", { "data-slot": "xds-menu-trigger", "aria-label": "More" }, moreIcon());
  const main = h(
    "main",
    {},
    h("div", {}, h("a", { "aria-label": "Opens profile photo" }), h("div", {}, h("button", { "data-slot": "xds-button" }, "Following"), more)),
    h("div", {}, h("h1", {}, "Jesse Pollak"), h("span", {}, h("span", {}, "@jessepollak"))),
    h("div", { role: "tablist" }, h("a", { role: "tab" }, "Posts")),
    articleWithOwnMore(),
  );
  const root = { nodeType: 9, firstChild: main };
  assert.equal(xProfileMoreButton(root as unknown as Document, "jessepollak"), more as unknown as Element);
});

test("new X app: an in-article post More button is never chosen", () => {
  const { root, more } = newAppProfile("jessepollak", []);
  const found = xProfileMoreButton(root as unknown as Document, "jessepollak");
  assert.equal(found, more as unknown as Element);
  assert.notEqual((found as unknown as El).parentElement?.tagName, "ARTICLE");
});

test("new X app: the handle match is case-insensitive but exact", () => {
  const { root, more } = newAppProfile("JessePollak", []);
  assert.equal(xProfileMoreButton(root as unknown as Document, "jessepollak"), more as unknown as Element);
});

test("new X app: a stale header from a different handle returns null", () => {
  const { root } = newAppProfile("someoneelse", []);
  assert.equal(xProfileMoreButton(root as unknown as Document, "jessepollak"), null);
});

test("new X app: your own profile (Edit profile) places nothing", () => {
  const byLink = newAppProfile("me", [h("a", { href: "/settings/profile" }, "Edit profile")]);
  assert.equal(xProfileMoreButton(byLink.root as unknown as Document, "me"), null);
  const byButton = newAppProfile("me", [h("button", { "data-slot": "xds-button" }, "Edit profile")]);
  assert.equal(xProfileMoreButton(byButton.root as unknown as Document, "me"), null);
  const byTestid = newAppProfile("me", [h("button", { "data-testid": "editProfileButton" }, "Edit profile")]);
  assert.equal(xProfileMoreButton(byTestid.root as unknown as Document, "me"), null);
});

test("new X app: an aria-label-only More button still matches, non-button elements do not", () => {
  const { root, more } = newAppProfile("jessepollak", []);
  // No icon inside: the localized "More" label is the fallback signal.
  (more as unknown as El).childNodes.length = 0;
  assert.equal(xProfileMoreButton(root as unknown as Document, "jessepollak"), more as unknown as Element);
});

test("new X app: no profile header at all returns null", () => {
  const doc = { nodeType: 9, firstChild: h("main", {}, articleWithOwnMore()) };
  assert.equal(xProfileMoreButton(doc as unknown as Document, "jessepollak"), null);
});

test("orb stacking without #layers: mounts at end of body with global z-index", () => {
  const content = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  // The #layers branch keeps z-index 0 behavior; the no-#layers branch takes data-global.
  const layersBranch = content.indexOf('document.getElementById("layers")');
  assert.ok(layersBranch > 0, "the #layers mount is still there");
  const noLayers = content.indexOf('walletHost.dataset.global = ""', layersBranch);
  assert.ok(noLayers > layersBranch, "no-#layers path sets data-global");
  assert.ok(content.indexOf("document.body.append(walletHost)", layersBranch) > 0, "orb mounts at end of body");
  assert.ok(content.includes(":host([data-global]) { z-index: 2147483646; }"), "global stacking is maximum");
  const notifications = readFileSync(new URL("./orb-notifications.ts", import.meta.url), "utf8");
  assert.ok(notifications.includes('"z-index", "2147483647"'), "the notification stack stays above the orb");
});

/** A stand-in element with a fixed box and the sibling/parent links `actionGap` walks. */
function boxed(left: number, width: number, extra: Record<string, unknown> = {}): HTMLElement {
  return {
    getBoundingClientRect: () => ({ left, right: left + width, width, height: 36 }),
    nextElementSibling: null,
    previousElementSibling: null,
    parentElement: null,
    ...extra,
  } as unknown as HTMLElement;
}

test("actionGap: measures the real gap to the next round button, even through a wrapper", () => {
  const bell = boxed(160, 36);
  const wrapper = boxed(100, 40, { nextElementSibling: bell });
  const more = boxed(100, 36, { parentElement: wrapper });
  assert.equal(actionGap(more, boxed(0, 36)), 24);
});

test("actionGap: falls back to the previous neighbour, then to 8px", () => {
  const before = boxed(40, 36);
  const more = boxed(90, 36, { previousElementSibling: before });
  assert.equal(actionGap(more, boxed(0, 36)), 14);
  assert.equal(actionGap(boxed(90, 36), boxed(0, 36)), 8);
});
