"use client";

import { useSyncExternalStore } from "react";

/**
 * React hook that returns whether a given CSS media query matches.
 * Uses useSyncExternalStore for hydration safety without tearing.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined") return () => {};
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => (typeof window !== "undefined" ? window.matchMedia(query).matches : false),
    () => false
  );
}

