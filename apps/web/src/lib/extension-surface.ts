"use client";

import { useSyncExternalStore } from "react";

/**
 * Which extension frame the user is inside, when they are: the toolbar popup, the floating window
 * on X, or Chrome's side panel. The surface arrives as `?surface=` on `/panel` and must survive
 * every in-frame navigation after it - otherwise one tap on a full-page link (/claim, /instantclaim,
 * /refunds, /wallet) silently drops the frame into the plain mobile web UI.
 *
 * Two layers keep it alive: links propagate the query param explicitly (see `withSurface`), and as
 * a guard `/panel` remembers the surface in sessionStorage, which is scoped to this tab, so even a
 * bare `router.push("/instantclaim")` inside the frame can still tell it is in the extension. The
 * mobile web app never sets the key, so nothing outside the extension is affected.
 */
export type ExtensionSurface = "popup" | "float" | "sidepanel";

const STORAGE_KEY = "fazer-extension-surface";

function parseSurface(value: string | null): ExtensionSurface | null {
  return value === "popup" || value === "float" || value === "sidepanel" ? value : null;
}

/** The surface in the current URL, if any. */
export function surfaceFromLocation(search: string): ExtensionSurface | null {
  return parseSurface(new URLSearchParams(search).get("surface"));
}

/** `/panel` calls this when it loads inside the extension, arming the guard for this tab. */
export function rememberExtensionSurface(surface: ExtensionSurface): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, surface);
  } catch {
    // Storage can be unavailable in locked-down contexts; the query-param layer still works.
  }
}

/**
 * The active extension surface, client-side only: the URL's param first, then the remembered guard.
 * Returns null during SSR and anywhere outside the extension.
 */
export function currentExtensionSurface(): ExtensionSurface | null {
  if (typeof window === "undefined") return null;
  const fromUrl = surfaceFromLocation(window.location.search);
  if (fromUrl) return fromUrl;
  try {
    return parseSurface(sessionStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

const emptySubscribe = () => () => {};

/** The active surface as a hook: null on the server and outside the extension. */
export function useExtensionSurface(): ExtensionSurface | null {
  return useSyncExternalStore(emptySubscribe, currentExtensionSurface, () => null);
}

/** `href` with the surface param carried along, so the next page knows it is still in the frame. */
export function withSurface(href: string, surface: ExtensionSurface | null): string {
  if (!surface) return href;
  const [path, hash] = href.split("#");
  const joiner = path.includes("?") ? "&" : "?";
  return `${path}${joiner}surface=${surface}${hash ? `#${hash}` : ""}`;
}
