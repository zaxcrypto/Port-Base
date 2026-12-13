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

/** The official @base and @arc X profile artwork, embedded so the widget never depends on a network asset. */
/** The official rounded-edge cobalt Fazer tile, same asset as the boot screen, embedded. */
export const FAZER_ICON_URI = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiIHZpZXdCb3g9IjAgMCAxMDI0IDEwMjQiPjx0aXRsZT5GYXplciBkaW1lbnNpb25hbCB3aGl0ZS1zaWx2ZXIgYmxhZGUgRiBvbiB0aGUgRWxlY3RyaWMgQ29iYWx0IGFwcGxpY2F0aW9uIHRpbGUuPC90aXRsZT48cGF0aCBmaWxsPSIjMDAwMEZGIiBkPSJNMCAwSDEwMjRWMTAyNEgwWiIvPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBpZD0iZy1jb3JlIiB4MT0iMCUiIHkxPSIwJSIgeDI9IjEwMCUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRkZGRkZGIi8+PHN0b3Agb2Zmc2V0PSIzMy4zMzMlIiBzdG9wLWNvbG9yPSIjRUVGMkZGIi8+PHN0b3Agb2Zmc2V0PSI2Ni42NjclIiBzdG9wLWNvbG9yPSIjQzhENUZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjNzI4OUM0Ii8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRUb3AiIHgxPSIwJSIgeTE9IjAlIiB4Mj0iNTUlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0ZGRkZGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRkZGRkZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjRUZGNEZGIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRVbmRlciIgeDE9IjE1JSIgeTE9IjAlIiB4Mj0iODUlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0Q5RTNGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRjJGNkZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjRDFEQUVEIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRUb3BGcm9udCIgeDE9IjIwJSIgeTE9IjAlIiB4Mj0iODAlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0ZGRkZGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRTlFRUZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjQjRDM0VBIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRTcGluZSIgeDE9IjAlIiB5MT0iMCUiIHgyPSIxMDAlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0ZGRkZGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRjNGN0ZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjQzZENEYxIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRNaWQiIHgxPSIwJSIgeTE9IjAlIiB4Mj0iNzAlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0ZGRkZGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRkZGRkZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjRTZFQUZGIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRGb290IiB4MT0iMCUiIHkxPSIwJSIgeDI9IjgwJSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiNFM0VDRkYiLz48c3RvcCBvZmZzZXQ9IjUwJSIgc3RvcC1jb2xvcj0iI0VERjJGRiIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iI0M4RDVFRiIvPjwvbGluZWFyR3JhZGllbnQ+PGxpbmVhckdyYWRpZW50IGlkPSJnLWZhY2V0Qm90dG9tIiB4MT0iMCUiIHkxPSIwJSIgeDI9IjEwMCUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRjRGN0ZGIi8+PHN0b3Agb2Zmc2V0PSI1MCUiIHN0b3AtY29sb3I9IiNEQ0U2RkYiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiM5Q0FFREIiLz48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48cGF0aCBmaWxsPSJ1cmwoI2ctY29yZSkiIGQ9Ik0yODIuMzUxIDc1NS4xNzUgTDQ1Ni42OTIgNTkzLjQ1OSBMNjIyLjYxNiA1NTkuMTkyIEw0ODYuNzUxIDU0MS4xNTcgTDQ4NS41NDggNTM5LjM1MyBMNjUyLjY3NSA1MTkuNTE1IEw3NDYuNDU4IDQ0MS45NjMgTDQ3Mi4zMjMgNDg0LjY0NyBMMzkyLjk2OCA1ODkuODUyIEwzMzQuMDUyIDY2MS4zOTIgTDM0NC4yNzIgNjQwLjM1MSBMMzgxLjU0NSA1NzcuMjI3IEw0MzEuNDQzIDQ5OC40NzQgTDQ2Ni45MTIgNDQ2Ljc3MyBMNzMxLjQyOSAzOTAuMjYyIEw4MTkuMiAzMjAuNTI2IEw0MjkuNjM5IDMzMi41NSBMMjI4LjI0NiAyNzMuNjM0IEwyMDQuOCAyNjguODI1IEwzNTMuODkxIDQwMi44ODcgTDUwMi45ODIgMzg3LjI1NiBMNTM5LjY1NCAzODUuNDUzIEwzNzAuMTIzIDQzMi45NDZaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldFRvcCkiIGQ9Ik00MjkuNjM5IDMzMi41NSBMMzExLjY2MyAyOTguMDM3IEwyMTguMDUyIDI3MS41NDMgTDIwNi45ODcgMjY5LjI3NCBMMjQ5Ljg4OCAyOTQuNjc2IEwzMzEuMDQ3IDM0NC41NzMgTDQzMy4yNDYgMzc1LjgzNCBMNTU5LjQ5MyAzNjkuODIyIEw2ODUuNzM5IDM1NC4xOTIgTDc5NS4xNTMgMzM3Ljk2IEw4MTcuNTg0IDMyMC41NzZaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldFVuZGVyKSIgZD0iTTM1My4xNzIgNDAyLjI0IEw0MTcuMSAzOTYuMjYgTDUwMi45ODIgMzg3LjI1NiBMNTI0LjgzNyAzODYuMTgyIEw1MzkuMDUzIDM4NC44NTIgTDQzNS4wNSAzNzQuNjMyIEwzMzcuNjU5IDM0OC4xOCBMMjczLjkzNSAzMDguNTAzIEwyMDYuNiAyNzAuNDQ0WiAiLz48cGF0aCBmaWxsPSJ1cmwoI2ctZmFjZXRUb3BGcm9udCkiIGQ9Ik03MzEuNDI5IDM5MC4yNjIgTDc5NS4xNTMgMzM3Ljk2IEw1NTkuNDkzIDM3MC40MjMgTDYzMC40MzEgMzkxLjQ2NSBMNTEwLjE5NiA0MTYuMTEzIEw0NjYuOTEyIDQ0Ni43NzNaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldFNwaW5lKSIgZD0iTTMzNC4wNTIgNjYxLjM5MiBMMzQ0LjI3MiA2NDAuMzUxIEwzODEuNTQ1IDU3Ny4yMjcgTDQzMS40NDMgNDk4LjQ3NCBMNDU1LjQ0NyA0NjMuNDg0IEw0NjYuOTEyIDQ0NS41NyBMMzc0LjEyNiA0MzEuODI0IEwzNzAuMTIzIDQzMi45NDYgTDMxMy40NyA2NDAuOTMzIEwyOTMuNzc0IDczNy4xNCBMMzM0LjA1MiA2NjEuOTkzIEwzMzUuNDMgNjU5LjcxOVogIi8+PHBhdGggZmlsbD0idXJsKCNnLWZhY2V0TWlkKSIgZD0iTTQ4NS41NDggNTM5LjM1MyBMNDkwLjUyOCA1MzguNzYyIEw1NzAuOTE1IDUxOS41MTUgTDY1MS40NzIgNTAxLjQ3OSBMNzAyLjU3MiA0NzAuMjE4IEw3NDYuNDU4IDQ0MS45NjMgTDQ3Mi4zMjMgNDg0LjY0NyBMNDgxLjM0IDUyMS4zMTggTDQ4NS41NDggNTM5Ljk1NSBMNDg1Ljg5NCA1MzkuODcyWiAiLz48cGF0aCBmaWxsPSJ1cmwoI2ctZmFjZXRGb290KSIgZD0iTTI4NS45NjYgNzUxLjgyMiBMNDE2LjQxMyA2MDYuNjg1IEw0ODEuMzQgNTE4LjkxNCBMNDcyLjMyMyA0ODQuNjQ3IEwzOTIuOTY4IDU4OS44NTIgTDMzNC4wNTIgNjYxLjM5MiBMMzM1LjIzMSA2NTguOTY2IEwzMzIuODUgNjYxLjk5MyBMMjgzLjU0NiA3NTQuMDY3WiAiLz48cGF0aCBmaWxsPSJ1cmwoI2ctZmFjZXRCb3R0b20pIiBkPSJNNDg2Ljc1MSA1NDEuMTU3IEw0ODUuNTQ4IDUzOS4zNTMgTDQ1Ny4yOTMgNTUxLjk3OCBMNDI5LjYzOSA1ODYuODQ2IEwzMjkuMjQzIDY3MS42MTIgTDI4Mi41NzEgNzU0LjM3MSBMNDU2LjA5MSA1OTMuNDU5IEw2MjIuNjE2IDU1OS4xOTJaICIvPjwvc3ZnPgo=";

export const BASE_CHAIN_ICON_URI = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBAUEBAYFBQUGBgYHCQ4JCQgICRINDQoOFRIWFhUSFBQXGiEcFxgfGRQUHScdHyIjJSUlFhwpLCgkKyEkJST/2wBDAQYGBgkICREJCREkGBQYJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCT/wAARCABgAGADASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAcIAv/EACoQAAECAwcDBQEBAAAAAAAAAAABBQIDBAYHCBg2VXUREtIhkqOzw1FB/8QAGQEBAAIDAAAAAAAAAAAAAAAAAAMFBgcI/8QAKREAAgEBBAoDAQAAAAAAAAAAAAEDAgQFBlERFBYhMzVTYXHRkaGxwf/aAAwDAQACEQMRAD8A1SAAAAAAAAAAAAAAAAAAAACOX6X5uF1rk3NjU10lXUVUiKomTKqKLshh7lhRESFUVV6ovr1/hLs4Fr9iYfbO8zrGBrZm4z9YyCG58M4Zu203bFNPEqqqk9L35vuV001dNbSZec4Fr9iYfbO8xnAtfsTD7Z3mQYF9shdHQX37ItYkzLznAtfsTD7Z3mM4Fr9iYfbO8yDAbIXR0F9+xrEmZec4Fr9iYfbO8yoXF36OF6To4tTq10lJUU0hKmXMpYou2KHuSFUVIlVUXqqevX+mNi84QNdvHFr90sosTYZu2zXbLNDEqaqVuel5ruSwzV1VpNmtAAaXLEAAAybjA1szcZ+sZBC94wNbM3GfrGQQ6FwhyiDw/wBZU2jiMAAyQhAAABecIGu3ji1+6WQYvOEDXbxxa/dLMbxfyifx/UTWfiI1oADnotgAADJuMDWzNxn6xkEL3jA1szcZ+sZBDoXCHKIPD/WVNo4jAAMkIQAAAXnCBrt44tfulkGLzhA128cWv3SzG8X8on8f1E1n4iNaAA56LYAAAybjA1szcZ+sZBDZd+dxldek5Nzm2OtLR1FLJip5kuphi7Ioe5YkVFh6qi9VX/CX5P7V78x/L4m58M4mu2zXbFBPKqaqU9K0PN9iumhrqrbSIIC95P7V78x/L4jJ/avfmP5fEvtr7n66+H6ItXkyIIC95P7V78x/L4jJ/avfmP5fEbX3P118P0NXkyIIXnCBrt44tfulnWT+1e/Mfy+JT7jLi66610cXVzdaWsqKmQlNLl00MXbDD3JEqqsXRVXqienT+lDibE122m7ZYYJVVVUty0PNdiWGGumtNosYANMFiAAAAAAAAAAAAAAAAAAf/9k=";
export const ARC_CHAIN_ICON_URI = "data:image/jpeg;base64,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";

/** The X letterform, drawn as a simple geometric hint of the host platform, not its artwork. */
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
    svgEl("rect", { x: "9", y: "9", width: "13", height: "13", rx: "2", stroke: "currentColor", "stroke-width": "1.8" }),
    svgEl("path", {
      d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
  );
}

/** A small chevron, pointing down unless `up` - same stroke language as X's own expanders. */
function chevronIcon(size: number, up: boolean): SVGSVGElement {
  return svgEl(
    "svg",
    {
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      fill: "none",
      "aria-hidden": "true",
      style: up ? "transform: rotate(180deg);" : "",
    },
    svgEl("path", {
      d: "M6 9l6 6 6-6",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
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
  const base = surface && surface.a > 0 ? surface : dark ? { r: 0, g: 0, b: 0, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  // X's sidebar modules are the exact surface color, separated only by a hairline border -
  // tinting the card even slightly reads as a foreign grey slab against X's own cards.
  const card = `rgb(${Math.round(base.r)}, ${Math.round(base.g)}, ${Math.round(base.b)})`;
  const ink = dark ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)";
  const muted = dark ? "rgb(113, 118, 123)" : "rgb(83, 100, 113)";
  const border = dark ? "rgba(255, 255, 255, 0.06)" : "rgba(0, 0, 0, 0.08)";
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

/** X-native module styling copied off the live sidebar at render time. */
export interface ModuleLook {
  cardBg: string | null;
  cardBorder: string | null;
  headingSize: string | null;
  headingWeight: string | null;
  headingColor: string | null;
  signature: string;
}

/**
 * Copies the exact card chrome and heading typography of X's own topmost sidebar module, so the
 * widget is pixel-native to whichever X app version and theme is on screen instead of trusting
 * hardcoded values that drift every redesign. Nulls when no module has mounted yet; callers fall
 * back to the measured new-X defaults.
 */
export function sampleModuleLook(doc: Document, styles: (el: Element) => CSSStyleDeclaration): ModuleLook {
  const none: ModuleLook = { cardBg: null, cardBorder: null, headingSize: null, headingWeight: null, headingColor: null, signature: "none" };
  const column = findSidebarColumn(doc);
  if (!column) return none;
  const card = firstModuleCard(column, styles);
  if (!card) return none;
  const cardStyle = styles(card);
  const look: ModuleLook = {
    cardBg: cardStyle.backgroundColor || null,
    cardBorder: `${cardStyle.borderTopWidth} ${cardStyle.borderTopStyle} ${cardStyle.borderTopColor}`,
    headingSize: null,
    headingWeight: null,
    headingColor: null,
    signature: "card",
  };
  if (!look.cardBg || cardStyle.borderTopStyle === "none") look.cardBorder = null;
  // The module heading: an h2/h3 when present, else the boldest largest leaf span in the card's
  // top region. We copy its size, weight and ink exactly.
  let headingEl: Element | null = card.querySelector("h2, h3, [role=\"heading\"]") ?? null;
  if (!headingEl) {
    let best: { el: Element; size: number; weight: number } | null = null;
    for (const span of Array.from(card.querySelectorAll("span"))) {
      if (span.children.length > 0) continue;
      const text = span.textContent?.trim() ?? "";
      if (text.length < 3 || text.length > 40) continue;
      const cs = styles(span);
      const size = parseFloat(cs.fontSize);
      const weight = parseInt(cs.fontWeight, 10) || 400;
      if (size < 14 || size > 26) continue;
      if (span.getBoundingClientRect().top - card.getBoundingClientRect().top > 80) continue;
      if (!best || weight > best.weight || (weight === best.weight && size > best.size)) best = { el: span, size, weight };
    }
    headingEl = best?.el ?? null;
  }
  if (headingEl) {
    const target = headingEl.querySelector("span") ?? headingEl;
    const hs = styles(target);
    look.headingSize = hs.fontSize || null;
    look.headingWeight = hs.fontWeight || null;
    look.headingColor = hs.color || null;
  }
  look.signature = [look.cardBg, look.cardBorder, look.headingSize, look.headingWeight, look.headingColor].join("|");
  return look;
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
.acc { display: flex; flex-direction: column; ${SHARED_FONT} }
.acc-head {
  display: flex; align-items: center; gap: 8px; width: 100%; padding: 3px 0; border: 0; background: transparent;
  cursor: pointer; text-align: left; border-radius: 8px;
}
.acc-mark { display: grid; place-items: center; width: 20px; height: 20px; color: #4d4dff; flex: 0 0 auto; }
.acc-title { font-size: 15px; font-weight: 400; color: ${theme.ink}; line-height: 20px; }
.acc-title b { font-weight: 700; }
.acc-head:hover .acc-title { text-decoration: underline; text-decoration-color: ${theme.muted}; text-underline-offset: 3px; }
.chev { display: grid; place-items: center; width: 18px; height: 18px; color: ${theme.muted}; flex: 0 0 auto; margin-left: 2px; }
.acc-chips { display: flex; align-items: center; margin-left: 5px; flex: 0 0 auto; }
.acc-chips img { width: 17px; height: 17px; border-radius: 5px; display: block; border: 1.5px solid ${theme.card}; }
.acc-chips img + img { margin-left: -5px; }
.acc-body { position: relative; display: flex; flex-direction: column; gap: 12px; padding: 8px 0 8px 36px; }
.acc-body[hidden] { display: none; }
.rail { position: absolute; left: 9px; top: -2px; bottom: 16px; border-left: 2px dotted ${theme.dark ? "rgba(255,255,255,0.18)" : "rgba(15,20,25,0.18)"}; }
.acc-row { display: flex; align-items: center; gap: 12px; min-width: 0; border-radius: 12px; padding: 4px 8px 4px 4px; margin: -4px -8px -4px -4px; transition: background-color 140ms; }
.acc-row:hover { background: ${theme.dark ? "rgba(255,255,255,0.04)" : "rgba(15,20,25,0.04)"}; }
.acc-chain { width: 38px; height: 38px; border-radius: 10px; flex: 0 0 auto; display: block; box-shadow: 0 0 0 1px ${theme.border}; }
.acc-rowmeta { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; gap: 1px; }
.acc-rowtitle { font-size: 15px; font-weight: 700; color: ${theme.ink}; line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.acc-addrline { display: flex; align-items: center; gap: 5px; min-width: 0; }
.acc-rowaddr { font-size: 15px; font-weight: 400; color: ${theme.muted}; line-height: 20px; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.copy {
  display: grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: 9999px; flex: 0 0 auto;
  background: transparent; color: ${theme.muted}; cursor: pointer; transition: background-color 140ms, color 140ms; padding: 0;
}
.copy:hover { background: ${theme.dark ? "rgba(255,255,255,0.1)" : "rgba(15,20,25,0.07)"}; color: ${theme.ink}; }
.copy.copied { color: rgb(0, 186, 124); }
.mark { display: grid; place-items: center; width: 18px; height: 18px; color: #4d4dff; flex: 0 0 auto; margin-left: 1px; }
.mark svg { width: 12px; height: 12px; }
.muted-pill {
  display: inline-flex; align-items: center; gap: 8px; max-width: 340px; border-radius: 9999px;
  border: 1px solid ${theme.border}; background: ${theme.card}; padding: 5px 12px; ${SHARED_FONT}
}
.muted-text { font-size: 12.5px; font-weight: 500; color: ${theme.muted}; white-space: nowrap; }
@media print { :host { display: none; } }
`;
}

function zoneBStyle(theme: WidgetTheme, look: ModuleLook): string {
  const cardBg = look.cardBg ?? theme.card;
  const cardBorder = look.cardBorder ?? `1px solid ${theme.border}`;
  const headColor = look.headingColor ?? theme.ink;
  return `
:host { all: initial; display: block; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
.card {
  display: flex; flex-direction: column; border-radius: 16px; border: ${cardBorder};
  background: ${cardBg}; overflow: hidden; ${SHARED_FONT}
}
.head { position: relative; display: flex; align-items: center; justify-content: center; gap: 7px; padding: 11px 16px 5px; }
.brand-mark { display: grid; place-items: center; width: 16px; height: 16px; color: #4d4dff; flex: 0 0 auto; }
.brand-text { font-size: 13px; font-weight: 700; color: ${headColor}; line-height: 18px; letter-spacing: 0.01em; }
.badge {
  position: absolute; right: 12px; top: 50%; transform: translateY(-50%);
  min-width: 20px; height: 20px; padding: 0 6px; border-radius: 9999px; display: grid; place-items: center;
  background: ${theme.accent}; color: #fff; font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums;
}
.list { display: flex; flex-direction: column; max-height: 220px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: ${theme.dark ? "rgba(255,255,255,0.2)" : "rgba(15,20,25,0.2)"} transparent; padding: 4px 0 8px; }
.item { display: flex; align-items: center; gap: 12px; padding: 8px 16px; }
.icon { width: 28px; height: 28px; border-radius: 9999px; flex: 0 0 auto; overflow: hidden; display: grid; place-items: center; background: ${theme.dark ? "rgba(255,255,255,0.06)" : "rgba(15,20,25,0.05)"}; }
.icon img { width: 100%; height: 100%; object-fit: cover; display: block; }
.usdc { width: 100%; height: 100%; display: grid; place-items: center; font-size: 13px; font-weight: 800; color: #fff; background: #2775ca; border-radius: 9999px; }
.meta { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
.amount { font-size: 15px; font-weight: 700; color: ${theme.ink}; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 20px; }
.name { font-size: 13px; font-weight: 400; color: ${theme.muted}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 16px; }
.lock { display: grid; place-items: center; width: 16px; height: 16px; color: ${theme.muted}; flex: 0 0 auto; }
.pill { display: flex; align-items: center; gap: 8px; padding: 4px 16px 14px; }
.pill-text { font-size: 15px; font-weight: 400; color: ${theme.muted}; line-height: 20px; }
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
  let zoneAExpanded = false;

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

  function fazerMark(size: number): HTMLImageElement {
    const img = document.createElement("img");
    img.src = FAZER_ICON_URI;
    img.alt = "";
    img.width = size;
    img.height = size;
    img.style.cssText = `width: ${size}px; height: ${size}px; border-radius: ${Math.round(size * 0.28)}px; display: block;`;
    return img;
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
      mark.append(fazerMark(15));
      pill.append(mark);
      const text = document.createElement("span");
      text.className = "muted-text";
      text.textContent = "Not a Fazer user yet";
      pill.append(text);
      zoneARoot.append(pill);
      return;
    }
    const rows: { chain: string; address: string; icon: string }[] = [];
    if (data.addresses.baseMainnet) rows.push({ chain: "Base Mainnet", address: data.addresses.baseMainnet, icon: BASE_CHAIN_ICON_URI });
    if (data.addresses.arcTestnet) rows.push({ chain: "Arc Testnet", address: data.addresses.arcTestnet, icon: ARC_CHAIN_ICON_URI });
    if (rows.length === 0) return;
    // X's affiliations pattern: a flat collapsed row in the profile flow that expands into
    // connector-railed detail rows, so the addresses stay one click away without visual noise.
    const acc = document.createElement("div");
    acc.className = "acc";
    const headButton = document.createElement("button");
    headButton.type = "button";
    headButton.className = "acc-head";
    headButton.setAttribute("aria-expanded", zoneAExpanded ? "true" : "false");
    const mark = document.createElement("span");
    mark.className = "acc-mark";
    mark.append(fazerMark(16));
    const title = document.createElement("span");
    title.className = "acc-title";
    title.textContent = "Fazer Verified";
    const chips = document.createElement("span");
    chips.className = "acc-chips";
    for (const row of rows) {
      const chip = document.createElement("img");
      chip.src = row.icon;
      chip.alt = "";
      chips.append(chip);
    }
    const chev = document.createElement("span");
    chev.className = "chev";
    chev.append(chevronIcon(14, zoneAExpanded));
    headButton.append(mark, title, chips, chev);
    acc.append(headButton);

    const body = document.createElement("div");
    body.className = "acc-body";
    if (!zoneAExpanded) body.setAttribute("hidden", "");
    const rail = document.createElement("span");
    rail.className = "rail";
    body.append(rail);
    for (const row of rows) {
      const line = document.createElement("div");
      line.className = "acc-row";
      const icon = document.createElement("img");
      icon.className = "acc-chain";
      icon.src = row.icon;
      icon.alt = "";
      const meta = document.createElement("span");
      meta.className = "acc-rowmeta";
      const chain = document.createElement("span");
      chain.className = "acc-rowtitle";
      chain.textContent = row.chain;
      const addr = document.createElement("span");
      addr.className = "acc-rowaddr";
      addr.textContent = truncateAddress(row.address);
      addr.title = row.address;
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "copy";
      copy.setAttribute("aria-label", `Copy ${row.chain} address`);
      copy.append(copyIcon(12));
      copy.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void copyText(row.address, copy);
      });
      const addrLine = document.createElement("span");
      addrLine.className = "acc-addrline";
      addrLine.append(addr, copy);
      meta.append(chain, addrLine);
      line.append(icon, meta);
      body.append(line);
    }
    acc.append(body);

    headButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      zoneAExpanded = !zoneAExpanded;
      headButton.setAttribute("aria-expanded", zoneAExpanded ? "true" : "false");
      if (zoneAExpanded) body.removeAttribute("hidden");
      else body.setAttribute("hidden", "");
      chev.textContent = "";
      chev.append(chevronIcon(14, zoneAExpanded));
    });
    zoneARoot.append(acc);
  }

  function renderZoneB(theme: WidgetTheme, look: ModuleLook): void {
    zoneBRoot.textContent = "";
    const style = document.createElement("style");
    style.textContent = zoneBStyle(theme, look);
    zoneBRoot.append(style);
    if (!data) return;
    const card = document.createElement("div");
    card.className = "card";
    const head = document.createElement("div");
    head.className = "head";
    const mark = document.createElement("span");
    mark.className = "brand-mark";
    mark.append(fazerMark(15));
    const brand = document.createElement("span");
    brand.className = "brand-text";
    brand.textContent = "Powered By Fazer";
    head.append(mark, brand);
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

  // The sampled module look barely ever changes, so it is frozen per theme once a real module
  // has been read; while no module has mounted yet we keep retrying (transient lazy-load window).
  let lookCache: { themeSig: string; look: ModuleLook } | null = null;
  function moduleLook(themeSig: string): ModuleLook {
    if (lookCache && lookCache.themeSig === themeSig) return lookCache.look;
    const look = sampleModuleLook(document, getComputedStyle);
    if (look.cardBg !== null) lookCache = { themeSig, look };
    return look;
  }

  function render(): void {
    if (!data) return;
    const theme = sampleWidgetTheme(document, getComputedStyle);
    // X's own module styling, sampled live so the card is pixel-native to this exact app version
    // and theme; when modules mount after our first paint the signature flip re-renders once.
    const look = moduleLook(theme.signature);
    const sig = [theme.signature, look.signature, data.connected, data.isPrivate, data.pendingCount, data.pendingItems.length, data.addresses.baseMainnet, data.addresses.arcTestnet].join("|");
    if (sig === renderSig) return;
    renderSig = sig;
    renderZoneA(theme);
    renderZoneB(theme, look);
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
      zoneAExpanded = false;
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
