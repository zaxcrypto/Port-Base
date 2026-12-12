"use client";

import { useSyncExternalStore } from "react";

/**
 * Is this page drawn inside another site's page, like the wallet the extension draws on X? That is when a
 * frame above it is neither Fazer nor a browser extension. Chrome lists the origins of the frames above
 * (`ancestors`); where a browser doesn't, any frame above counts, since Fazer never frames itself.
 */
export function isOnAnotherSite(framed: boolean, ancestors: readonly string[] | undefined, own: string): boolean {
  if (!framed) return false;
  if (!ancestors) return true;
  return ancestors.some((origin) => origin !== own && !origin.startsWith("chrome-extension://"));
}

const never = () => () => {};

/**
 * Whether this page is drawn inside another site's page. That page could cover it to fake a click, so
 * money asks for more there: a passkey at any amount, and a Send button in plain view (use-in-plain-view.ts).
 * False on the server and until hydrated; it never changes after that.
 */
export function useOnAnotherSite(): boolean {
  return useSyncExternalStore(
    never,
    () => {
      const ancestors = window.location.ancestorOrigins;
      return isOnAnotherSite(window.parent !== window, ancestors ? Array.from(ancestors) : undefined, window.location.origin);
    },
    () => false,
  );
}
