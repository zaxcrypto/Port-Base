"use client";

import { useCallback, useEffect, useState } from "react";
import { FazerMark3D } from "@/components/wordmark";

export const EXT_AUTH_COMPLETE_STORAGE_KEY = "fazer:ext_auth_complete";
export const EXT_AUTH_COMPLETE_CHANNEL = "fazer:auth_complete";
export const EXT_AUTH_COMPLETE_MESSAGE_TYPE = "fazer/auth-complete";

export function AuthCompleteView() {
  const [closeBlocked, setCloseBlocked] = useState(false);

  const handleClose = useCallback(() => {
    try {
      window.close();
    } catch {
      // Browsers can refuse script-closed tabs.
    }
    window.setTimeout(() => {
      if (!window.closed) setCloseBlocked(true);
    }, 120);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(EXT_AUTH_COMPLETE_STORAGE_KEY, String(Date.now()));
    } catch {
      // The completion signal is best-effort.
    }
    try {
      const channel = new BroadcastChannel(EXT_AUTH_COMPLETE_CHANNEL);
      channel.postMessage({ type: EXT_AUTH_COMPLETE_MESSAGE_TYPE, at: Date.now() });
      channel.close();
    } catch {
      // BroadcastChannel is unavailable in some embedded contexts.
    }
    if (window.opener && window.opener !== window) {
      try {
        window.opener.postMessage({ type: EXT_AUTH_COMPLETE_MESSAGE_TYPE }, window.location.origin);
      } catch {
        // The opener may already be gone.
      }
    }
    if (window.opener !== null) {
      const timer = window.setTimeout(() => {
        try {
          window.close();
        } catch {
          // Keep the manual close action visible.
        }
      }, 180);
      return () => window.clearTimeout(timer);
    }
  }, []);

  return (
    <main className="min-h-dvh bg-background text-foreground grid place-items-center px-6 py-10">
      <section className="surface w-full max-w-sm rounded-[28px] p-8 text-center">
        <FazerMark3D className="mx-auto block w-16" />
        <h1 className="mt-5 text-[22px] leading-tight font-semibold tracking-[-0.03em] text-foreground">You&apos;re signed in to Fazer</h1>
        <p className="mt-2 text-[14px] text-pretty text-muted-foreground">You can close this tab and return to X.</p>
        <button
          type="button"
          onClick={handleClose}
          className="mt-6 inline-flex h-11 min-w-[140px] items-center justify-center rounded-full bg-theme-btn px-8 text-[14px] font-semibold tracking-tight text-white shadow-sm transition-all hover:opacity-95 active:scale-95 cursor-pointer"
        >
          Close tab
        </button>
        {closeBlocked ? <p className="mt-3 text-[12.5px] text-muted-foreground">Press Ctrl+W (or Cmd+W) to close this tab and return to X.</p> : null}
      </section>
    </main>
  );
}
