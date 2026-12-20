"use client";

import type { ReactNode, RefObject } from "react";

/** The wallet page's frame around its hero and tabs, shared with the landing demo. */
export function WalletShellLayout({
  rootRef,
  scrollRef,
  hero,
  tabs,
  sheet,
}: {
  rootRef?: RefObject<HTMLDivElement | null>;
  scrollRef?: RefObject<HTMLDivElement | null>;
  hero: ReactNode;
  tabs: ReactNode;
  /** Overlays rooted at the shell (asset detail sheet): outside the scroll area, above the hero. */
  sheet?: ReactNode;
}) {
  return (
    <div
      ref={rootRef}
      data-wallet-root="true"
      className="relative flex-1 min-h-0 flex flex-col h-full md:h-auto overflow-hidden md:overflow-visible w-full md:max-w-lg mx-auto"
    >
      <div className="absolute top-0 inset-x-0 z-30 w-full pointer-events-none md:pointer-events-auto md:static md:z-auto md:px-0">
        {hero}
      </div>

      <div
        ref={scrollRef}
        data-wallet-scroll="true"
        className="flex-1 min-h-0 overflow-y-auto md:overflow-visible overscroll-contain md:overscroll-auto [overflow-anchor:none] touch-pan-y pb-0 md:pb-6 thin-scrollbar md:min-h-min md:flex-initial"
      >
        {/* Constant spacer matching the expanded hero height (set as --hero-h by the hero itself). */}
        <div aria-hidden="true" className="shrink-0 md:hidden" style={{ height: "var(--hero-h, 232px)" }} />

        {/* Main Section with Tabs: Tokens (Default) & Activity */}
        <section
          aria-labelledby="wallet-tabs"
          className="pt-1 px-4 sm:px-6 md:surface md:rounded-[28px] md:pt-3.5 md:px-4 md:pb-5 md:mt-3 md:shadow-sm"
        >
          {tabs}
        </section>
      </div>
      {sheet}
    </div>
  );
}
