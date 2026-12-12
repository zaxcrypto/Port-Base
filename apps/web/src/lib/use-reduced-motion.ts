"use client";

import { useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

const prefersReduced = () => window.matchMedia(QUERY).matches;
// The server can't know, so it renders the moving version; hydrating says the same so the HTML matches.
const onServer = () => false;

/**
 * Whether the visitor asked for less motion. Unlike Motion's hook of the same name, it says no while the
 * page hydrates, so the first render matches the server's HTML, and gives the real answer straight after.
 *
 * Motion that starts in that first render can't be called off halfway. Drop an `animate` or `whileInView`
 * then, and the element can be left where it started, which is often invisible. So anything whose
 * animation props depend on this should remount when it changes, for example by keying its root on it.
 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, prefersReduced, onServer);
}

/** A key that changes when reduced motion takes effect, for remounting what was already moving. */
export function useMotionKey(): "still" | "moving" {
  return useReducedMotion() ? "still" : "moving";
}
