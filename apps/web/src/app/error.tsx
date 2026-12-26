"use client";

import { LogOut, RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { sanitizeErrorPathname } from "@/lib/error-log";

/**
 * Root error boundary: a render failure anywhere in the app must never leave a blank white
 * dead-end. Offers a working retry (re-render the segment) and a full reload escape hatch.
 * Console-reporting the digest keeps the UI free of technical detail.
 */
export default function ErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[fazer] route error boundary", error);
    // Ring buffer of the last few boundary errors in localStorage, so recurring failures can be
    // diagnosed from any browser session after the fact (read `fazer_error_log` in devtools).
    try {
      const key = "fazer_error_log";
      const prior = JSON.parse(localStorage.getItem(key) || "[]");
      prior.push({
        at: new Date().toISOString(),
        message: String(error && error.message || error).slice(0, 300),
        digest: error && error.digest || null,
        stack: String(error && error.stack || "").slice(0, 600),
        path: sanitizeErrorPathname(location.pathname),
      });
      localStorage.setItem(key, JSON.stringify(prior.slice(-8)));
    } catch {
      // storage full or blocked - the console report above is enough
    }
  }, [error]);

  return (
    <div className="fixed inset-0 z-[210] flex flex-col items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm bg-card border border-border shadow-2xl rounded-[28px] px-6 pt-7 pb-6 flex flex-col items-center text-center">
        {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
        <img
          src="/brand/fazer-icon-3d.svg?v=2"
          alt="Fazer"
          className="size-12 rounded-[15px] mb-3 ring-1 ring-black/[0.04] dark:ring-white/10"
        />
        <h1 className="text-[18px] font-semibold tracking-tight text-foreground">Something went wrong</h1>
        <div className="mt-5 flex w-full flex-col items-center gap-3">
          <button
            type="button"
            onClick={reset}
            className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2"
          >
            <RefreshCw className="size-4" />
            <span>Try again</span>
          </button>
          <button
            type="button"
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- inside an error boundary the router itself may be the broken piece; a hard navigation is the resilient escape hatch
            onClick={() => window.location.assign("/wallet")}
            className="text-[13px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer inline-flex items-center gap-1.5"
          >
            <LogOut className="size-3.5 rotate-180" />
            <span>Back to Wallet</span>
          </button>
        </div>
      </div>
    </div>
  );
}
