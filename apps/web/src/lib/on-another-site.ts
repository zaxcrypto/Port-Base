"use client";

import { useSyncExternalStore } from "react";
import { isPinnedExtensionOrigin } from "@/lib/fazer-extension-ids";

/**
 * Is this page drawn inside another site's page, like the wallet the extension draws on X? That is when a
 * frame above it is neither Fazer nor Fazer's own pinned browser extension. Chrome lists the origins of
 * the frames above (`ancestors`); where a browser doesn't, any frame above counts, since Fazer never
 * frames itself. An extension origin counts only when its ID is pinned in `FAZER_EXTENSION_IDS` - the
 * browser ships extensions by the dozen, and any one of them framing Fazer must never soften money.
 */
export function isOnAnotherSite(framed: boolean, ancestors: readonly string[] | undefined, own: string): boolean {
  if (!framed) return false;
  if (!ancestors) return true;
  return ancestors.some((origin) => origin !== own && !isPinnedExtensionOrigin(origin));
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
