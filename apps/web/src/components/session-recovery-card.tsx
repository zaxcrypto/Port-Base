"use client";

import { Loader2, LogOut, RefreshCw } from "lucide-react";
import { BlurredHomeSkeleton } from "@/components/mfa-lock-gate";

/**
 * Canonical interactive recovery card for stalled boot/hydration states, rendered over the
 * registry BlurredHomeSkeleton. A stuck session or lock-status check must never strand the
 * tab on a non-interactive skeleton or spinner: past the watchdog this card always offers
 * a working Retry and Sign out.
 */
export function SessionRecoveryCard({
  title,
  onRetry,
  onSignOut,
  retrying = false,
  signingOut = false,
  testId = "session-recovery-card",
}: {
  title: string;
  onRetry: () => void;
  onSignOut: () => void;
  retrying?: boolean;
  signingOut?: boolean;
  testId?: string;
}) {
  return (
    <div data-testid={testId} className="fixed inset-0 z-[200] flex flex-col items-center justify-center px-4">
      <BlurredHomeSkeleton />
      <div
        role="alertdialog"
        aria-label={title}
        className="fazer-fade-in relative z-10 w-full max-w-sm bg-card border border-border shadow-2xl rounded-[28px] px-6 pt-7 pb-6 flex flex-col items-center text-center"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
        <img
          src="/brand/fazer-icon-3d.svg?v=2"
          alt="Fazer"
          className="size-12 rounded-[15px] mb-3 ring-1 ring-black/[0.04] dark:ring-white/10"
        />
        <h1 className="text-[18px] font-semibold tracking-tight text-foreground">{title}</h1>
        <div className="mt-5 flex w-full flex-col items-center gap-3">
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {retrying ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            <span>{retrying ? "Retrying..." : "Retry"}</span>
          </button>
          <button
            type="button"
            onClick={onSignOut}
            disabled={signingOut}
            className="text-[13px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            <LogOut className="size-3.5" />
            <span>{signingOut ? "Signing out..." : "Sign out"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
