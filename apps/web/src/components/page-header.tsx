"use client";

import { useEffect } from "react";
import { ChevronLeft } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useNavTransition } from "@/components/nav-transition-context";
import { NetworkModeBadge } from "@/components/network-mode-badge";
import { useExtensionSurface, withSurface } from "@/lib/extension-surface";

/**
 * The top of the app column:
 * - On Mobile: Curved deep royal navy bar with a rounded back button on left, centered title, and clean curved bottom.
 * - On Desktop: Frosted sticky bar with perfectly centered title across all pages.
 */
export function PageHeader({
  title,
  children,
  hideOnMobile = false,
  backHref,
  rightAction,
}: {
  title: string;
  children?: React.ReactNode;
  hideOnMobile?: boolean;
  backHref?: string;
  rightAction?: React.ReactNode;
}) {
  const router = useRouter();
  const surface = useExtensionSurface();
  const pathname = usePathname();
  const { startTransition, registerMobileBackHeader } = useNavTransition();

  // Let the tab bar collapse while this back-button header is on screen; the cleanup unregisters
  // on unmount and on route-hide, so only the visible page counts.
  useEffect(
    () => (hideOnMobile ? undefined : registerMobileBackHeader()),
    [hideOnMobile, registerMobileBackHeader],
  );

  const handleBack = () => {
    // Inside the extension the surface must survive: instantclaim steps back to claim, everything
    // else returns to the panel home of the active surface - never the mobile web shell.
    const href = backHref ?? (surface ? (pathname.startsWith("/instantclaim") ? withSurface("/claim", surface) : withSurface("/panel", surface)) : "/wallet");
    startTransition(href);
    router.push(href);
  };

  return (
    <>
      {/* Mobile & Tablet Header: Curved Royal Dark Blue Bar */}
      {!hideOnMobile && (
        <header className="xl:hidden sticky top-0 z-30 w-full mb-1 select-none">
          <div
            style={{ paddingTop: "max(env(safe-area-inset-top, 0px), var(--fz-safe-top, 14px))" }}
            className="pb-3.5 px-4 bg-theme-header text-white flex items-center justify-between rounded-b-[28px] transition-all duration-300"
          >
            {/* Left: Circular Back button */}
            <button
              type="button"
              onClick={handleBack}
              aria-label="Go back"
              className="size-9 sm:size-10 rounded-full bg-white/12 hover:bg-white/22 active:scale-95 text-white flex items-center justify-center transition-all cursor-pointer backdrop-blur-xs shadow-xs shrink-0"
            >
              <ChevronLeft className="size-5 -ml-0.5" />
            </button>

            {/* Center: Title (e.g. CCTP Bridge, Send, Claim, Settings) */}
            <span className="flex min-w-0 items-center justify-center gap-2 px-2">
              <h1 className="text-[17px] sm:text-lg font-semibold text-white tracking-tight text-center truncate">
                {title}
              </h1>
              <NetworkModeBadge inverted />
            </span>

            {/* Right: Custom right action or counterbalance spacer */}
            {rightAction ? (
              <div className="shrink-0 flex items-center justify-end">{rightAction}</div>
            ) : (
              <div className="size-9 sm:size-10 shrink-0 pointer-events-none" aria-hidden="true" />
            )}
          </div>
        </header>
      )}

      {/* Desktop Header: Perfectly centered title with optional right action */}
      <header className="sticky top-0 z-30 hidden xl:flex h-12 shrink-0 items-center justify-between px-6 lg:px-8 mb-1.5 select-none relative backdrop-blur-xl">
        <div className="min-w-28 shrink-0" aria-hidden="true" />
        <h1 className="text-[18px] lg:text-[19px] font-semibold tracking-[-0.02em] text-center text-foreground absolute left-1/2 -translate-x-1/2 pointer-events-none">
          {title}
        </h1>
        <div className="min-w-28 shrink-0 flex items-center justify-end gap-2">
          {rightAction}
        </div>
      </header>

      {/* Description text: hidden on mobile, visible on desktop */}
      {children ? (
        <p className="hidden xl:block px-4 pt-1 pb-6 text-[15px] text-pretty text-muted-foreground text-center sm:px-6">
          {children}
        </p>
      ) : null}
    </>
  );
}
