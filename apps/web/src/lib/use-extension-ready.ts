"use client";

import { useEffect } from "react";
import { isPinnedExtensionOrigin } from "@/lib/fazer-extension-ids";

/** Sent once per page load, so the frame reveals the page only once. */
let told = false;

// Only the pinned Fazer extension hears readiness/close signals - posting them to an unrelated
// extension would leak page lifecycle the same way framing it would leak clicks.
function isAllowedParentOrigin(origin: string | undefined): origin is string {
  return isPinnedExtensionOrigin(origin);
}

/**
 * Tells the Fazer extension's popup or side panel that this page has something real to show, so it can
 * fade the page in over its splash instead of flashing loading states. Outside the extension it does
 * nothing. The extension also reveals the page by itself after a few seconds, in case this never comes.
 */
export function useExtensionReady(ready: boolean): void {
  useEffect(() => {
    if (!ready || told || window.parent === window) return;
    const origin = window.location.ancestorOrigins?.[0];
    if (!isAllowedParentOrigin(origin)) return;
    const frame = requestAnimationFrame(() => {
      if (told) return;
      told = true;
      window.parent.postMessage({ type: "fazer/ready" }, origin);
    });
    return () => { cancelAnimationFrame(frame); };
  }, [ready]);
}

/** Asks the extension frame or in-page modal holding this page to close. Returns false outside one. */
export function postExtensionClose(): boolean {
  if (typeof window === "undefined" || window.parent === window) return false;
  const origin = window.location.ancestorOrigins?.[0];
  if (!isAllowedParentOrigin(origin)) return false;
  window.parent.postMessage({ type: "fazer/close" }, origin);
  return true;
}
