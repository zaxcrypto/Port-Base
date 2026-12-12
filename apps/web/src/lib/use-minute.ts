"use client";

import { useSyncExternalStore } from "react";

const MINUTE = 60_000;

const subscribe = (tick: () => void) => {
  const timer = window.setInterval(tick, MINUTE);
  return () => window.clearInterval(timer);
};

/**
 * The time, to the minute, kept current while the page is open. Null while the server renders: Cache
 * Components won't read the time in a prerender (blocking-prerender-current-time-client).
 */
export function useMinute(): number | null {
  return useSyncExternalStore(subscribe, () => Math.floor(Date.now() / MINUTE) * MINUTE, () => null);
}
