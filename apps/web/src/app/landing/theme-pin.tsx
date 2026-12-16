"use client";

import { useSyncExternalStore } from "react";
import { useForcedTheme } from "@/components/providers";
import { useForcedPalette } from "@/lib/personalization";

/**
 * Hackathon pin: while the Base hackathon runs, the landing page always renders the light
 * Base Blue look from the launch screenshots, whatever theme or palette the visitor saved
 * elsewhere. Nothing is written to storage - the visitor's own picks still apply on every
 * other page, and unmounting hands control straight back. Revert this module (and the
 * ThemeToggle guard in site-header) to restore the adaptive landing.
 */
export const LANDING_THEME_PINNED = true;

const subscribe = () => () => {};

// Runs in the initial document parse - after the next-themes boot script but still before first
// paint, exactly like the panel frame's theme seed - so a visitor with a stored dark theme or a
// different palette never even flashes it on the landing. React's own pins below then hold the
// same values through hydration and every later interaction.
const beforeReact = `(() => {
  const root = document.documentElement;
  root.classList.remove("dark");
  root.classList.add("light");
  root.style.colorScheme = "light";
  root.setAttribute("data-palette", "base-blue");
})()`;

export function LandingThemePin() {
  useForcedTheme("light");
  useForcedPalette("base-blue");
  // The raw script exists only in the pre-hydration HTML; once React owns the document the
  // forced theme and palette state carry the pin, so the tag drops out of the tree.
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  return hydrated ? null : <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: beforeReact }} />;
}
