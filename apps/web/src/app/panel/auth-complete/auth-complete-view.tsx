"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { useSession } from "@/components/session";
import { FazerMark3D } from "@/components/wordmark";

export const EXT_AUTH_COMPLETE_STORAGE_KEY = "fazer:ext_auth_complete";
export const EXT_AUTH_COMPLETE_CHANNEL = "fazer:auth_complete";
export const EXT_AUTH_COMPLETE_MESSAGE_TYPE = "fazer/auth-complete";
export const OPEN_SIDE_PANEL_PAGE_EVENT = "fazer:open-side-panel";

export function AuthCompleteView() {
  const params = useSearchParams();
  const fromInstall = params.get("source") === "install";
  const { session } = useSession();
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

  const handleOpenSidePanel = useCallback(() => {
    try {
      window.dispatchEvent(new CustomEvent(OPEN_SIDE_PANEL_PAGE_EVENT));
    } catch {
      // Event dispatch is best-effort outside the extension environment.
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(EXT_AUTH_COMPLETE_STORAGE_KEY, String(Date.now()));
    } catch {
      // The completion signal is best-effort.
    }
    try {
      window.dispatchEvent(new CustomEvent("fazer:session-signed-in"));
    } catch {
      // Sync trigger is best-effort.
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
    if (!fromInstall && window.opener !== null) {
      const timer = window.setTimeout(() => {
        try {
          window.close();
        } catch {
          // Keep the manual close action visible.
        }
      }, 180);
      return () => window.clearTimeout(timer);
    }
  }, [fromInstall]);

  useEffect(() => {
    if (session.status !== "signed-in") return;
    try {
      window.dispatchEvent(new CustomEvent("fazer:session-signed-in"));
    } catch {
      // Sync trigger is best-effort.
    }
  }, [session.status]);

  if (fromInstall && session.status === "loading") {
    return <FazerBootScreen />;
  }

  if (fromInstall) {
    const identityLine =
      session.status === "signed-in"
        ? session.profile?.username
          ? `@${session.profile.username}`
          : session.user.email
        : null;

    return (
      <main className="min-h-dvh bg-background text-foreground grid place-items-center px-6 py-10">
        <section className="surface w-full max-w-sm rounded-[28px] p-8 text-center">
          <FazerMark3D className="mx-auto block w-16" />
          <h1 className="mt-5 text-[22px] leading-tight font-semibold tracking-[-0.03em] text-foreground">
            Fazer Extension Connected
          </h1>
          {identityLine ? (
            <p className="mt-2 truncate text-[14px] text-muted-foreground">{identityLine}</p>
          ) : null}
          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={handleOpenSidePanel}
              className="inline-flex h-11 w-full items-center justify-center rounded-full bg-theme-btn px-8 text-[14px] font-semibold tracking-tight text-white shadow-sm transition-all hover:opacity-95 active:scale-95 cursor-pointer"
            >
              Open Side Panel
            </button>
            <Link
              href="/wallet"
              className="inline-flex h-11 w-full items-center justify-center rounded-full border border-black/10 bg-white px-8 text-[14px] font-semibold tracking-tight text-neutral-900 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] transition-all hover:bg-neutral-50 active:scale-95 dark:border-white/15 dark:bg-[#12151c] dark:text-white dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27]"
            >
              Open Wallet
            </Link>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="min-h-dvh bg-background text-foreground grid place-items-center px-6 py-10">
      <section className="surface w-full max-w-sm rounded-[28px] p-8 text-center">
        <FazerMark3D className="mx-auto block w-16" />
        <h1 className="mt-5 text-[22px] leading-tight font-semibold tracking-[-0.03em] text-foreground">You&apos;re signed in to Fazer</h1>
        <p className="mt-2 text-[14px] text-pretty text-muted-foreground">You can close this tab and return to Fazer.</p>
        <button
          type="button"
          onClick={handleClose}
          className="mt-6 inline-flex h-11 min-w-[140px] items-center justify-center rounded-full bg-theme-btn px-8 text-[14px] font-semibold tracking-tight text-white shadow-sm transition-all hover:opacity-95 active:scale-95 cursor-pointer"
        >
          Close tab
        </button>
        {closeBlocked ? <p className="mt-3 text-[12.5px] text-muted-foreground">Press Ctrl+W (or Cmd+W) to close this tab and return to Fazer.</p> : null}
      </section>
    </main>
  );
}
