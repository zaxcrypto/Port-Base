"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useForcedTheme } from "@/components/providers";
import { isPinnedExtensionOrigin } from "@/lib/fazer-extension-ids";
import type { ColorPalette } from "@/lib/personalization";

const PALETTES: readonly ColorPalette[] = ["base-blue", "cyan", "purple", "blue", "red", "green", "brown", "mono"];

/** The theme the extension passes in `?theme=`; null when it doesn't. */
function themeParam(): "light" | "dark" | null {
  const theme = new URLSearchParams(window.location.search).get("theme");
  return theme === "dark" || theme === "light" ? theme : null;
}

const subscribe = () => () => {};

// Runs while the page loads, before React does, so the panel never shows the site's saved theme first.
const beforeReact = `(() => {
  const params = new URLSearchParams(location.search);
  const theme = params.get("theme");
  const root = document.documentElement;
  if (theme === "dark" || theme === "light") {
    root.classList.remove("light", "dark");
    root.classList.add(theme);
    root.style.colorScheme = theme;
  }
  const palette = params.get("palette");
  if (["base-blue", "cyan", "purple", "blue", "red", "green", "brown", "mono"].includes(palette)) root.setAttribute("data-palette", palette);
})()`;

function validThemeMessage(data: unknown): data is { type: "fazer/theme"; theme: "light" | "dark"; palette: ColorPalette } {
  if (typeof data !== "object" || data === null) return false;
  const input = data as Record<string, unknown>;
  return (
    Object.keys(data).length === 3 &&
    input.type === "fazer/theme" &&
    (input.theme === "light" || input.theme === "dark") &&
    PALETTES.includes(input.palette as ColorPalette)
  );
}

/**
 * Extension frames follow Fazer's own synced theme and palette without saving either one, so normal
 * Fazer tabs keep the visitor's own choices unchanged.
 */
export function PanelTheme() {
  const initialTheme = useSyncExternalStore(subscribe, themeParam, () => null);
  const [liveTheme, setLiveTheme] = useState<"light" | "dark" | null>(null);

  useEffect(() => {
    if (window.parent === window) return;
    const frame = window.location.ancestorOrigins?.[0];
    if (!isPinnedExtensionOrigin(frame)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== frame || !validThemeMessage(event.data)) return;
      setLiveTheme(event.data.theme);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useForcedTheme(liveTheme ?? initialTheme);
  // The pushed palette is deliberately NOT adopted: the shell mirror only echoes whatever this
  // frame (or another surface) last reported and re-pushes it untagged on focus, clicks, and
  // sync, so honoring it re-pins stale cross-mode values under the current mode and fights the
  // provider's mode-scoped resolution - the hero flipping blue/purple on every click. The
  // mode-scoped storage keys are shared same-origin with every Fazer surface, so the provider's
  // resolution is always at least as fresh as the mirror: it is the single source of truth once
  // mounted. The ?palette= boot param still serves the pre-React first paint in the script below,
  // and outbound sync reports carry the provider's resolved palette, so the mirror converges to
  // truth instead of feeding it back.
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  return hydrated ? null : <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: beforeReact }} />;
}
