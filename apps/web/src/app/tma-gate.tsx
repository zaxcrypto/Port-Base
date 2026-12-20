"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { FazerBootMark } from "@/components/fazer-boot";
import { useSession } from "@/components/session";
import { BOOT_SPLASH_DEADLINE_MS } from "@/lib/boot-timing";
import { useTelegramWebApp } from "@/lib/telegram-context";
import { hasExplicitLogout, tmaExchangeCodeStartParam } from "@/lib/telegram-web-app";
import { cn } from "@/lib/utils";

const subscribeToHydration = () => () => undefined;

/**
 * Inside Telegram's Mini App the landing page is only a waypoint: someone already signed in (or whose
 * linked Telegram account is about to mint a session) goes straight to the wallet, so reopening the
 * app never flashes the marketing page and the sign-in hop again. A genuinely signed-out visitor, a
 * first-timer, or someone who logged out on purpose, still sees the landing as before. Outside
 * Telegram the page is untouched.
 *
 * Both blocks always render so first paint can pick before React runs: a head script marks
 * `html[data-tma-boot]` when Telegram's signed init data is present, and the matching CSS in
 * globals.css shows the splash and hides the page. On mount the attribute is cleared and the
 * classes below take over the same two blocks, so hydration swaps nothing visible.
 */
export function TmaGate({ children }: { children: React.ReactNode }) {
  const { isTma, authReady, startParam } = useTelegramWebApp();
  const { session } = useSession();
  const router = useRouter();
  const signedIn = session.status === "signed-in";
  // SSR and the first hydration render agree on the hidden state; useSyncExternalStore upgrades
  // immediately afterward, while the frame-0 CSS marker still covers the transition.
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const hasAuthCode = Boolean(tmaExchangeCodeStartParam(startParam ?? undefined));
  const explicitlySignedOut = hasExplicitLogout() && !hasAuthCode;
  const showSplash = hydrated && isTma && !explicitlySignedOut && (signedIn || session.status === "loading" || !authReady);
  const [splashTimedOut, setSplashTimedOut] = useState(false);

  useEffect(() => {
    if (isTma && signedIn) router.replace("/wallet");
  }, [isTma, signedIn, router]);

  // A stalled session read or hung wallet navigation must never pin someone on the logo screen.
  useEffect(() => {
    if (!showSplash || splashTimedOut) return;
    // The splash began at frame zero, not when hydration happened to finish.
    const remaining = Math.max(0, BOOT_SPLASH_DEADLINE_MS - performance.now());
    const failSafe = setTimeout(() => setSplashTimedOut(true), remaining);
    return () => clearTimeout(failSafe);
  }, [showSplash, splashTimedOut]);

  // Hydration done: the frame-0 CSS marker steps aside for the rendered classes.
  useEffect(() => {
    if (hydrated) document.documentElement.removeAttribute("data-tma-boot");
  }, [hydrated]);

  return (
    <>
      <div
        data-tma-splash
        className={cn(
          "fixed inset-0 z-[220] place-items-center bg-white dark:bg-[#080a0f] [--shimmer-veil:#ffffff] dark:[--shimmer-veil:#080a0f]",
          showSplash && !splashTimedOut ? "grid" : "hidden",
        )}
      >
        {/* Mounted only while it can show (server HTML + hydration, then while the splash is up), so
            its shimmer starts at the shared boot phase instead of animating invisibly while hidden. */}
        {!hydrated || (showSplash && !splashTimedOut) ? <FazerBootMark /> : null}
      </div>
      <div data-tma-page className={showSplash && !splashTimedOut ? "hidden" : undefined}>
        {children}
      </div>
    </>
  );
}
