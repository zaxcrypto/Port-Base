"use client";

import { useEffect, useState } from "react";
import { THREAD_LOAD_WATCHDOG_MS } from "./thread-load";

export type ThreadRawState = "ready" | "loading" | "error";

/**
 * Shared thread-skeleton watchdog for both thread surfaces. While the raw first-page state
 * sits on "loading" a single timer runs; if it crosses the watchdog window the hook reports
 * "error" so the view swaps skeletons for the retryable error UI - no code path, not even a
 * load that never got to start (auth bootstrap recovering), can render skeletons forever.
 *
 * Render-pure by construction: the timer callback performs the state flip, render only reads
 * state. `resetWatchdog` restarts the window when the user retries.
 */
export function useWatchdogThreadState(
  rawState: ThreadRawState,
  conversationId: string | null,
): { threadState: ThreadRawState; resetWatchdog: () => void } {
  const [stalledFor, setStalledFor] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (rawState !== "loading" || !conversationId) return;
    // A fresh loading episode owns the window: drop any stall token a previous episode of
    // this same thread left behind so it cannot flash the error state before its own timer.
    const clearStale = setTimeout(() => setStalledFor((cur) => (cur === conversationId ? null : cur)), 0);
    const timer = setTimeout(() => setStalledFor(conversationId), THREAD_LOAD_WATCHDOG_MS);
    return () => {
      clearTimeout(clearStale);
      clearTimeout(timer);
    };
  }, [rawState, conversationId, retryNonce]);

  const threadState = rawState === "loading" && stalledFor !== null && stalledFor === conversationId ? "error" : rawState;

  const resetWatchdog = () => {
    setStalledFor(null);
    setRetryNonce((n) => n + 1);
  };

  return { threadState, resetWatchdog };
}
