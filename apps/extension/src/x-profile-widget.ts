import { ORB_TOKEN_ICON_DATA_URIS } from "./orb-token-icons.gen.ts";
import { FAZER_ORB_AVATAR_PRESETS, resolveOrbAvatarPreset, type OrbAvatarPresetKey } from "./orb-notifications.ts";
import { pageSurfaceColor, parseCssColor } from "./x-site.ts";
import { xProfileHandleFromPath, X_PROFILE_DEFAULT_VISIBLE_PENDING, X_PROFILE_FETCH_MESSAGE, X_PROFILE_MAX_PENDING, X_PROFILE_NAV_DEBOUNCE_MS, type XProfileFetchResult, type XProfileNetworkMode, type XProfilePayload, type XProfilePendingItem, type XProfilePendingSender } from "./x-profile-shared.ts";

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
  sendRequest: (handle: string, xUserId: string | null, networkMode: XProfileNetworkMode, force?: boolean) => Promise<XProfileFetchResult | null>;
  /** Site origin the "Claim on Fazer" link points at; injected at build time. */
  webOrigin?: string;
  /** The extension's active network mode; read on every fetch so the widget follows the sync hint. */
  getNetworkMode?: () => XProfileNetworkMode;
  /** Whether the Fazer site reports a signed-in session; defaults to signed-in when unprovided. */
  isSignedIn?: () => boolean;
  /** SPA navigation debounce before a new profile's fetch fires; defaults to X_PROFILE_NAV_DEBOUNCE_MS. */
  navDebounceMs?: number;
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

/** The monochrome faceted Fazer blade the site header uses: light-artwork for dark themes, dark-artwork for light. */
export const FAZER_MARK_ON_DARK_URI = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiIHZpZXdCb3g9IjAgMCAxMDI0IDEwMjQiPjx0aXRsZT5GYXplciBmYWNldGVkIDNEIHZlY3RvciBsb2dvLCBkYXJrLWJhY2tncm91bmQgdHJlYXRtZW50LCB0cmFuc3BhcmVuY3kuPC90aXRsZT48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9ImctY29yZSIgeDE9IjAlIiB5MT0iMCUiIHgyPSIxMDAlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0YyRjVGRiIvPjxzdG9wIG9mZnNldD0iMzMuMzMzJSIgc3RvcC1jb2xvcj0iI0E1QTlGRiIvPjxzdG9wIG9mZnNldD0iNjYuNjY3JSIgc3RvcC1jb2xvcj0iIzU1NUZGRiIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iIzFGMUVERiIvPjwvbGluZWFyR3JhZGllbnQ+PGxpbmVhckdyYWRpZW50IGlkPSJnLWZhY2V0VG9wIiB4MT0iMCUiIHkxPSIwJSIgeDI9IjU1JSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiNGRkZGRkYiLz48c3RvcCBvZmZzZXQ9IjUwJSIgc3RvcC1jb2xvcj0iI0UwRThGRiIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iIzk1OUJGRiIvPjwvbGluZWFyR3JhZGllbnQ+PGxpbmVhckdyYWRpZW50IGlkPSJnLWZhY2V0VW5kZXIiIHgxPSIxNSUiIHkxPSIwJSIgeDI9Ijg1JSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiNCQUJFRkYiLz48c3RvcCBvZmZzZXQ9IjUwJSIgc3RvcC1jb2xvcj0iIzc3ODdGRiIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iIzI5MkVDNCIvPjwvbGluZWFyR3JhZGllbnQ+PGxpbmVhckdyYWRpZW50IGlkPSJnLWZhY2V0VG9wRnJvbnQiIHgxPSIyMCUiIHkxPSIwJSIgeDI9IjgwJSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiNFNUVGRkYiLz48c3RvcCBvZmZzZXQ9IjUwJSIgc3RvcC1jb2xvcj0iIzhCOTVGRiIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iIzQ4NEZGMiIvPjwvbGluZWFyR3JhZGllbnQ+PGxpbmVhckdyYWRpZW50IGlkPSJnLWZhY2V0U3BpbmUiIHgxPSIwJSIgeTE9IjAlIiB4Mj0iMTAwJSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiNGNUY4RkYiLz48c3RvcCBvZmZzZXQ9IjUwJSIgc3RvcC1jb2xvcj0iI0I4QkZGRiIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iIzU5NjFGQiIvPjwvbGluZWFyR3JhZGllbnQ+PGxpbmVhckdyYWRpZW50IGlkPSJnLWZhY2V0TWlkIiB4MT0iMCUiIHkxPSIwJSIgeDI9IjcwJSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiNGRkZGRkYiLz48c3RvcCBvZmZzZXQ9IjUwJSIgc3RvcC1jb2xvcj0iI0RDRThGRiIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iIzg2OEVGRiIvPjwvbGluZWFyR3JhZGllbnQ+PGxpbmVhckdyYWRpZW50IGlkPSJnLWZhY2V0Rm9vdCIgeDE9IjAlIiB5MT0iMCUiIHgyPSI4MCUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRERFOUZGIi8+PHN0b3Agb2Zmc2V0PSI1MCUiIHN0b3AtY29sb3I9IiM5MTlERkYiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiM0RjVBRTgiLz48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBpZD0iZy1mYWNldEJvdHRvbSIgeDE9IjAlIiB5MT0iMCUiIHgyPSIxMDAlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iIzkyOUVGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjNTQ2MkYyIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjMzMzN0Q5Ii8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHBhdGggZmlsbD0idXJsKCNnLWNvcmUpIiBkPSJNMjA1LjgwMiA4MzYuMjMzIEw0MzguMjU2IDYyMC42MTIgTDY1OS40ODggNTc0LjkyMyBMNDc4LjMzNCA1NTAuODc2IEw0NzYuNzMxIDU0OC40NzEgTDY5OS41NjYgNTIyLjAyIEw4MjQuNjExIDQxOC42MTggTDQ1OS4wOTcgNDc1LjUyOSBMMzUzLjI5IDYxNS44MDMgTDI3NC43MzcgNzExLjE4OSBMMjg4LjM2MyA2ODMuMTM0IEwzMzguMDYgNTk4Ljk3IEw0MDQuNTkgNDkzLjk2NSBMNDUxLjg4MyA0MjUuMDMgTDgwNC41NzEgMzQ5LjY4MyBMOTIxLjYgMjU2LjcwMSBMNDAyLjE4NiAyNzIuNzMzIEwxMzMuNjYxIDE5NC4xNzkgTDEwMi40IDE4Ny43NjcgTDMwMS4xODggMzY2LjUxNiBMNDk5Ljk3NyAzNDUuNjc1IEw1NDguODcyIDM0My4yNyBMMzIyLjgzMSA0MDYuNTk0WiAiLz48cGF0aCBmaWxsPSJ1cmwoI2ctZmFjZXRUb3ApIiBkPSJNNDAyLjE4NiAyNzIuNzMzIEwyNDQuODg0IDIyNi43MTYgTDEyMC4wNjkgMTkxLjM5MSBMMTA1LjMxNiAxODguMzY1IEwxNjIuNTE3IDIyMi4yMzQgTDI3MC43MjkgMjg4Ljc2NCBMNDA2Ljk5NSAzMzAuNDQ1IEw1NzUuMzI0IDMyMi40MyBMNzQzLjY1MiAzMDEuNTg5IEw4ODkuNTM3IDI3OS45NDcgTDkxOS40NDYgMjU2Ljc2OFogIi8+PHBhdGggZmlsbD0idXJsKCNnLWZhY2V0VW5kZXIpIiBkPSJNMzAwLjIzIDM2NS42NTQgTDM4NS40NjcgMzU3LjY4IEw0OTkuOTc3IDM0NS42NzUgTDUyOS4xMTYgMzQ0LjI0MiBMNTQ4LjA3IDM0Mi40NjkgTDQwOS40IDMyOC44NDIgTDI3OS41NDYgMjkzLjU3MyBMMTk0LjU4IDI0MC42NyBMMTA0LjggMTg5LjkyNVogIi8+PHBhdGggZmlsbD0idXJsKCNnLWZhY2V0VG9wRnJvbnQpIiBkPSJNODA0LjU3MSAzNDkuNjgzIEw4ODkuNTM3IDI3OS45NDcgTDU3NS4zMjQgMzIzLjIzMSBMNjY5LjkwOCAzNTEuMjg2IEw1MDkuNTk1IDM4NC4xNSBMNDUxLjg4MyA0MjUuMDNaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldFNwaW5lKSIgZD0iTTI3NC43MzcgNzExLjE4OSBMMjg4LjM2MyA2ODMuMTM0IEwzMzguMDYgNTk4Ljk3IEw0MDQuNTkgNDkzLjk2NSBMNDM2LjU5NiA0NDcuMzEyIEw0NTEuODgzIDQyMy40MjcgTDMyOC4xNjggNDA1LjA5OSBMMzIyLjgzMSA0MDYuNTk0IEwyNDcuMjkzIDY4My45MSBMMjIxLjAzMiA4MTIuMTg2IEwyNzQuNzM3IDcxMS45OTEgTDI3Ni41NzMgNzA4Ljk1OVogIi8+PHBhdGggZmlsbD0idXJsKCNnLWZhY2V0TWlkKSIgZD0iTTQ3Ni43MzEgNTQ4LjQ3MSBMNDgzLjM3IDU0Ny42ODMgTDU5MC41NTMgNTIyLjAyIEw2OTcuOTYzIDQ5Ny45NzMgTDc2Ni4wOTYgNDU2LjI5MSBMODI0LjYxMSA0MTguNjE4IEw0NTkuMDk3IDQ3NS41MjkgTDQ3MS4xMiA1MjQuNDI0IEw0NzYuNzMxIDU0OS4yNzMgTDQ3Ny4xOTIgNTQ5LjE2MlogIi8+PHBhdGggZmlsbD0idXJsKCNnLWZhY2V0Rm9vdCkiIGQ9Ik0yMTAuNjIyIDgzMS43NjIgTDM4NC41NTEgNjM4LjI0NyBMNDcxLjEyIDUyMS4yMTggTDQ1OS4wOTcgNDc1LjUyOSBMMzUzLjI5IDYxNS44MDMgTDI3NC43MzcgNzExLjE4OSBMMjc2LjMwOCA3MDcuOTU0IEwyNzMuMTMzIDcxMS45OTEgTDIwNy4zOTUgODM0Ljc1NlogIi8+PHBhdGggZmlsbD0idXJsKCNnLWZhY2V0Qm90dG9tKSIgZD0iTTQ3OC4zMzQgNTUwLjg3NiBMNDc2LjczMSA1NDguNDcxIEw0MzkuMDU4IDU2NS4zMDQgTDQwMi4xODYgNjExLjc5NSBMMjY4LjMyNCA3MjQuODE2IEwyMDYuMDk0IDgzNS4xNjEgTDQzNy40NTQgNjIwLjYxMiBMNjU5LjQ4OCA1NzQuOTIzWiAiLz48L3N2Zz4K";
export const FAZER_MARK_ON_LIGHT_URI = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiIHZpZXdCb3g9IjAgMCAxMDI0IDEwMjQiPjx0aXRsZT5GYXplciBmYWNldGVkIDNEIHZlY3RvciBsb2dvLCBsaWdodC1iYWNrZ3JvdW5kIHRyZWF0bWVudCwgdHJhbnNwYXJlbmN5LjwvdGl0bGU+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnLWNvcmUiIHgxPSIwJSIgeTE9IjAlIiB4Mj0iMTAwJSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiNEQUUyRkYiLz48c3RvcCBvZmZzZXQ9IjMzLjMzMyUiIHN0b3AtY29sb3I9IiM1ODVFRkYiLz48c3RvcCBvZmZzZXQ9IjY2LjY2NyUiIHN0b3AtY29sb3I9IiMwMDAwRkYiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiMwMTAwQkEiLz48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBpZD0iZy1mYWNldFRvcCIgeDE9IjAlIiB5MT0iMCUiIHgyPSI1NSUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRjRGN0ZGIi8+PHN0b3Agb2Zmc2V0PSI1MCUiIHN0b3AtY29sb3I9IiNBM0E0RkYiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiMzRTQxRkYiLz48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBpZD0iZy1mYWNldFVuZGVyIiB4MT0iMTUlIiB5MT0iMCUiIHgyPSI4NSUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjQjFCNkZGIi8+PHN0b3Agb2Zmc2V0PSI1MCUiIHN0b3AtY29sb3I9IiMyMDJFRUEiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiMwMDAzQkUiLz48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBpZD0iZy1mYWNldFRvcEZyb250IiB4MT0iMjAlIiB5MT0iMCUiIHgyPSI4MCUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRDlFNEZGIi8+PHN0b3Agb2Zmc2V0PSI1MCUiIHN0b3AtY29sb3I9IiM0NDRDRkYiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiMwMzA1QzkiLz48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBpZD0iZy1mYWNldFNwaW5lIiB4MT0iMCUiIHkxPSIwJSIgeDI9IjEwMCUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRTBFOUZGIi8+PHN0b3Agb2Zmc2V0PSI1MCUiIHN0b3AtY29sb3I9IiM4MjhCRkYiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiMxMzFDRDciLz48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBpZD0iZy1mYWNldE1pZCIgeDE9IjAlIiB5MT0iMCUiIHgyPSI3MCUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRjFGNUZGIi8+PHN0b3Agb2Zmc2V0PSI1MCUiIHN0b3AtY29sb3I9IiM5NTlERkYiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiMzMTM2REIiLz48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBpZD0iZy1mYWNldEZvb3QiIHgxPSIwJSIgeTE9IjAlIiB4Mj0iODAlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0NFRERGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjNTI1OEY0Ii8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjMDgwOEJGIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRCb3R0b20iIHgxPSIwJSIgeTE9IjAlIiB4Mj0iMTAwJSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiM2RTc5RkYiLz48c3RvcCBvZmZzZXQ9IjUwJSIgc3RvcC1jb2xvcj0iIzE4MjJEQyIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iIzBFMEVBQyIvPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjxwYXRoIGZpbGw9InVybCgjZy1jb3JlKSIgZD0iTTIwNS44MDIgODM2LjIzMyBMNDM4LjI1NiA2MjAuNjEyIEw2NTkuNDg4IDU3NC45MjMgTDQ3OC4zMzQgNTUwLjg3NiBMNDc2LjczMSA1NDguNDcxIEw2OTkuNTY2IDUyMi4wMiBMODI0LjYxMSA0MTguNjE4IEw0NTkuMDk3IDQ3NS41MjkgTDM1My4yOSA2MTUuODAzIEwyNzQuNzM3IDcxMS4xODkgTDI4OC4zNjMgNjgzLjEzNCBMMzM4LjA2IDU5OC45NyBMNDA0LjU5IDQ5My45NjUgTDQ1MS44ODMgNDI1LjAzIEw4MDQuNTcxIDM0OS42ODMgTDkyMS42IDI1Ni43MDEgTDQwMi4xODYgMjcyLjczMyBMMTMzLjY2MSAxOTQuMTc5IEwxMDIuNCAxODcuNzY3IEwzMDEuMTg4IDM2Ni41MTYgTDQ5OS45NzcgMzQ1LjY3NSBMNTQ4Ljg3MiAzNDMuMjcgTDMyMi44MzEgNDA2LjU5NFogIi8+PHBhdGggZmlsbD0idXJsKCNnLWZhY2V0VG9wKSIgZD0iTTQwMi4xODYgMjcyLjczMyBMMjQ0Ljg4NCAyMjYuNzE2IEwxMjAuMDY5IDE5MS4zOTEgTDEwNS4zMTYgMTg4LjM2NSBMMTYyLjUxNyAyMjIuMjM0IEwyNzAuNzI5IDI4OC43NjQgTDQwNi45OTUgMzMwLjQ0NSBMNTc1LjMyNCAzMjIuNDMgTDc0My42NTIgMzAxLjU4OSBMODg5LjUzNyAyNzkuOTQ3IEw5MTkuNDQ2IDI1Ni43NjhaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldFVuZGVyKSIgZD0iTTMwMC4yMyAzNjUuNjU0IEwzODUuNDY3IDM1Ny42OCBMNDk5Ljk3NyAzNDUuNjc1IEw1MjkuMTE2IDM0NC4yNDIgTDU0OC4wNyAzNDIuNDY5IEw0MDkuNCAzMjguODQyIEwyNzkuNTQ2IDI5My41NzMgTDE5NC41OCAyNDAuNjcgTDEwNC44IDE4OS45MjVaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldFRvcEZyb250KSIgZD0iTTgwNC41NzEgMzQ5LjY4MyBMODg5LjUzNyAyNzkuOTQ3IEw1NzUuMzI0IDMyMy4yMzEgTDY2OS45MDggMzUxLjI4NiBMNTA5LjU5NSAzODQuMTUgTDQ1MS44ODMgNDI1LjAzWiAiLz48cGF0aCBmaWxsPSJ1cmwoI2ctZmFjZXRTcGluZSkiIGQ9Ik0yNzQuNzM3IDcxMS4xODkgTDI4OC4zNjMgNjgzLjEzNCBMMzM4LjA2IDU5OC45NyBMNDA0LjU5IDQ5My45NjUgTDQzNi41OTYgNDQ3LjMxMiBMNDUxLjg4MyA0MjMuNDI3IEwzMjguMTY4IDQwNS4wOTkgTDMyMi44MzEgNDA2LjU5NCBMMjQ3LjI5MyA2ODMuOTEgTDIyMS4wMzIgODEyLjE4NiBMMjc0LjczNyA3MTEuOTkxIEwyNzYuNTczIDcwOC45NTlaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldE1pZCkiIGQ9Ik00NzYuNzMxIDU0OC40NzEgTDQ4My4zNyA1NDcuNjgzIEw1OTAuNTUzIDUyMi4wMiBMNjk3Ljk2MyA0OTcuOTczIEw3NjYuMDk2IDQ1Ni4yOTEgTDgyNC42MTEgNDE4LjYxOCBMNDU5LjA5NyA0NzUuNTI5IEw0NzEuMTIgNTI0LjQyNCBMNDc2LjczMSA1NDkuMjczIEw0NzcuMTkyIDU0OS4xNjJaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldEZvb3QpIiBkPSJNMjEwLjYyMiA4MzEuNzYyIEwzODQuNTUxIDYzOC4yNDcgTDQ3MS4xMiA1MjEuMjE4IEw0NTkuMDk3IDQ3NS41MjkgTDM1My4yOSA2MTUuODAzIEwyNzQuNzM3IDcxMS4xODkgTDI3Ni4zMDggNzA3Ljk1NCBMMjczLjEzMyA3MTEuOTkxIEwyMDcuMzk1IDgzNC43NTZaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldEJvdHRvbSkiIGQ9Ik00NzguMzM0IDU1MC44NzYgTDQ3Ni43MzEgNTQ4LjQ3MSBMNDM5LjA1OCA1NjUuMzA0IEw0MDIuMTg2IDYxMS43OTUgTDI2OC4zMjQgNzI0LjgxNiBMMjA2LjA5NCA4MzUuMTYxIEw0MzcuNDU0IDYyMC42MTIgTDY1OS40ODggNTc0LjkyM1ogIi8+PC9zdmc+Cg==";

/** The official @base and @arc X profile artwork, embedded so the widget never depends on a network asset. */
/** The official rounded-edge cobalt Fazer tile, same asset as the boot screen, embedded. */
export const FAZER_ICON_URI = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiIHZpZXdCb3g9IjAgMCAxMDI0IDEwMjQiPjx0aXRsZT5GYXplciBkaW1lbnNpb25hbCB3aGl0ZS1zaWx2ZXIgYmxhZGUgRiBvbiB0aGUgRWxlY3RyaWMgQ29iYWx0IGFwcGxpY2F0aW9uIHRpbGUuPC90aXRsZT48cGF0aCBmaWxsPSIjMDAwMEZGIiBkPSJNMCAwSDEwMjRWMTAyNEgwWiIvPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBpZD0iZy1jb3JlIiB4MT0iMCUiIHkxPSIwJSIgeDI9IjEwMCUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRkZGRkZGIi8+PHN0b3Agb2Zmc2V0PSIzMy4zMzMlIiBzdG9wLWNvbG9yPSIjRUVGMkZGIi8+PHN0b3Agb2Zmc2V0PSI2Ni42NjclIiBzdG9wLWNvbG9yPSIjQzhENUZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjNzI4OUM0Ii8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRUb3AiIHgxPSIwJSIgeTE9IjAlIiB4Mj0iNTUlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0ZGRkZGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRkZGRkZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjRUZGNEZGIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRVbmRlciIgeDE9IjE1JSIgeTE9IjAlIiB4Mj0iODUlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0Q5RTNGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRjJGNkZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjRDFEQUVEIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRUb3BGcm9udCIgeDE9IjIwJSIgeTE9IjAlIiB4Mj0iODAlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0ZGRkZGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRTlFRUZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjQjRDM0VBIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRTcGluZSIgeDE9IjAlIiB5MT0iMCUiIHgyPSIxMDAlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0ZGRkZGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRjNGN0ZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjQzZENEYxIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRNaWQiIHgxPSIwJSIgeTE9IjAlIiB4Mj0iNzAlIiB5Mj0iMTAwJSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iI0ZGRkZGRiIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjRkZGRkZGIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjRTZFQUZGIi8+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9ImctZmFjZXRGb290IiB4MT0iMCUiIHkxPSIwJSIgeDI9IjgwJSIgeTI9IjEwMCUiPjxzdG9wIG9mZnNldD0iMCUiIHN0b3AtY29sb3I9IiNFM0VDRkYiLz48c3RvcCBvZmZzZXQ9IjUwJSIgc3RvcC1jb2xvcj0iI0VERjJGRiIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iI0M4RDVFRiIvPjwvbGluZWFyR3JhZGllbnQ+PGxpbmVhckdyYWRpZW50IGlkPSJnLWZhY2V0Qm90dG9tIiB4MT0iMCUiIHkxPSIwJSIgeDI9IjEwMCUiIHkyPSIxMDAlIj48c3RvcCBvZmZzZXQ9IjAlIiBzdG9wLWNvbG9yPSIjRjRGN0ZGIi8+PHN0b3Agb2Zmc2V0PSI1MCUiIHN0b3AtY29sb3I9IiNEQ0U2RkYiLz48c3RvcCBvZmZzZXQ9IjEwMCUiIHN0b3AtY29sb3I9IiM5Q0FFREIiLz48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48cGF0aCBmaWxsPSJ1cmwoI2ctY29yZSkiIGQ9Ik0yODIuMzUxIDc1NS4xNzUgTDQ1Ni42OTIgNTkzLjQ1OSBMNjIyLjYxNiA1NTkuMTkyIEw0ODYuNzUxIDU0MS4xNTcgTDQ4NS41NDggNTM5LjM1MyBMNjUyLjY3NSA1MTkuNTE1IEw3NDYuNDU4IDQ0MS45NjMgTDQ3Mi4zMjMgNDg0LjY0NyBMMzkyLjk2OCA1ODkuODUyIEwzMzQuMDUyIDY2MS4zOTIgTDM0NC4yNzIgNjQwLjM1MSBMMzgxLjU0NSA1NzcuMjI3IEw0MzEuNDQzIDQ5OC40NzQgTDQ2Ni45MTIgNDQ2Ljc3MyBMNzMxLjQyOSAzOTAuMjYyIEw4MTkuMiAzMjAuNTI2IEw0MjkuNjM5IDMzMi41NSBMMjI4LjI0NiAyNzMuNjM0IEwyMDQuOCAyNjguODI1IEwzNTMuODkxIDQwMi44ODcgTDUwMi45ODIgMzg3LjI1NiBMNTM5LjY1NCAzODUuNDUzIEwzNzAuMTIzIDQzMi45NDZaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldFRvcCkiIGQ9Ik00MjkuNjM5IDMzMi41NSBMMzExLjY2MyAyOTguMDM3IEwyMTguMDUyIDI3MS41NDMgTDIwNi45ODcgMjY5LjI3NCBMMjQ5Ljg4OCAyOTQuNjc2IEwzMzEuMDQ3IDM0NC41NzMgTDQzMy4yNDYgMzc1LjgzNCBMNTU5LjQ5MyAzNjkuODIyIEw2ODUuNzM5IDM1NC4xOTIgTDc5NS4xNTMgMzM3Ljk2IEw4MTcuNTg0IDMyMC41NzZaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldFVuZGVyKSIgZD0iTTM1My4xNzIgNDAyLjI0IEw0MTcuMSAzOTYuMjYgTDUwMi45ODIgMzg3LjI1NiBMNTI0LjgzNyAzODYuMTgyIEw1MzkuMDUzIDM4NC44NTIgTDQzNS4wNSAzNzQuNjMyIEwzMzcuNjU5IDM0OC4xOCBMMjczLjkzNSAzMDguNTAzIEwyMDYuNiAyNzAuNDQ0WiAiLz48cGF0aCBmaWxsPSJ1cmwoI2ctZmFjZXRUb3BGcm9udCkiIGQ9Ik03MzEuNDI5IDM5MC4yNjIgTDc5NS4xNTMgMzM3Ljk2IEw1NTkuNDkzIDM3MC40MjMgTDYzMC40MzEgMzkxLjQ2NSBMNTEwLjE5NiA0MTYuMTEzIEw0NjYuOTEyIDQ0Ni43NzNaICIvPjxwYXRoIGZpbGw9InVybCgjZy1mYWNldFNwaW5lKSIgZD0iTTMzNC4wNTIgNjYxLjM5MiBMMzQ0LjI3MiA2NDAuMzUxIEwzODEuNTQ1IDU3Ny4yMjcgTDQzMS40NDMgNDk4LjQ3NCBMNDU1LjQ0NyA0NjMuNDg0IEw0NjYuOTEyIDQ0NS41NyBMMzc0LjEyNiA0MzEuODI0IEwzNzAuMTIzIDQzMi45NDYgTDMxMy40NyA2NDAuOTMzIEwyOTMuNzc0IDczNy4xNCBMMzM0LjA1MiA2NjEuOTkzIEwzMzUuNDMgNjU5LjcxOVogIi8+PHBhdGggZmlsbD0idXJsKCNnLWZhY2V0TWlkKSIgZD0iTTQ4NS41NDggNTM5LjM1MyBMNDkwLjUyOCA1MzguNzYyIEw1NzAuOTE1IDUxOS41MTUgTDY1MS40NzIgNTAxLjQ3OSBMNzAyLjU3MiA0NzAuMjE4IEw3NDYuNDU4IDQ0MS45NjMgTDQ3Mi4zMjMgNDg0LjY0NyBMNDgxLjM0IDUyMS4zMTggTDQ4NS41NDggNTM5Ljk1NSBMNDg1Ljg5NCA1MzkuODcyWiAiLz48cGF0aCBmaWxsPSJ1cmwoI2ctZmFjZXRGb290KSIgZD0iTTI4NS45NjYgNzUxLjgyMiBMNDE2LjQxMyA2MDYuNjg1IEw0ODEuMzQgNTE4LjkxNCBMNDcyLjMyMyA0ODQuNjQ3IEwzOTIuOTY4IDU4OS44NTIgTDMzNC4wNTIgNjYxLjM5MiBMMzM1LjIzMSA2NTguOTY2IEwzMzIuODUgNjYxLjk5MyBMMjgzLjU0NiA3NTQuMDY3WiAiLz48cGF0aCBmaWxsPSJ1cmwoI2ctZmFjZXRCb3R0b20pIiBkPSJNNDg2Ljc1MSA1NDEuMTU3IEw0ODUuNTQ4IDUzOS4zNTMgTDQ1Ny4yOTMgNTUxLjk3OCBMNDI5LjYzOSA1ODYuODQ2IEwzMjkuMjQzIDY3MS42MTIgTDI4Mi41NzEgNzU0LjM3MSBMNDU2LjA5MSA1OTMuNDU5IEw2MjIuNjE2IDU1OS4xOTJaICIvPjwvc3ZnPgo=";

export const BASE_CHAIN_ICON_URI = "data:image/webp;base64,UklGRqYBAABXRUJQVlA4IJoBAABQDgCdASqAAIAAPikSiEKhoSEVBBgYAoSxt3AXGPIolfwD8gH0AfNjlAPsA3QD21ecA6wD0AP0A3hG5AFWAfoAUIg2ZmYk1ooGzr2sxnRgXIGLnamDvm8fTjxfw+DCm0t5ay3bNRs+/Hi51cjeRDYvEsnWipL0REREOwAA/v74aAF39e//iw/4sOr/pz7A7DOVEAYZzg53v/7+g5J9gJQM7/y1jARcMz2Gc4vU+hdzVHe5ln95R3KKEZ1oAwDSxshesvAqtHGAH347L3loJ2sKV/plCn8o/iOcy6Z9nmbdsNOX/k2+r8pzcCZqaekYcLOP5720xIzwuih7EPcUL84j3zSKmUXOCoT01oeSFlpY8tLiaFDuXj8v3WP8ij5kL+cA9rFyD7/plymHLyLjStyX/+bzTM7fes9e/o6/al1WAPk6H3QnLsitNmB6JE1EsPy26+KmZv6RuX5LfU+qxW1n7zGjUUA9jPR/qL7WFjgwa+hgv6Y7YXFmpwt7FO2mEsHb//3nz//ufP+jLFXgM0CzCG7BqRxtAAAAAA==";
export const ARC_CHAIN_ICON_URI = "data:image/webp;base64,UklGRvgGAABXRUJQVlA4IOwGAABwJQCdASqAAIAAPjEWiEKiISEXyhU0IAMEsoN8Y33aQnJLrlo3RwmBHdv35gPNm04f0JbJXan/guXN9hco1+A/K/+bcre1l/hPlmy5nja+uH+O9C7/Q8exQA/j/9T/3P9h9c3/d/wXon/Mv7r/1f8f8CH6zf7X1Vepc/XIs2XXybWXcPqLDvH7EzXthVrNLe0ULo3LiYZPX/rGK9jCDzq4/OBez1DIh7/zGqR+qYKEdVj5i1jJMgd2WfuOC0C9LD0nyU03DDLjdrPS41jSGOJ1o9cEAIIQtFA//yVigj5CEqGzrHpgF1g09cX4GO95txfWIJfpB7gzWXhBGcZ2bGF8Z/dkl+4NSF3Vzbfn94+VLIUNH5DkksS3vI5IjJH3wo7ZW3fjQjrf7wPVKSQF0U5Y6JP+wAD+/mAbGj/9H9j+9g9/h1fZNEoQeOj1aQd1VREo0VDPZ6o9WcyKDajWr9TJMB4oFsMvmRl8q4k9NJv6YdtpUcEb+V/9mzumeL/nfN5NvxGdxH0qtoEZEJwxHUq7o+T+DR8Fy6GAh/0tQpMzxIttrf6yl67oHf8MmV0AOLxzxA64xyUc9XXdE+iH+OlP6QFohhhmqzCa141ovH6zoWi43aEGWZmFGSQn7ZdfvSBk7WPG2m6XY7gP8JxOfo6jjhjvhRhldZ+wctLPsCOPKhUTFIH1gCNSNJH7j7pF6ARB5UlWMiwku+d9tXgb/ptrjMH6NHsw7i7yjwsTilgoV99jnLpsX+Qkb9Xgt7m48vfeNwHUSc5anXNDMsx2Ip2RHioPx5IuTc075I0eFB9e39EpsChYTbU+gRTjyw9N6lJ9669Mn10v+3TLv7j3ztuLArrYtG5vv5O9646kfS2QnqFqhw1jsskI5rwQLLgZXk6YQo13EYagUYnD585K97m6Oe+Z0ViuhJFKjVfzfVAsiwArODqAZMo0TsqO2WSJlD2OgFBDPgyZ/cGZ/NGEE8qw0mbNEAO6BaRqqugAci9GmZXU6JDsrcw6ifT8zA+kJ1/5Y0/Pqx7UzOde5jCEyeyGCweB1VuUx3jSt/sVnNgloG05/9I8AxEcIvUGruh0w8PDZ8MdwfhsPxKDQQc4pWM6KfAA+eJ9LOvVgYWkDwkXDrJ8Owf79/Erf+KRwQr7I4odB3TDii1/tnzl2VU+U9q2V2Lp56nqvao096MWucy5RfwPBLOqt/LxyP1HwkIedFWE7vDSq8tiieNgLsCcd5tbilvDoR9uCPIaX4jAmBEYLOmqOrc/QXdrclOED5i9G+abRU2UdFsiFkSgmQsJ8FvqM3yhjgItCij1l3lcNoJRVq1wqqB3n63g8jBE/fNW4l+G7GXRITMxkZPDllUsw2dr+tTzmWiIYhxr5aGtvGQtwiKM2WC1xNpOGMYztCNp8VgpWK4QA5U3WZgVXZS1QWXjfY06ZwNtfdLdrPaA0aEPHg4kbMq2ePyBpyzAKh0P//PkuhrsYflN1qf7iaq9LGdgcNjnPq4JPhNSwDJcnnSJQnADflynmxXFjkw6u0lgtOoqIwSy6ZKiGz4cVKoVFG6JBtv/ZkevHT1sXWyNw4zwsIFCyzjPFyOGhHYKD0oC0pM1uSFvYGmlZ6MdZbDwZMq8aXa9/gId30Xw7fdDZI7b9Qo5LJFbjfojkeR3XjKFj7kOheo5wiR79Lh7TPXjHv8WC10dfPmmQP9SOslmkt85qcogWGfXdw6SdVG7uvZxq8TIIFhESO7qf5QEXu9PDUlLjNVSSI5PxE9iO14JKmLqovJa3yPzMWpzlp3L+74pcwj3sWfNKKCcIncFAIjq/GolvWAgqYQQfNhgxyGHeVQB9IRYXFQQBRErYqk8J/UGbHz26grAsiT5KJZqzOt22xnTSKtG+2YFnHieHlWpUG0mCeXQqYHiu3EKExEoD8OgvmFk6TZwqvqeX9MYofPELsUKMgMFaBIP81kwlxFZ3n3c3KVvTd0invdV6Agg+FTvYOMAoDtontD3ksQchRGXGY2JgGsFhTm7iUDvSveZghz211TEryuQWjPGVpapOKojzNTiMMuQ2edB2H48QEBNkG4ew4Jen9Hzk8CfuuPz8toBWYeKEleyv2e+OnVFc1eraZ7knYM7zv7fJ1GQ4luwpZIj98gnuGYZ6ywXKAI+30GltzCQ+KMkSSts3Pl/6mBpIKHP6Jv57OKVcueNZcQ88xbtFSLasKietQa9j1JmBBlD6rkBZzkxNkqSRGlxbL1kYGTWUMZjJcebQ9xNbEjjpXx4G3QO4Hkh6GP6mmCJTGSuwEPOzmC/+R6829CsVJ2SsCR7tnWiTjbJriQL2M9PTC6CVzAjdatirXBexFXZWo69TgriHAPCNDUcbzAAAA==";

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

/** One sender's group in the Zone B list: first-seen order, keyed by handle or name. */
export interface XProfileSenderGroup {
  key: string;
  sender: XProfilePendingSender;
  payments: XProfilePendingItem[];
}

/** Groups pending items by sender, preserving first-seen order (handle beats name as the key). */
export function groupPendingBySender(items: XProfilePendingItem[]): XProfileSenderGroup[] {
  const groups = new Map<string, XProfileSenderGroup>();
  for (const item of items) {
    const key = item.sender.handle ? `h:${item.sender.handle.toLowerCase()}` : `n:${item.sender.name.toLowerCase()}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, sender: item.sender, payments: [] };
      groups.set(key, group);
    }
    group.payments.push(item);
  }
  return [...groups.values()];
}

/**
 * Compact sender-group summary: one payment reads "250 USDC", a same-token stack sums exactly to
 * "300 USDC - 3 pending", mixed tokens read "250 USDC + 2 more".
 */
export function formatSenderGroupSummary(payments: XProfilePendingItem[]): string {
  const first = payments[0];
  if (!first) return "";
  if (payments.length === 1) return `${first.amount} ${first.symbol}`;
  const sameSymbol = payments.every((p) => p.symbol === first.symbol);
  if (sameSymbol) {
    // Decimal-safe sum: scale every amount to the longest fraction and add as integers.
    const parts = payments.map((p) => p.amount.split("."));
    const scale = Math.max(...parts.map(([, frac]) => frac?.length ?? 0));
    let sum = 0n;
    let allFinite = true;
    for (const [int, frac] of parts) {
      const padded = (frac ?? "").padEnd(scale, "0");
      const digits = `${int ?? ""}${padded}`;
      if (!/^-?[0-9]+$/.test(digits) || int === undefined || int === "") {
        allFinite = false;
        break;
      }
      sum += BigInt(digits);
    }
    if (allFinite) {
      const negative = sum < 0n;
      const digits = (negative ? -sum : sum).toString().padStart(scale + 1, "0");
      const intPart = digits.slice(0, digits.length - scale) || "0";
      const fracPart = scale > 0 ? digits.slice(digits.length - scale).replace(/0+$/, "") : "";
      const sumStr = `${negative ? "-" : ""}${intPart}${fracPart ? `.${fracPart}` : ""}`;
      return `${sumStr} ${first.symbol} · ${payments.length} pending`;
    }
  }
  return `${first.amount} ${first.symbol} + ${payments.length - 1} more`;
}

/** "just now" / "30m ago" / "2h ago" / "3d ago"; null when the timestamp is missing or unparseable. */
export function formatCompactRelativeTime(iso: string | null, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const diff = nowMs - ms;
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** "Exp 6d" / "Exp 12h" / "Exp <1h"; null when missing, unparseable, or already past. */
export function formatCompactExpiry(iso: string | null, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const diff = ms - nowMs;
  if (diff <= 0) return null;
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 1) return "Exp <1h";
  if (hours < 24) return `Exp ${hours}h`;
  return `Exp ${Math.floor(hours / 24)}d`;
}

/**
 * The Fazer orb avatar as inline SVG, same artwork as orb-notifications.ts: a 400x400 viewBox,
 * two radial gradients, and the rotated eye pair. `uid` must be unique per rendered instance -
 * in Chromium url(#id) resolves to the first match in the shadow root, so shared <defs> IDs
 * would make later avatars paint with the first one's (or a hidden element's) gradients.
 */
export function fazerOrbAvatarSvg(presetKey: OrbAvatarPresetKey, uid: string): SVGSVGElement {
  const preset = FAZER_ORB_AVATAR_PRESETS[presetKey] ?? FAZER_ORB_AVATAR_PRESETS["fazer-blue"];
  const bgId = `fz-av-bg-${uid}`;
  const spId = `fz-av-sp-${uid}`;
  const stop = (offset: string, color: string): SVGStopElement =>
    svgEl("stop", { offset, "stop-color": color });
  return svgEl(
    "svg",
    { viewBox: "0 0 400 400", fill: "none", "aria-hidden": "true" },
    svgEl(
      "defs",
      {},
      svgEl("radialGradient", { id: bgId, cx: "50%", cy: "50%", r: "70%" }, stop("0%", preset.bg[0]), stop("100%", preset.bg[1])),
      svgEl(
        "radialGradient",
        { id: spId, cx: "38%", cy: "42%", r: "62%" },
        stop("0%", preset.sphere[0]),
        stop("55%", preset.sphere[1]),
        stop("85%", preset.sphere[2]),
        stop("100%", preset.sphere[3]),
      ),
    ),
    svgEl("rect", { width: "400", height: "400", fill: `url(#${bgId})` }),
    svgEl("circle", { cx: "160", cy: "275", r: "235", fill: `url(#${spId})` }),
    svgEl(
      "g",
      { transform: "rotate(35 150 200)" },
      svgEl("rect", { x: "75", y: "145", width: "46", height: "98", rx: "23", fill: preset.eye }),
      svgEl("rect", { x: "155", y: "115", width: "46", height: "92", rx: "23", fill: preset.eye }),
    ),
  );
}

/** The official USDC mark (blue circle + white glyph) as inline SVG - crisp at any chip size, zero fetches. */
export function usdcIconSvg(size: number): SVGSVGElement {
  return svgEl(
    "svg",
    { viewBox: "0 0 96 96", width: String(size), height: String(size), fill: "none", "aria-hidden": "true" },
    svgEl("path", {
      d: "M48 95C73.9574 95 95 73.9574 95 48C95 22.0426 73.9574 1 48 1C22.0426 1 1 22.0426 1 48C1 73.9574 22.0426 95 48 95Z",
      fill: "#0B53BF",
    }),
    svgEl("path", {
      d: "M56.4609 13.7778V19.8291C68.5341 23.4716 77.3759 34.6928 77.3759 47.9997C77.3759 61.3066 68.5341 72.5278 56.4609 76.1703V82.2216C71.8534 78.4616 83.2509 64.5672 83.2509 47.9997C83.2509 31.4322 71.8534 17.5378 56.4609 13.7778Z",
      fill: "white",
    }),
    svgEl("path", {
      d: "M18.625 47.9997C18.625 34.6928 27.4669 23.4716 39.54 19.8291V13.7778C24.1475 17.5378 12.75 31.4322 12.75 47.9997C12.75 64.5672 24.1475 78.4616 39.54 82.2216V76.1703C27.4669 72.5572 18.625 61.3066 18.625 47.9997Z",
      fill: "white",
    }),
    svgEl("path", {
      d: "M60.6319 54.5506C60.6319 42.5362 41.8025 47.4713 41.8025 40.8325C41.8025 38.4531 43.7119 36.9256 47.3544 36.9256C51.7019 36.9256 53.2 39.0406 53.67 41.89H59.6625C59.1279 36.5426 56.0588 33.1662 50.9382 32.1604V27.4375H45.0632V31.9918C39.4534 32.7062 35.9275 35.973 35.9275 40.8325C35.9275 52.9056 54.7863 48.3819 54.7863 54.9031C54.7863 57.3706 52.4069 59.0156 48.3825 59.0156C43.1244 59.0156 41.3913 56.695 40.745 53.4931H34.8994C35.2781 59.3502 38.8897 63.0159 45.0632 63.9307V68.5625H50.9382V63.9923C56.9633 63.2139 60.6319 59.7089 60.6319 54.5506Z",
      fill: "white",
    }),
  );
}

/** A crisp external-link arrow (arrow-up-right), same stroke language as X's own icons. */
function externalLinkIcon(size: number): SVGSVGElement {
  return svgEl(
    "svg",
    { viewBox: "0 0 24 24", width: String(size), height: String(size), fill: "none", "aria-hidden": "true" },
    svgEl("line", { x1: "7", y1: "17", x2: "17", y2: "7", stroke: "currentColor", "stroke-width": "2.2", "stroke-linecap": "round" }),
    svgEl("polyline", { points: "7 7 17 7 17 17", stroke: "currentColor", "stroke-width": "2.2", "stroke-linecap": "round", "stroke-linejoin": "round" }),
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

const X_USER_ID_IN_ATTR = /^\d{1,19}$/;
const FOLLOW_TESTID = /^(\d{1,19})-(follow|unfollow)$/;
const USER_LINK = /\/i\/user\/(\d{1,19})(?:[/?#]|$)/;

/**
 * The profile's numeric X user ID, harvested only from sources tied to THIS handle so a stale
 * SPA page can never hand us the previous profile's ID: a handle-verified ld+json block first,
 * then the follow/unfollow button's data-testid and the /i/user/ link inside the verified
 * profile header region (up to but not past the tablist or the first article). Null when no
 * source has hydrated yet - callers may legitimately retry on the next mutation.
 */
export function extractXUserIdFromDom(doc: Document, handle: string): string | null {
  const want = handle.toLowerCase();
  for (const script of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
    let json: unknown;
    try {
      json = JSON.parse(script.textContent ?? "");
    } catch {
      continue;
    }
    const candidates = Array.isArray(json) ? json : [json];
    for (const root of candidates) {
      if (typeof root !== "object" || root === null) continue;
      const nodes = [root, (root as Record<string, unknown>).mainEntity, (root as Record<string, unknown>).author];
      for (const node of nodes) {
        if (typeof node !== "object" || node === null) continue;
        const rec = node as Record<string, unknown>;
        const name = typeof rec.additionalName === "string" ? rec.additionalName : typeof rec.alternateName === "string" ? rec.alternateName : null;
        // X emits the bare handle ("base") while some producers add the @: normalize both.
        if (name?.trim().replace(/^@/, "").toLowerCase() !== want) continue;
        const id = rec.identifier;
        if (typeof id === "string" && X_USER_ID_IN_ATTR.test(id)) return id;
        if (typeof id === "object" && id !== null) {
          const value = (id as Record<string, unknown>).value;
          if (typeof value === "string" && X_USER_ID_IN_ATTR.test(value)) return value;
        }
      }
    }
  }

  const nameBlock = findProfileNameBlock(doc, handle);
  if (!nameBlock) return null;
  // The verified header region: climb while the parent still excludes the profile tablist and
  // the first article, so buttons/links deeper in the timeline can never leak in.
  let region: Element = nameBlock;
  while (region.parentElement && !region.parentElement.querySelector('article, [role="tablist"]')) {
    region = region.parentElement;
  }
  for (const el of Array.from(region.querySelectorAll("[data-testid]"))) {
    const match = FOLLOW_TESTID.exec(el.getAttribute("data-testid") ?? "");
    if (match) return match[1]!;
  }
  for (const link of Array.from(region.querySelectorAll('a[href*="/i/user/"]'))) {
    const match = USER_LINK.exec(link.getAttribute("href") ?? "");
    if (match) return match[1]!;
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
.acc-chips img { width: 15px; height: 15px; border-radius: 4px; display: block; border: 1.5px solid ${theme.card}; }
.acc-chips img + img { margin-left: -5px; }
.acc-body { position: relative; display: flex; flex-direction: column; gap: 12px; padding: 8px 0 8px 36px; }
.acc-body[hidden] { display: none; }
.rail { position: absolute; left: 9px; top: -2px; bottom: 16px; border-left: 2px dotted ${theme.dark ? "rgba(255,255,255,0.18)" : "rgba(15,20,25,0.18)"}; }
.acc-row { display: flex; align-items: center; gap: 12px; min-width: 0; border-radius: 12px; padding: 4px 8px 4px 4px; margin: -4px -8px -4px -4px; transition: background-color 140ms; }
.acc-row:hover { background: ${theme.dark ? "rgba(255,255,255,0.04)" : "rgba(15,20,25,0.04)"}; }
.acc-chain { width: 32px; height: 32px; border-radius: 8px; flex: 0 0 auto; display: block; box-shadow: 0 0 0 1px ${theme.border}; }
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
.mark { display: grid; place-items: center; width: 18px; height: 18px; color: #4d4dff; flex: 0 0 auto; margin-left: 5px; order: 1; }
.mark svg { width: 12px; height: 12px; }
.muted-pill {
  display: inline-flex; align-items: center; gap: 6px; max-width: 340px; padding: 2px 0; ${SHARED_FONT}
}
.muted-text { font-size: 15px; font-weight: 400; line-height: 20px; color: ${theme.muted}; white-space: nowrap; }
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
.head { position: relative; display: flex; align-items: center; gap: 6px; padding: 12px 16px 10px; }
.brand-plain { font-size: 12.5px; font-weight: 400; color: ${theme.muted}; line-height: 18px; letter-spacing: 0.01em; }
.brand-mark { display: grid; place-items: center; width: 25px; height: 25px; flex: 0 0 auto; }
.brand-mark img { width: 25px; height: 25px; display: block; }
.brand-name { font-size: 15.5px; font-weight: 700; color: ${headColor}; line-height: 20px; letter-spacing: -0.01em; }
.list { display: flex; flex-direction: column; max-height: 420px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: ${theme.dark ? "rgba(255,255,255,0.2)" : "rgba(15,20,25,0.2)"} transparent; padding: 2px 0 6px; }
.sender { cursor: pointer; user-select: none; transition: background-color 150ms; }
.sender:hover { background: ${theme.dark ? "rgba(255,255,255,0.03)" : "rgba(15,20,25,0.025)"}; }
.sender-row { display: flex; align-items: center; gap: 10px; padding: 8px 16px; }
.pfp { width: 40px; height: 40px; border-radius: 50%; overflow: hidden; flex: 0 0 auto; box-shadow: 0 0 0 1px ${theme.dark ? "rgba(255,255,255,0.1)" : "rgba(15,20,25,0.08)"}; }
.pfp svg { width: 100%; height: 100%; display: block; }
.sender-text { min-width: 0; flex: 1; }
.sender-line1 { display: flex; align-items: baseline; gap: 5px; min-width: 0; line-height: 18px; }
.sender-name { font-size: 14px; font-weight: 500; color: ${theme.ink}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sender-handle { font-size: 14px; font-weight: 400; color: ${theme.muted}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; }
.sender-meta { font-size: 14px; font-weight: 600; color: ${theme.ink}; line-height: 19px; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; letter-spacing: -0.01em; }
.chips { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.chip { width: 24px; height: 24px; border-radius: 50%; overflow: hidden; display: grid; place-items: center; flex: 0 0 auto; box-shadow: 0 0 0 1px ${theme.dark ? "rgba(255,255,255,0.1)" : "rgba(15,20,25,0.08)"}; }
.chip svg, .chip img { width: 100%; height: 100%; display: block; object-fit: cover; }
.plus { font-size: 13px; font-weight: 600; margin: 0 2px; color: ${theme.muted}; }
.chev-wrap { display: grid; place-items: center; width: 15px; height: 15px; margin-left: 6px; color: ${theme.muted}; flex: 0 0 auto; transition: transform 180ms ease; }
.sender.open .chev-wrap { transform: rotate(180deg); }
.payments { overflow: hidden; }
.payments[hidden] { display: none; }
.tree { margin: 0 16px 8px 35px; padding-left: 15px; border-left: 2px dotted ${theme.dark ? "rgba(255,255,255,0.15)" : "rgba(15,20,25,0.15)"}; }
.pay { display: flex; align-items: center; gap: 10px; padding: 8px 8px; border-radius: 10px; transition: background-color 150ms; }
.pay:hover { background: ${theme.dark ? "rgba(255,255,255,0.04)" : "rgba(15,20,25,0.03)"}; }
.token { width: 28px; height: 28px; border-radius: 50%; overflow: hidden; flex: 0 0 auto; display: grid; place-items: center; box-shadow: 0 0 0 1px ${theme.dark ? "rgba(255,255,255,0.08)" : "rgba(15,20,25,0.06)"}; }
.token svg, .token img { width: 100%; height: 100%; display: block; object-fit: cover; }
.ibadge { width: 100%; height: 100%; display: grid; place-items: center; font-weight: 700; color: #fff; background: ${theme.muted}; }
.pay-text { min-width: 0; flex: 1; }
.pay-line1 { display: flex; align-items: baseline; gap: 5px; }
.amt { font-size: 13.5px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; color: ${theme.ink}; }
.sym { font-size: 11.5px; font-weight: 600; color: ${theme.muted}; }
.pay-line2 { font-size: 12.5px; line-height: 16px; margin-top: 1.5px; color: ${theme.muted}; }
@keyframes fazer-testnet-type {
  0% { max-width: 0; opacity: 0; border-right-color: transparent; }
  0.5% { max-width: 0; opacity: 1; border-right-color: currentColor; }
  7% { max-width: 7.4ch; opacity: 1; border-right-color: currentColor; }
  31% { max-width: 7.4ch; opacity: 1; border-right-color: currentColor; }
  38% { max-width: 0; opacity: 1; border-right-color: currentColor; }
  38.5%, 100% { max-width: 0; opacity: 0; border-right-color: transparent; }
}
.mode-pill {
  display: inline-block; overflow: hidden; white-space: nowrap; vertical-align: middle; flex: 0 0 auto;
  margin-left: 3px; padding-right: 1px; font-size: 10.5px; font-weight: 500; line-height: 14px;
  letter-spacing: 0.02em; color: ${theme.muted}; background: transparent; border: none;
  border-right: 1px solid transparent;
  animation: fazer-testnet-type 8.2s steps(7, end) infinite;
}
@media (prefers-reduced-motion: reduce) {
  .mode-pill { animation: none; max-width: none; opacity: 0.85; border-right: none; }
}
.token-wrap { position: relative; display: inline-flex; flex: 0 0 auto; }
.chain-badge {
  position: absolute; right: -3px; bottom: -3px; width: 12px; height: 12px; border-radius: 50%;
  border: 1.5px solid ${theme.card}; display: block; object-fit: cover; background: ${theme.card};
}
.status-pill {
  display: inline-flex; align-items: center; flex: 0 0 auto;
  padding: 3px 8px; border-radius: 9999px; white-space: nowrap;
  font-size: 11px; font-weight: 600; line-height: 14px;
  color: ${theme.muted};
  background: ${theme.dark ? "rgba(255,255,255,0.05)" : "rgba(15,20,25,0.04)"};
  border: 1px solid ${theme.border};
}
.expand-toggle {
  all: unset; box-sizing: border-box; cursor: pointer; user-select: none;
  display: flex; align-items: center; justify-content: center; gap: 5px; align-self: center;
  margin: 4px 0 2px; padding: 6px 14px; border-radius: 9999px;
  font-size: 12.5px; font-weight: 600; line-height: 16px; color: ${theme.muted};
  border: 1px solid ${theme.border};
  transition: background-color 150ms, color 150ms;
}
.expand-toggle:hover { background: ${theme.dark ? "rgba(255,255,255,0.04)" : "rgba(15,20,25,0.035)"}; color: ${theme.ink}; }
.expand-toggle svg { width: 14px; height: 14px; display: block; }
.claim-link {
  display: flex; align-items: center; gap: 6px; padding: 10px 16px 12px; margin-top: 2px;
  font-size: 14px; font-weight: 400; color: ${theme.accent}; text-decoration: none; transition: background-color 150ms;
}
.claim-link:hover { background: ${theme.dark ? "rgba(255,255,255,0.03)" : "rgba(15,20,25,0.025)"}; }
.claim-link svg { width: 14px; height: 14px; }
.pill { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 14px 16px 22px; }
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

export interface XProfileWidgetHandle {
  place(): void;
  teardown(): void;
  /** Switches the widget to a different network mode: clears the current payload and re-fetches under the new mode. */
  setNetworkMode(mode: XProfileNetworkMode): void;
  /** Sign-in flips: signed-out removes both zones and fires zero requests; signing back in re-mounts. */
  setSignedIn(signedIn: boolean): void;
  /** A payment/claim/refund just settled: drops this profile's data and re-fetches past every cache. */
  invalidate(opts?: { handle?: string | null; force?: boolean }): void;
}

export function createXProfileWidget(deps: XProfileWidgetDeps): XProfileWidgetHandle {
  const webOrigin = deps.webOrigin ?? "https://fazer.pro";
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
  // The verified numeric ID for the current handle, when the DOM has proven it.
  let xUserId: string | null = null;
  // The active network never comes from the payload: it is the extension's own mode, so a stale
  // cached answer can never paint the wrong network's badge onto a current render.
  let networkMode: XProfileNetworkMode = deps.getNetworkMode?.() ?? "mainnet";
  // Monotonic fetch ticket: navigation, mode switches, and newer fetches all bump it so an
  // in-flight answer that arrives late can never overwrite what replaced it.
  let fetchSeq = 0;
  // One-shot bypass flag armed by invalidate(): the very next fetch must skip the worker's caches.
  let pendingForceFetch = false;
  let fetchedWithId = false;
  let refetchedWithId = false;
  let idTimer: ReturnType<typeof setTimeout> | null = null;
  // The navigation debounce: rapid profile hops (@a -> @b -> @c) settle for one quiet 300ms
  // window before the first fetch, so mid-hop profiles never hit the network at all.
  let navTimer: ReturnType<typeof setTimeout> | null = null;
  const navDebounceMs = deps.navDebounceMs ?? X_PROFILE_NAV_DEBOUNCE_MS;
  const signedInProbe = deps.isSignedIn ?? (() => true);
  let signedIn = signedInProbe();
  // Zone B expansion state is pure DOM state per profile view; resets on every navigation.
  const expandedSenders = new Set<string>();
  // Zone B lists 5 senders by default and expands to the 10-item cap in place.
  let showAllPending = false;
  let avatarSeq = 0;

  function clearIdTimer(): void {
    if (idTimer !== null) {
      clearTimeout(idTimer);
      idTimer = null;
    }
  }

  function clearNavTimer(): void {
    if (navTimer !== null) {
      clearTimeout(navTimer);
      navTimer = null;
    }
  }

  async function ensureData(next: string, opts?: { refresh?: boolean }): Promise<void> {
    // refresh=true runs beside the visible payload (stale-while-revalidate): nothing on screen
    // may blank while the fresh answer is in flight, and a failed refresh keeps the old one.
    if (!opts?.refresh && (asking || data || failed)) return;
    const seq = ++fetchSeq;
    const modeAtStart = networkMode;
    const withId = xUserId !== null;
    asking = true;
    const force = pendingForceFetch;
    pendingForceFetch = false;
    try {
      const result = await deps.sendRequest(next, xUserId, modeAtStart, force);
      // A navigation, a mode switch, or a newer fetch while this one was in flight must never
      // paint its stale payload over the current render.
      if (handle !== next || networkMode !== modeAtStart || seq !== fetchSeq) return;
      if (result?.ok && result.payload) {
        data = result.payload;
        failed = false;
        fetchedWithId = withId;
      } else if (!data) {
        // A transient miss during a background refresh never wipes a valid payload off screen.
        failed = true;
      }
    } catch {
      if (handle === next && !data) failed = true;
    } finally {
      if (seq === fetchSeq) asking = false;
    }
    if (handle === next && networkMode === modeAtStart && seq === fetchSeq) place();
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
    const rows: { chain: string; address: string; icon: string; mode: XProfileNetworkMode }[] = [];
    if (data.addresses.baseMainnet) rows.push({ chain: "Base Mainnet", address: data.addresses.baseMainnet, icon: BASE_CHAIN_ICON_URI, mode: "mainnet" });
    if (data.addresses.arcTestnet) rows.push({ chain: "Arc Testnet", address: data.addresses.arcTestnet, icon: ARC_CHAIN_ICON_URI, mode: "testnet" });
    // The active network's address leads so the pill reads as one network's card, not a mix.
    rows.sort((a, b) => (a.mode === networkMode ? -1 : 0) - (b.mode === networkMode ? -1 : 0));
    if (rows.length === 0) {
      // Linked but unpublished wallet: the same flat "Fazer Verified" row, not expandable.
      const flat = document.createElement("div");
      flat.className = "acc-head";
      flat.style.cursor = "default";
      const mark = document.createElement("span");
      mark.className = "acc-mark";
      mark.append(fazerMark(16));
      const title = document.createElement("span");
      title.className = "acc-title";
      title.textContent = "Fazer Verified";
      flat.append(mark, title);
      zoneARoot.append(flat);
      return;
    }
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
    const plain = document.createElement("span");
    plain.className = "brand-plain";
    plain.textContent = "Powered By";
    const mark = document.createElement("span");
    mark.className = "brand-mark";
    const markImg = document.createElement("img");
    markImg.src = theme.dark ? FAZER_MARK_ON_DARK_URI : FAZER_MARK_ON_LIGHT_URI;
    markImg.alt = "";
    mark.append(markImg);
    const brand = document.createElement("span");
    brand.className = "brand-name";
    brand.textContent = "Fazer";
    head.append(plain, mark, brand);
    if (networkMode === "testnet") head.append(modePill("Testnet"));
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
      card.append(renderPendingList());
      card.append(claimFooter());
    }
    zoneBRoot.append(card);
  }

  /** One token badge at `size` px: the real USDC mark for USDC, the orb icon for known tickers, else a letter tile. */
  function tokenIconEl(item: XProfilePendingItem, size: number, className: "chip" | "token"): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = className;
    if (item.symbol.toUpperCase() === "USDC") {
      wrap.append(usdcIconSvg(size));
      return wrap;
    }
    const uri = tokenIconDataUri(item.symbol);
    if (uri) {
      const img = document.createElement("img");
      img.src = uri;
      img.alt = "";
      wrap.append(img);
      return wrap;
    }
    const badge = document.createElement("span");
    badge.className = "ibadge";
    badge.style.fontSize = `${Math.max(9, Math.round(size * 0.45))}px`;
    badge.textContent = (item.symbol.trim()[0] ?? "?").toUpperCase();
    wrap.append(badge);
    return wrap;
  }

  /** A subtle mode tag used by both zones so testnet payments can never be read as real USDC. */
  function modePill(label: string): HTMLElement {
    const pill = document.createElement("span");
    pill.className = "mode-pill";
    pill.textContent = label;
    return pill;
  }

  /** The token icon with the active network's chain badge overlaid at the bottom-right corner. */
  function badgedTokenEl(item: XProfilePendingItem, size: number, className: "chip" | "token"): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "token-wrap";
    wrap.append(tokenIconEl(item, size, className));
    const badge = document.createElement("img");
    badge.className = "chain-badge";
    badge.src = networkMode === "testnet" ? ARC_CHAIN_ICON_URI : BASE_CHAIN_ICON_URI;
    badge.alt = "";
    wrap.append(badge);
    return wrap;
  }

  /** The expanded detail rows under one sender: dotted rail, one row per payment. */
  function paymentRows(group: XProfileSenderGroup): HTMLElement {
    const tree = document.createElement("div");
    tree.className = "tree";
    const now = Date.now();
    for (const item of group.payments) {
      const row = document.createElement("div");
      row.className = "pay";
      row.append(badgedTokenEl(item, 28, "token"));
      const text = document.createElement("span");
      text.className = "pay-text";
      const line1 = document.createElement("span");
      line1.className = "pay-line1";
      const amt = document.createElement("span");
      amt.className = "amt";
      amt.textContent = item.amount;
      const sym = document.createElement("span");
      sym.className = "sym";
      sym.textContent = item.symbol;
      line1.append(amt, sym);
      const line2 = document.createElement("span");
      line2.className = "pay-line2";
      const parts: (string | HTMLElement)[] = [];
      const sent = formatCompactRelativeTime(item.createdAt, now);
      if (sent) parts.push(sent);
      const expiry = formatCompactExpiry(item.expiresAt, now);
      if (expiry) parts.push(expiry);
      parts.forEach((part, index) => {
        if (index > 0) line2.append(" · ");
        line2.append(part);
      });
      text.append(line1, line2);
      row.append(text);
      const status = document.createElement("span");
      status.className = "status-pill";
      status.textContent = "Unclaimed";
      row.append(status);
      tree.append(row);
    }
    return tree;
  }

  /**
   * The pending > 0 body: one collapsible row per sender group inside a bounded scroll list.
   * Expansion is a pure DOM toggle - it never re-renders and never asks the worker for anything.
   */
  function renderPendingList(): HTMLElement {
    const list = document.createElement("div");
    list.className = "list";
    const allItems = data?.pendingItems ?? [];
    const visibleItems = allItems.slice(0, showAllPending ? X_PROFILE_MAX_PENDING : X_PROFILE_DEFAULT_VISIBLE_PENDING);
    for (const group of groupPendingBySender(visibleItems)) {
      const block = document.createElement("div");
      block.className = "sender";
      const open = expandedSenders.has(group.key);
      if (open) block.classList.add("open");

      const row = document.createElement("div");
      row.className = "sender-row";
      const pfp = document.createElement("span");
      pfp.className = "pfp";
      pfp.append(fazerOrbAvatarSvg(resolveOrbAvatarPreset(group.sender.avatar, group.sender.handle ?? group.sender.name), `zb-${avatarSeq++}`));
      const text = document.createElement("span");
      text.className = "sender-text";
      const line1 = document.createElement("span");
      line1.className = "sender-line1";
      const name = document.createElement("span");
      name.className = "sender-name";
      name.textContent = group.sender.name;
      line1.append(name);
      if (group.sender.handle) {
        const handleEl = document.createElement("span");
        handleEl.className = "sender-handle";
        handleEl.textContent = `@${group.sender.handle}`;
        line1.append(handleEl);
      }
      const meta = document.createElement("span");
      meta.className = "sender-meta";
      meta.textContent = formatSenderGroupSummary(group.payments);
      text.append(line1, meta);
      const right = document.createElement("span");
      right.className = "chips";
      for (const item of group.payments.slice(0, 2)) right.append(badgedTokenEl(item, 24, "chip"));
      if (group.payments.length > 2) {
        const plus = document.createElement("span");
        plus.className = "plus";
        plus.textContent = "+";
        right.append(plus);
      }
      const chev = document.createElement("span");
      chev.className = "chev-wrap";
      chev.append(chevronIcon(15, false));
      row.append(pfp, text, right, chev);

      const payments = document.createElement("div");
      payments.className = "payments";
      if (!open) payments.setAttribute("hidden", "");
      payments.append(paymentRows(group));

      block.append(row, payments);
      block.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const nowOpen = !block.classList.contains("open");
        block.classList.toggle("open", nowOpen);
        if (nowOpen) {
          expandedSenders.add(group.key);
          payments.removeAttribute("hidden");
        } else {
          expandedSenders.delete(group.key);
          payments.setAttribute("hidden", "");
        }
      });
      list.append(block);
    }
    if (allItems.length > X_PROFILE_DEFAULT_VISIBLE_PENDING) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "expand-toggle";
      toggle.setAttribute("aria-expanded", showAllPending ? "true" : "false");
      const label = document.createElement("span");
      label.textContent = showAllPending
        ? "Show less"
        : `Show ${allItems.length - X_PROFILE_DEFAULT_VISIBLE_PENDING} more`;
      toggle.append(label, chevronIcon(14, showAllPending));
      toggle.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        showAllPending = !showAllPending;
        renderSig = "";
        render();
      });
      list.append(toggle);
    }
    return list;
  }

  /** The always-visible deep link at the bottom of the card. */
  function claimFooter(): HTMLElement {
    const link = document.createElement("a");
    link.className = "claim-link";
    if (data?.hasMore && handle) {
      const url = new URL("/claim", webOrigin);
      url.searchParams.set("platform", "x");
      url.searchParams.set("handle", handle);
      link.href = url.toString();
    } else {
      link.href = new URL("/claim", webOrigin).toString();
    }
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const text = document.createElement("span");
    text.textContent = data?.hasMore
      ? `${data.pendingCountDisplay} pending · View all on Fazer`
      : "Claim on Fazer";
    link.append(text, externalLinkIcon(14));
    return link;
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
    // Digest the item data itself (length + edges) so a same-count data change still re-renders.
    const firstItem = data.pendingItems[0];
    const lastItem = data.pendingItems[data.pendingItems.length - 1];
    const pendingDigest = [
      data.pendingItems.length,
      firstItem && [firstItem.amount, firstItem.symbol, firstItem.sender.name, firstItem.sender.handle].join(":"),
      lastItem && [lastItem.amount, lastItem.symbol, lastItem.sender.name, lastItem.sender.handle].join(":"),
    ].join("/");
    const sig = [theme.signature, look.signature, networkMode, data.connected, data.isPrivate, data.pendingCount, data.hasMore, data.pendingCountDisplay, showAllPending, pendingDigest, data.addresses.baseMainnet, data.addresses.arcTestnet].join("|");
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
    // Signed out of Fazer: the widget mounts nothing and fetches nothing - the orb owns that state.
    if (!signedIn) {
      fetchSeq += 1;
      handle = null;
      data = null;
      failed = false;
      asking = false;
      renderSig = "";
      zoneBPrecise = false;
      expandedSenders.clear();
      showAllPending = false;
      xUserId = null;
      clearIdTimer();
      clearNavTimer();
      zoneAHost.remove();
      zoneBHost.remove();
      return;
    }
    const current = xProfileHandleFromPath(location.pathname);
    if (!current) {
      if (handle !== null) {
        fetchSeq += 1;
        handle = null;
        data = null;
        failed = false;
        renderSig = "";
        zoneBPrecise = false;
        expandedSenders.clear();
        showAllPending = false;
        xUserId = null;
        clearIdTimer();
        clearNavTimer();
      }
      zoneAHost.remove();
      zoneBHost.remove();
      return;
    }
    if (current !== handle) {
      fetchSeq += 1;
      handle = current;
      data = null;
      failed = false;
      renderSig = "";
      zoneBPrecise = false;
      zoneAExpanded = false;
      expandedSenders.clear();
      showAllPending = false;
      zoneAHost.remove();
      zoneBHost.remove();
      clearIdTimer();
      clearNavTimer();
      xUserId = extractXUserIdFromDom(document, current);
      fetchedWithId = false;
      refetchedWithId = false;
      // One quiet window per profile hop: rapid navigation cancels the previous debounce so only
      // the settled destination ever reaches ensureData.
      navTimer = setTimeout(() => {
        navTimer = null;
        if (!signedIn || handle !== current || data || failed || asking) return;
        xUserId = extractXUserIdFromDom(document, current);
        if (xUserId !== null) {
          void ensureData(current);
        } else {
          // X lazy-hydrates the profile header and ld+json on SPA nav: give it a moment before
          // firing a bare handle fetch, so we rarely have to answer without the numeric ID.
          idTimer = setTimeout(() => {
            idTimer = null;
            if (!signedIn || handle !== current || data || failed || asking) return;
            xUserId = extractXUserIdFromDom(document, current);
            void ensureData(current);
          }, 1500);
        }
      }, navDebounceMs);
      return;
    }
    // Same profile across tab switches: no re-asking, only re-anchoring and theme follow.
    render();
    anchorZones();
    // A late-resolved user ID upgrades a pending fetch; while the debounce or the grace timer is
    // still armed we hold the bare fetch so the first request can carry the ID.
    if (navTimer === null && !data && !failed && !asking) {
      const found = extractXUserIdFromDom(document, current);
      if (found !== null && xUserId === null) {
        xUserId = found;
        clearIdTimer();
      }
      if (found !== null || idTimer === null) void ensureData(current);
    }
    // The earlier answer was a no-ID miss on an unlinked-looking profile and the real ID just
    // hydrated: re-ask once with it so connected/pending resolve correctly.
    if (data && data.connected === false && !fetchedWithId && !refetchedWithId) {
      const found = extractXUserIdFromDom(document, current);
      if (found !== null) {
        refetchedWithId = true;
        xUserId = found;
        failed = false;
        // Stale-while-revalidate: the no-ID payload stays on screen until the ID-scoped one lands.
        void ensureData(current, { refresh: true });
      }
    }
  }

  return {
    place,
    invalidate(opts?: { handle?: string | null; force?: boolean }) {
      // A scoped invalidation for a different profile must never clear this one's render.
      if (opts?.handle && handle !== null && opts.handle.toLowerCase() !== handle) return;
      if (opts?.handle && handle === null) return;
      // Stale-while-revalidate in place: Zone A and Zone B keep showing the last payload while
      // the forced fetch lands, so a settled payment never flickers the card off and back on.
      failed = false;
      pendingForceFetch = opts?.force !== false;
      if (handle !== null) void ensureData(handle, { refresh: true });
      else place();
    },
    setNetworkMode(mode: XProfileNetworkMode) {
      const next = mode === "testnet" ? "testnet" : "mainnet";
      if (next === networkMode) return;
      networkMode = next;
      fetchSeq += 1;
      // Drop everything tied to the old mode: the next place() re-fetches through the
      // mode-scoped worker cache, so a testnet answer can never paint under mainnet.
      data = null;
      failed = false;
      asking = false;
      renderSig = "";
      zoneBPrecise = false;
      zoneAExpanded = false;
      expandedSenders.clear();
      showAllPending = false;
      zoneAHost.remove();
      zoneBHost.remove();
      place();
    },
    setSignedIn(next: boolean) {
      const flag = next === true && signedInProbe();
      if (flag === signedIn) return;
      signedIn = flag;
      if (!flag) {
        // Signing out unmounts both zones and cancels every pending timer: zero requests.
        fetchSeq += 1;
        handle = null;
        data = null;
        failed = false;
        asking = false;
        renderSig = "";
        zoneBPrecise = false;
        zoneAExpanded = false;
        expandedSenders.clear();
        showAllPending = false;
        xUserId = null;
        clearIdTimer();
        clearNavTimer();
        zoneAHost.remove();
        zoneBHost.remove();
        return;
      }
      // Signing back in re-mounts through the normal place() path - no reload needed.
      place();
    },
    teardown() {
      clearIdTimer();
      clearNavTimer();
      zoneAHost.remove();
      zoneBHost.remove();
      handle = null;
      data = null;
    },
  };
}

/** The worker message shape the content script sends for one handle. */
export function xProfileFetchMessage(
  handle: string,
  xUserId?: string | null,
  networkMode: XProfileNetworkMode = "mainnet",
  force = false,
): { type: typeof X_PROFILE_FETCH_MESSAGE; handle: string; xUserId?: string; networkMode: XProfileNetworkMode; force?: boolean } {
  const base = { type: X_PROFILE_FETCH_MESSAGE, handle, networkMode, ...(force ? { force: true } : {}) };
  return xUserId ? { ...base, xUserId } : base;
}
