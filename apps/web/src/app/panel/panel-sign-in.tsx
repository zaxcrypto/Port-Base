"use client";

import { ArrowUpRight, LoaderCircle, X } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { useSession } from "@/components/session";
import { FazerMark3D } from "@/components/wordmark";
import { invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { type Platform } from "@/lib/platforms";
import { useStorageAccess } from "@/lib/use-storage-access";
import { cn } from "@/lib/utils";

const SIGN_IN_REDIRECT_GUARD_KEY = "fazer:panel:auto-signin-opened";

/**
 * Signed out in the side panel or the in-page payment modal.
 * Opens Fazer's canonical web sign-in page (`/sign-in?next=/panel/auth-complete`) in a new tab
 * automatically once when genuinely signed out, so users always sign in on the main Fazer page
 * instead of a duplicate in-panel form. Browsers blocking third-party cookies still get the
 * one-tap Storage Access API unlock (`requestStorageAccess()`).
 */
export function PanelSignIn({
  platform = "x",
  handle,
  view,
  unavailable,
  modal,
  signedInHint,
  storage: storageAccess,
  onClose,
}: {
  platform?: Platform;
  handle: string | null;
  view: "pay" | "wallet";
  unavailable: boolean;
  modal?: boolean;
  signedInHint?: boolean;
  storage?: ReturnType<typeof useStorageAccess>;
  onClose?: () => void;
}) {
  const { refresh } = useSession();
  const internalStorage = useStorageAccess({ enabled: !storageAccess });
  const storage = storageAccess ?? internalStorage;
  const [unlocking, setUnlocking] = useState(false);
  const [unlockMiss, setUnlockMiss] = useState(false);
  const autoOpenedRef = useRef(false);

  const signInHref = "/sign-in?next=/panel/auth-complete";
  const cookiesBlocked = storage.blocked === true;

  // Automatically open fazer.pro/sign-in once when the extension opens genuinely signed out.
  // Guarded with ref + sessionStorage so re-renders or focus flips never spam duplicate tabs.
  useEffect(() => {
    if (unavailable || cookiesBlocked || signedInHint) return;
    if (autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    try {
      if (window.sessionStorage.getItem(SIGN_IN_REDIRECT_GUARD_KEY) === "1") return;
      window.sessionStorage.setItem(SIGN_IN_REDIRECT_GUARD_KEY, "1");
    } catch {
      // sessionStorage may be unavailable in restricted frames; ref guard still prevents loops.
    }
    try {
      window.open(signInHref, "_blank", "noopener");
    } catch {
      // Popup blocker fallback: the manual button below remains clickable.
    }
  }, [unavailable, cookiesBlocked, signedInHint, signInHref]);

  /** One tap: the browser lets this frame use fazer.pro's cookies, then the session is read again. */
  async function unlock() {
    if (unlocking) return;
    setUnlockMiss(false);
    setUnlocking(true);
    const has = await storage.request();
    if (has) {
      invalidateSharedFetch("/api/me", { dropInflight: true });
      const next = await refresh();
      if (next.status !== "signed-in" && next.status !== "mfa-required" && next.status !== "2sv-required") setUnlockMiss(true);
    }
    setUnlocking(false);
  }

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      {modal ? (
        <div className="relative flex h-12 shrink-0 items-center justify-between px-5 select-none">
          <div className="w-8 shrink-0" aria-hidden="true" />
          <div className="absolute left-1/2 flex max-w-[calc(100%-9.5rem)] -translate-x-1/2 items-center justify-center">
            {handle ? (
              <div className="inline-flex max-w-[210px] items-center gap-1.5 truncate rounded-full border border-border/70 bg-slate-100/90 px-3 py-1 text-[12px] font-medium text-foreground shadow-2xs dark:bg-slate-800/70">
                <Image src={`/brand/${platform}.svg`} alt="" width={14} height={14} className="size-3.5 shrink-0 object-contain" />
                <span className="truncate">Paying @{handle}</span>
              </div>
            ) : (
              <h2 className="truncate text-center text-[15px] font-semibold tracking-tight text-foreground">Sign in</h2>
            )}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-muted/60 text-muted-foreground transition-all hover:bg-muted hover:text-foreground active:scale-95"
          >
            <X className="size-4 stroke-[2.2]" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-8 py-6 text-center">
        <FazerMark3D className="w-14" />
        <h1 className="mt-4 max-w-full truncate text-[19px] font-semibold tracking-[-0.02em]">
          {signedInHint && cookiesBlocked ? "Unlock your Fazer session" : "Sign in to Fazer"}
        </h1>
        {unavailable ? (
          <p className="mt-1.5 max-w-[18rem] text-[13.5px] text-pretty text-muted-foreground">
            Fazer can&apos;t reach your account right now. This panel tries again by itself.
          </p>
        ) : signedInHint && cookiesBlocked ? (
          <p className="mt-1.5 max-w-[18rem] text-[13.5px] text-pretty text-muted-foreground">
            Signed in on fazer.pro. One tap connects it here.
          </p>
        ) : cookiesBlocked ? (
          <p className="mt-1.5 max-w-[18rem] text-[13.5px] text-pretty text-muted-foreground">
            Signed in on fazer.pro already? One tap uses it here.
          </p>
        ) : view === "pay" ? (
          <p className="mt-1.5 max-w-[18rem] text-[13.5px] text-pretty text-muted-foreground">
            Sign in once to pay.
          </p>
        ) : null}

        <div className="mt-6 w-full max-w-[300px] space-y-3">
          {cookiesBlocked && !unavailable ? (
            <button
              type="button"
              onClick={() => void unlock()}
              disabled={unlocking}
              className={cn(
                "inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full bg-theme-btn text-[15px] font-semibold tracking-[-0.01em] text-white shadow-sm transition-all duration-200 select-none",
                unlocking ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:opacity-95 active:scale-[0.98]",
              )}
            >
              {unlocking ? <LoaderCircle className="size-4.5 animate-spin text-white" aria-hidden="true" /> : null}
              <span>{unlocking ? "Unlocking..." : "Use your Fazer sign-in"}</span>
            </button>
          ) : null}

          {storage.denied && cookiesBlocked ? (
            <p className="text-[12.5px] text-pretty text-muted-foreground">Your browser blocked session access here. Open Fazer in a tab to continue.</p>
          ) : null}

          {unlockMiss && !cookiesBlocked ? (
            <p className="text-[12.5px] text-pretty text-muted-foreground">No sign-in found in this browser. Sign in on Fazer below.</p>
          ) : null}

          {!unavailable ? (
            <a
              href={signInHref}
              target="_blank"
              rel="noopener"
              className={cn(
                "inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full text-[15px] font-semibold tracking-[-0.01em] transition-all duration-200 select-none",
                cookiesBlocked
                  ? "border border-slate-200 bg-white text-slate-900 shadow-sm hover:bg-slate-50 dark:border-white/[0.14] dark:bg-white/[0.08] dark:text-white dark:hover:bg-white/[0.12]"
                  : "bg-theme-btn text-white shadow-sm hover:opacity-95",
                "cursor-pointer active:scale-[0.98]",
              )}
            >
              <span>Sign in on Fazer</span>
              <ArrowUpRight className="size-4 opacity-70" aria-hidden="true" />
            </a>
          ) : null}

          {view === "pay" && handle ? (
            <a
              href={`/send?platform=${platform}&to=${encodeURIComponent(handle)}`}
              target="_blank"
              rel="noopener"
              className="block text-center text-[13px] font-medium text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
            >
              Or open payment on Fazer
            </a>
          ) : null}

          <p className="text-center text-xs text-pretty text-muted-foreground">
            By signing in you agree to the{" "}
            <a href="/terms" target="_blank" rel="noopener" className="font-medium text-foreground underline underline-offset-4">
              terms of use
            </a>{" "}
            and{" "}
            <a href="/privacy" target="_blank" rel="noopener" className="font-medium text-foreground underline underline-offset-4">
              privacy policy
            </a>
          </p>
        </div>
      </div>
    </div>
  );
}
