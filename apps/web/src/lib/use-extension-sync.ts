"use client";

import { useEffect, useRef } from "react";
import { isPinnedExtensionOrigin } from "@/lib/fazer-extension-ids";
import { useNetworkMode } from "@/lib/network-mode-client";
import type { ColorPalette } from "@/lib/personalization";

/**
 * Pushes only non-sensitive UI state to the extension shell holding this page: sign-in as a boolean,
 * theme, and palette. Never cookies, tokens, user IDs, handles, or payment data.
 */
export function useExtensionSync({
  signedIn,
  theme,
  palette,
  enabled = true,
}: {
  signedIn?: boolean;
  theme: "light" | "dark";
  palette: ColorPalette;
  enabled?: boolean;
}): void {
  const last = useRef("");
  const [networkMode] = useNetworkMode();

  useEffect(() => {
    if (!enabled || window.parent === window) return;
    const origin = window.location.ancestorOrigins?.[0];
    if (!isPinnedExtensionOrigin(origin)) return;
    const signature = `${typeof signedIn === "boolean" ? String(signedIn) : ""}|${theme}|${palette}|${networkMode}`;
    if (signature === last.current) return;
    last.current = signature;
    window.parent.postMessage({ type: "fazer/sync", ...(typeof signedIn === "boolean" ? { signedIn } : {}), theme, palette, networkMode }, origin);
  }, [enabled, signedIn, theme, palette, networkMode]);
}
