import { ORB_TOKEN_ICON_DATA_URIS } from "./orb-token-icons.gen.ts";
import { pageSurfaceColor, parseCssColor } from "./x-site.ts";
import { xProfileHandleFromPath, X_PROFILE_FETCH_MESSAGE, type XProfileFetchResult, type XProfilePayload } from "./x-profile-shared.ts";

/**
 * The Fazer X profile integration: two small surfaces injected into x.com profiles, each inside its
 * own closed shadow root so X's styles and scripts can never reach in.
 *
 *   Zone A - the address bar: a compact pill directly below the profile's @handle row (above the
 *            bio). Linked users show their Fazer wallet addresses with one-click copy; everyone
 *            else gets a muted "Not a Fazer user yet" pill.
 *   Zone B - the sidebar card: "Pending on Fazer" above the sidebar modules, listing the payments
 *            waiting for that handle, a count badge, lock hints - or the muted empty/private pill.
 *
 * Anti-spike contract: place() runs on X's mutation stream, but per cycle it only reads the path
 * and checks two anchors; data is fetched once per handle per TTL through the worker's shared cache,
 * tab switches on the same profile never re-ask, and failures render nothing rather than retrying.
 */

export interface XProfileWidgetDeps {
  /** Asks the worker for one handle's payload; null when the extension context is gone. */
  sendRequest: (handle: string) => Promise<XProfileFetchResult | null>;
}

const ZONE_A_ATTR = "data-fazer-x-address";
const ZONE_B_ATTR = "data-fazer-x-pending";

const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>, ...children: SVGElement[]): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

const FAZER_MARK_PATH =
  "M205.802 836.233 L438.256 620.612 L659.488 574.923 L478.334 550.876 L476.731 548.471 L699.566 522.02 L824.611 418.618 L459.097 475.529 L353.29 615.803 L274.737 711.189 L288.363 683.134 L338.06 598.97 L404.59 493.965 L451.883 425.03 L804.571 349.683 L921.6 256.701 L402.186 272.733 L133.661 194.179 L102.4 187.767 L301.188 366.516 L499.977 345.675 L548.872 343.27 L322.831 406.594Z";

/** The X letterform, drawn as a simple geometric hint of the host platform, not its artwork. */
function xMarkIcon(size: number): SVGSVGElement {
  return svgEl(
    "svg",
    { viewBox: "0 0 24 24", width: String(size), height: String(size), fill: "currentColor", "aria-hidden": "true" },
    svgEl("path", {
      d: "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z",
    }),
  );
}

function lockIcon(size: number): SVGSVGElement {
  return svgEl(
    "svg",
    { viewBox: "0 0 24 24", width: String(size), height: String(size), fill: "none", "aria-hidden": "true" },
    svgEl("path", {
      d: "M7 10V8a5 5 0 0 1 10 0v2h1a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h1zm2 0h6V8a3 3 0 1 0-6 0v2z",
      fill: "currentColor",
    }),
  );
}

function copyIcon(size: number): SVGSVGElement {
  return svgEl(
    "svg",
    { viewBox: "0 0 24 24", width: String(size), height: String(size), fill: "none", "aria-hidden": "true" },
    svgEl("path", {
      d: "M8 8V6a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2v2a2 2 0 0 1-2 2H5a2 2 0 0 1 2-2h3zm2-2v9h9V6h-9zM5 10v9h10v-2h-7a2 2 0 0 1-2-2v-5H5z",
      fill: "currentColor",
    }),
  );
}

/** 0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4 -> 0x2dF9...7FF4 */
export function truncateAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}...${address.slice(-4)}` : address;
}

/** The orb icon set keys plain tickers (AAPL); the endpoint answers API tickers (AAPLc). */
export function tokenIconDataUri(symbol: string): string | null {
  const upper = symbol.toUpperCase();
  if (ORB_TOKEN_ICON_DATA_URIS[upper]) return ORB_TOKEN_ICON_DATA_URIS[upper];
  if (upper.endsWith("C") && upper.length > 1) {
    const stripped = upper.slice(0, -1);
    if (ORB_TOKEN_ICON_DATA_URIS[stripped]) return ORB_TOKEN_ICON_DATA_URIS[stripped];
  }
  return null;
}

interface WidgetTheme {
  dark: boolean;
  card: string;
  border: string;
  ink: string;
  muted: string;
  accent: string;
  signature: string;
}

/** Reads X's live theme off the page (light, dim, lights-out) the same way the Pay button does. */
export function sampleWidgetTheme(doc: Document, styles: (el: Element) => CSSStyleDeclaration): WidgetTheme {
  const surfaceRaw = pageSurfaceColor(doc, styles);
  const surface = parseCssColor(surfaceRaw);
  const dark = surface && surface.a > 0 ? (0.2126 * surface.r + 0.7152 * surface.g + 0.0722 * surface.b) / 255 < 0.5 : true;
  const mixc = (base: { r: number; g: number; b: number }, toward: { r: number; g: number; b: number }, amount: number) =>
    `rgb(${Math.round(base.r + (toward.r - base.r) * amount)}, ${Math.round(base.g + (toward.g - base.g) * amount)}, ${Math.round(base.b + (toward.b - base.b) * amount)})`;
  const base = surface && surface.a > 0 ? surface : dark ? { r: 0, g: 0, b: 0, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  const card = dark ? mixc(base, { r: 255, g: 255, b: 255 }, 0.07) : mixc(base, { r: 15, g: 20, b: 25 }, 0.035);
  const ink = dark ? "rgb(231, 233, 234)" : "rgb(15, 20, 25)";
  const muted = dark ? "rgb(113, 118, 123)" : "rgb(83, 100, 113)";
  const border = dark ? "rgba(255, 255, 255, 0.09)" : "rgba(15, 20, 25, 0.09)";
  const accent = "rgb(29, 155, 240)";
  const signature = [surfaceRaw, card, ink].join("|");
  return { dark, card, border, ink, muted, accent, signature };
}

/** The profile's name block (display name + @handle rows), proven to be this handle's. */
export function findProfileNameBlock(doc: Document, handle: string): HTMLElement | null {
  const at = `@${handle.toLowerCase()}`;
  const testid = doc.querySelector<HTMLElement>('[data-testid="primaryColumn"] [data-testid="UserName"]');
  const matches = (el: HTMLElement) =>
    Array.from(el.querySelectorAll("span")).some((span) => span.textContent?.trim().toLowerCase() === at);
  if (testid && matches(testid)) return testid;
  // The new X app drops testids: the leaf span reading exactly @handle inside the block with the h1.
  const main = doc.querySelector("main");
  if (!main) return null;
  for (const span of Array.from(main.querySelectorAll("span"))) {
    if (span.children.length > 0) continue;
    if (span.textContent?.trim().toLowerCase() !== at) continue;
    if (span.closest("article")) continue;
    let block: HTMLElement | null = span.parentElement;
    let hops = 0;
    while (block && hops < 4) {
      if (block.querySelector("h1")) break;
      const next: HTMLElement | null = block.parentElement;
      if (!next || next.tagName === "MAIN") break;
      block = next;
      hops += 1;
    }
    if (block) return block;
  }
  return null;
}

/** The sidebar module headings X uses, in priority order: the card our Zone B sits directly above. */
const SIDEBAR_HEADINGS = [/^live on x$/i, /^what’s happening$/i, /^what's happening$/i, /^you might like$/i];

/** An element's own rounded-card radius, 0 when square; X sidebar modules round at 16px. */
function cornerRadius(el: Element, styles: (el: Element) => CSSStyleDeclaration): number {
  const radius = parseFloat(styles(el).borderTopLeftRadius);
  return Number.isFinite(radius) ? radius : 0;
}

/** The leaf span/h2/h3 carrying a sidebar module heading inside `scope`, in priority order. */
function findModuleHeading(scope: Element | Document): Element | null {
  const candidates = Array.from(scope.querySelectorAll("span, h2, h3"));
  for (const pattern of SIDEBAR_HEADINGS) {
    for (const el of candidates) {
      const text = el.textContent?.trim() ?? "";
      if (text.length > 40) continue;
      if (pattern.test(text)) return el;
    }
  }
  return null;
}

/**
 * The right-hand sidebar column on either X web app: the old one's `[data-testid="sidebarColumn"]`,
 * the new one's semantic `<aside>` that sits outside `<main>` on the right half of the viewport.
 */
export function findSidebarColumn(doc: Document): HTMLElement | null {
  const testid = doc.querySelector<HTMLElement>('[data-testid="sidebarColumn"]');
  if (testid) return testid;
  const viewWidth = doc.documentElement?.clientWidth ?? 0;
  let best: { aside: HTMLElement; score: number } | null = null;
  for (const aside of Array.from(doc.querySelectorAll<HTMLElement>("aside"))) {
    if (aside.closest("main")) continue;
    const rect = aside.getBoundingClientRect();
    if (rect.width < 200 || rect.width > 560) continue;
    if (viewWidth > 0 && rect.left < viewWidth * 0.45) continue;
    // Score the evidence: sitting next to <main> is how X nests the sidebar, the search input or
    // a module heading only live in the right column - this keeps the left navigation rail from
    // ever winning on wide screens where it can drift past the viewport midpoint.
    let score = 0;
    if (aside.parentElement?.querySelector("main")) score += 2;
    if (aside.querySelector("input") || findModuleHeading(aside) !== null) score += 2;
    if (!best || score > best.score) best = { aside, score };
  }
  return best?.aside ?? null;
}

export interface SidebarAnchor {
  /** The element our host inserts into. */
  parent: HTMLElement;
  /** The sibling our host inserts before. */
  before: HTMLElement | null;
  /** True when anchored precisely above a module card; false for the looser fallback positions. */
  precise: boolean;
}

/**
 * The topmost sidebar module card, found geometrically: a wide, tall, mildly rounded block.
 * Cards round at 16-20px while search inputs and buttons are pills (huge radius) and rows are
 * square, so the radius band plus the size floor singles out modules in either X app. Heading
 * names and load order never matter - Zone B belongs at the top of the stack, above whichever
 * module X puts first ("Live on X" when it exists).
 */
function firstModuleCard(column: HTMLElement, styles: (el: Element) => CSSStyleDeclaration): HTMLElement | null {
  const colWidth = column.getBoundingClientRect().width;
  if (colWidth <= 0) return null;
  let best: { el: HTMLElement; top: number } | null = null;
  for (const el of Array.from(column.querySelectorAll<HTMLElement>("div, section")) ) {
    const rect = el.getBoundingClientRect();
    if (rect.width < colWidth * 0.55 || rect.height < 80) continue;
    const radius = cornerRadius(el, styles);
    if (radius < 8 || radius > 48) continue;
    if (!best || rect.top < best.top) best = { el, top: rect.top };
  }
  return best?.el ?? null;
}

/**
 * Where Zone B goes inside the sidebar: directly above the topmost module card when one is on
 * screen; otherwise just below the search input's block; otherwise the top of the column. Null
 * when there is no sidebar on screen at all - X lazy-loads it, so callers keep re-checking on
 * the mutation stream.
 */
export function findSidebarAnchor(doc: Document, styles: (el: Element) => CSSStyleDeclaration): SidebarAnchor | null {
  const column = findSidebarColumn(doc);
  if (!column) return null;

  const card = firstModuleCard(column, styles);
  if (card && card.parentElement) return { parent: card.parentElement as HTMLElement, before: card, precise: true };

  // Below the search box: climb from the input while the parent still wraps the search area.
  const input = column.querySelector<HTMLElement>('[data-testid="SearchBox_Search_Input"]') ?? column.querySelector<HTMLElement>("input");
  if (input) {
    let block: HTMLElement | null = input.parentElement;
    while (block && block.parentElement && block.parentElement !== column && block.parentElement.querySelectorAll("input").length > 0) {
      block = block.parentElement;
    }
    if (block && column.contains(block) && block.nextElementSibling instanceof HTMLElement && block.parentElement) {
      return { parent: block.parentElement as HTMLElement, before: block.nextElementSibling as HTMLElement, precise: false };
    }
  }

  const first = column.firstElementChild;
  if (first instanceof HTMLElement) return { parent: column, before: first, precise: false };
  return { parent: column, before: null, precise: false };
}

const SHARED_FONT = `font-family: TwitterChirp, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;`;

function zoneAStyle(theme: WidgetTheme): string {
  return `
:host { all: initial; display: block; margin: 4px 0 2px; }
* { box-sizing: border-box; margin: 0; padding: 0; }
.bar {
  display: flex; flex-direction: column; gap: 2px; max-width: 340px; border-radius: 16px;
  border: 1px solid ${theme.border}; background: ${theme.card}; padding: 6px 10px; ${SHARED_FONT}
}
.row { display: flex; align-items: center; gap: 6px; min-height: 22px; }
.chain { font-size: 11.5px; font-weight: 500; color: ${theme.muted}; letter-spacing: 0.01em; flex: 0 0 auto; }
.addr { font-size: 12.5px; font-weight: 600; color: ${theme.ink}; font-variant-numeric: tabular-nums; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.copy {
  display: grid; place-items: center; width: 22px; height: 22px; border: 0; border-radius: 9999px; flex: 0 0 auto;
  background: transparent; color: ${theme.muted}; cursor: pointer; transition: background-color 140ms, color 140ms;
}
.copy:hover { background: ${theme.dark ? "rgba(255,255,255,0.08)" : "rgba(15,20,25,0.06)"}; color: ${theme.ink}; }
.copy.copied { color: rgb(0, 186, 124); }
.mark { margin-left: auto; display: grid; place-items: center; width: 20px; height: 20px; color: #4d4dff; flex: 0 0 auto; }
.mark svg { width: 13px; height: 13px; }
.muted-pill {
  display: inline-flex; align-items: center; gap: 8px; max-width: 340px; border-radius: 9999px;
  border: 1px solid ${theme.border}; background: ${theme.card}; padding: 5px 12px; ${SHARED_FONT}
}
.muted-text { font-size: 12.5px; font-weight: 500; color: ${theme.muted}; white-space: nowrap; }
@media print { :host { display: none; } }
`;
}

function zoneBStyle(theme: WidgetTheme): string {
  return `
:host { all: initial; display: block; margin: 0 0 12px; }
* { box-sizing: border-box; margin: 0; padding: 0; }
.card {
  display: flex; flex-direction: column; border-radius: 16px; border: 1px solid ${theme.border};
  background: ${theme.card}; overflow: hidden; ${SHARED_FONT}
}
.head { display: flex; align-items: center; gap: 8px; padding: 10px 14px 8px; }
.xicon { display: grid; place-items: center; width: 18px; height: 18px; color: ${theme.ink}; flex: 0 0 auto; }
.title { font-size: 14px; font-weight: 800; color: ${theme.ink}; letter-spacing: -0.01em; flex: 0 1 auto; }
.badge {
  margin-left: auto; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 9999px; display: grid; place-items: center;
  background: ${theme.accent}; color: #fff; font-size: 11.5px; font-weight: 800; font-variant-numeric: tabular-nums; flex: 0 0 auto;
}
.list { display: flex; flex-direction: column; max-height: 220px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: ${theme.dark ? "rgba(255,255,255,0.2)" : "rgba(15,20,25,0.2)"} transparent; padding: 2px 0 6px; }
.item { display: flex; align-items: center; gap: 10px; padding: 6px 14px; }
.icon { width: 26px; height: 26px; border-radius: 9999px; flex: 0 0 auto; overflow: hidden; display: grid; place-items: center; background: ${theme.dark ? "rgba(255,255,255,0.06)" : "rgba(15,20,25,0.05)"}; }
.icon img { width: 100%; height: 100%; object-fit: cover; display: block; }
.usdc { width: 100%; height: 100%; display: grid; place-items: center; font-size: 12px; font-weight: 800; color: #fff; background: #2775ca; border-radius: 9999px; }
.meta { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
.amount { font-size: 13.5px; font-weight: 700; color: ${theme.ink}; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.name { font-size: 11.5px; font-weight: 500; color: ${theme.muted}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lock { display: grid; place-items: center; width: 16px; height: 16px; color: ${theme.muted}; flex: 0 0 auto; }
.pill { display: flex; align-items: center; gap: 8px; padding: 8px 14px 12px; }
.pill-text { font-size: 12.5px; font-weight: 500; color: ${theme.muted}; }
@media print { :host { display: none; } }
`;
}

/**
 * The Zone B placement decision, pure for tests: what the host needs given whether it is mounted,
 * whether it already sits at the precise module anchor, and where the sidebar wants it now. Data
 * flow never enters this - re-anchoring after an X re-render costs zero requests by construction.
 */
export type ZoneBPlacement = "skip" | "remove" | "insert";

export function zoneBPlacementAction(hostConnected: boolean, wasPrecise: boolean, anchor: SidebarAnchor | null): ZoneBPlacement {
  if (!anchor) return "remove";
  if (hostConnected && wasPrecise) return "skip";
  return "insert";
}

export function createXProfileWidget(deps: XProfileWidgetDeps): { place(): void; teardown(): void } {
  const zoneAHost = document.createElement("div");
  zoneAHost.setAttribute(ZONE_A_ATTR, "");
  const zoneARoot = zoneAHost.attachShadow({ mode: "closed" });
  const zoneBHost = document.createElement("div");
  zoneBHost.setAttribute(ZONE_B_ATTR, "");
  // X's sidebar is a flex column in both apps: never let the host compress or shrink-wrap.
  zoneBHost.style.cssText = "display: block; width: 100%; flex-shrink: 0; align-self: stretch;";
  const zoneBRoot = zoneBHost.attachShadow({ mode: "closed" });

  let handle: string | null = null;
  let data: XProfilePayload | null = null;
  let failed = false;
  let asking = false;
  let renderSig = "";
  let zoneBPrecise = false;

  async function ensureData(next: string): Promise<void> {
    if (asking || data || failed) return;
    asking = true;
    try {
      const result = await deps.sendRequest(next);
      // A navigation while the answer was in flight must never paint the previous profile's data.
      if (handle !== next) return;
      if (result?.ok && result.payload) data = result.payload;
      else failed = true;
    } catch {
      if (handle === next) failed = true;
    } finally {
      asking = false;
    }
    if (handle === next) place();
  }

  async function copyText(text: string, button: HTMLButtonElement): Promise<void> {
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
        zoneAHost.append(area);
        area.select();
        copied = document.execCommand("copy");
        area.remove();
      } catch {
        copied = false;
      }
    }
    if (!copied) return;
    button.classList.add("copied");
    button.setAttribute("aria-label", "Copied");
    setTimeout(() => {
      button.classList.remove("copied");
      button.setAttribute("aria-label", "Copy address");
    }, 1200);
  }

  function fazerMark(size: number): SVGSVGElement {
    return svgEl(
      "svg",
      { viewBox: "96 180 832 664", width: String(size), height: String(size), fill: "currentColor", "aria-hidden": "true" },
      svgEl("path", { d: FAZER_MARK_PATH }),
    );
  }

  function renderZoneA(theme: WidgetTheme): void {
    zoneARoot.textContent = "";
    const style = document.createElement("style");
    style.textContent = zoneAStyle(theme);
    zoneARoot.append(style);
    if (!data) return;
    if (!data.connected) {
      const pill = document.createElement("div");
      pill.className = "muted-pill";
      const mark = document.createElement("span");
      mark.className = "mark";
      mark.style.marginLeft = "0";
      mark.append(fazerMark(13));
      pill.append(mark);
      const text = document.createElement("span");
      text.className = "muted-text";
      text.textContent = "Not a Fazer user yet";
      pill.append(text);
      zoneARoot.append(pill);
      return;
    }
    const rows: { chain: string; address: string }[] = [];
    if (data.addresses.baseMainnet) rows.push({ chain: "Base Mainnet", address: data.addresses.baseMainnet });
    if (data.addresses.arcTestnet) rows.push({ chain: "Arc Testnet", address: data.addresses.arcTestnet });
    if (rows.length === 0) return;
    const bar = document.createElement("div");
    bar.className = "bar";
    rows.forEach((row, index) => {
      const line = document.createElement("div");
      line.className = "row";
      const chain = document.createElement("span");
      chain.className = "chain";
      chain.textContent = row.chain;
      const addr = document.createElement("span");
      addr.className = "addr";
      addr.textContent = truncateAddress(row.address);
      addr.title = row.address;
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "copy";
      copy.setAttribute("aria-label", "Copy address");
      copy.append(copyIcon(13));
      copy.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void copyText(row.address, copy);
      });
      line.append(chain, addr, copy);
      if (index === rows.length - 1) {
        const mark = document.createElement("span");
        mark.className = "mark";
        mark.append(fazerMark(13));
        line.append(mark);
      }
      bar.append(line);
    });
    zoneARoot.append(bar);
  }

  function renderZoneB(theme: WidgetTheme): void {
    zoneBRoot.textContent = "";
    const style = document.createElement("style");
    style.textContent = zoneBStyle(theme);
    zoneBRoot.append(style);
    if (!data) return;
    const card = document.createElement("div");
    card.className = "card";
    const head = document.createElement("div");
    head.className = "head";
    const xicon = document.createElement("span");
    xicon.className = "xicon";
    xicon.append(xMarkIcon(13));
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = "Pending on Fazer";
    head.append(xicon, title);
    if (!data.isPrivate && data.pendingCount > 0) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = String(data.pendingCount);
      head.append(badge);
    }
    card.append(head);

    if (data.isPrivate) {
      const pill = document.createElement("div");
      pill.className = "pill";
      const text = document.createElement("span");
      text.className = "pill-text";
      text.textContent = "Pending funds hidden by user";
      pill.append(text);
      card.append(pill);
    } else if (data.pendingCount === 0 || data.pendingItems.length === 0) {
      const pill = document.createElement("div");
      pill.className = "pill";
      const text = document.createElement("span");
      text.className = "pill-text";
      text.textContent = "No payments waiting";
      pill.append(text);
      card.append(pill);
    } else {
      const list = document.createElement("div");
      list.className = "list";
      for (const item of data.pendingItems) {
        const row = document.createElement("div");
        row.className = "item";
        const icon = document.createElement("span");
        icon.className = "icon";
        const uri = tokenIconDataUri(item.symbol);
        if (uri) {
          const img = document.createElement("img");
          img.src = uri;
          img.alt = "";
          img.width = 26;
          img.height = 26;
          icon.append(img);
        } else {
          const fallback = document.createElement("span");
          fallback.className = "usdc";
          fallback.textContent = "$";
          icon.append(fallback);
        }
        const meta = document.createElement("span");
        meta.className = "meta";
        const amount = document.createElement("span");
        amount.className = "amount";
        amount.textContent = `${item.amount} ${item.symbol}`;
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = item.name;
        meta.append(amount, name);
        row.append(icon, meta);
        if (item.isPasswordLocked) {
          const lock = document.createElement("span");
          lock.className = "lock";
          lock.title = "Password locked";
          lock.append(lockIcon(11));
          row.append(lock);
        }
        list.append(row);
      }
      card.append(list);
    }
    zoneBRoot.append(card);
  }

  function render(): void {
    if (!data) return;
    const theme = sampleWidgetTheme(document, getComputedStyle);
    const sig = [theme.signature, data.connected, data.isPrivate, data.pendingCount, data.pendingItems.length, data.addresses.baseMainnet, data.addresses.arcTestnet].join("|");
    if (sig === renderSig) return;
    renderSig = sig;
    renderZoneA(theme);
    renderZoneB(theme);
  }

  function anchorZones(): void {
    if (!handle) return;
    const nameBlock = findProfileNameBlock(document, handle);
    if (nameBlock && data) {
      if (zoneAHost.previousElementSibling !== nameBlock) nameBlock.after(zoneAHost);
    } else {
      zoneAHost.remove();
    }
    if (!data) {
      zoneBHost.remove();
      zoneBPrecise = false;
      return;
    }
    // When React wipes the sidebar our host disconnects and lands back here; a fallback-placed
    // host keeps looking for the precise module anchor as the lazy sidebar content loads in.
    // Locked-in fast path: skip re-measuring only while the host is still the first element of
    // its stack. X renders its sidebar modules in one atomic pass, but if anything ever lands
    // above us (a late module, an upsell) we fall through and re-anchor at the true top.
    if (zoneBHost.isConnected && zoneBPrecise && !zoneBHost.previousElementSibling) return;
    const sidebar = findSidebarAnchor(document, getComputedStyle);
    const action = zoneBPlacementAction(zoneBHost.isConnected, zoneBPrecise, sidebar);
    if (action === "skip") return;
    if (action === "remove" || !sidebar) {
      zoneBHost.remove();
      zoneBPrecise = false;
      return;
    }
    const wellPlaced =
      zoneBHost.parentElement === sidebar.parent &&
      (sidebar.before === null ? zoneBHost.nextElementSibling !== null : zoneBHost.nextElementSibling === sidebar.before);
    if (wellPlaced && sidebar.precise) {
      zoneBPrecise = true;
      return;
    }
    if (wellPlaced && !sidebar.precise && zoneBHost.isConnected) return;
    if (sidebar.before) sidebar.parent.insertBefore(zoneBHost, sidebar.before);
    else sidebar.parent.insertBefore(zoneBHost, sidebar.parent.firstElementChild);
    zoneBPrecise = sidebar.precise;
  }

  function place(): void {
    const current = xProfileHandleFromPath(location.pathname);
    if (!current) {
      if (handle !== null) {
        handle = null;
        data = null;
        failed = false;
        renderSig = "";
        zoneBPrecise = false;
      }
      zoneAHost.remove();
      zoneBHost.remove();
      return;
    }
    if (current !== handle) {
      handle = current;
      data = null;
      failed = false;
      renderSig = "";
      zoneBPrecise = false;
      zoneAHost.remove();
      zoneBHost.remove();
      void ensureData(current);
      return;
    }
    // Same profile across tab switches: no re-asking, only re-anchoring and theme follow.
    render();
    anchorZones();
    if (!data && !failed && !asking) void ensureData(current);
  }

  return {
    place,
    teardown() {
      zoneAHost.remove();
      zoneBHost.remove();
      handle = null;
      data = null;
    },
  };
}

/** The worker message shape the content script sends for one handle. */
export function xProfileFetchMessage(handle: string): { type: typeof X_PROFILE_FETCH_MESSAGE; handle: string } {
  return { type: X_PROFILE_FETCH_MESSAGE, handle };
}
