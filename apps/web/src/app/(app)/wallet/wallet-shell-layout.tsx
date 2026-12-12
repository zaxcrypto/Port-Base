"use client";

import type { ReactNode, RefObject } from "react";
import { WalletPromoBanner } from "@/components/wallet-promo-banner";

/** The wallet page's frame around its hero and tabs, shared with the landing demo. */
export function WalletShellLayout({
  rootRef,
  scrollRef,
  hero,
  tabs,
}: {
  rootRef?: RefObject<HTMLDivElement | null>;
  scrollRef?: RefObject<HTMLDivElement | null>;
  hero: ReactNode;
  tabs: ReactNode;
}) {
  return (
    <div
      ref={rootRef}
      className="relative flex-1 min-h-0 flex flex-col h-full xl:h-auto overflow-hidden xl:overflow-visible w-full xl:max-w-lg mx-auto"
    >
      <div className="absolute top-0 inset-x-0 z-30 w-full pointer-events-none xl:pointer-events-auto xl:static xl:z-auto xl:px-0">
        {hero}
      </div>

      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto xl:overflow-visible overscroll-contain xl:overscroll-auto [overflow-anchor:none] touch-pan-y pb-0 xl:pb-6 thin-scrollbar xl:min-h-min xl:flex-initial"
      >
        {/* Constant spacer matching the expanded hero height (set as --hero-h by the hero itself). */}
        <div aria-hidden="true" className="shrink-0 xl:hidden" style={{ height: "var(--hero-h, 232px)" }} />

        {/* Feature Promo Banner: Morpho Vault × Fazer (Mobile only, scrolls with list) */}
        <div className="w-full xl:hidden">
          <WalletPromoBanner />
        </div>

        {/* Main Section with Tabs: Tokens (Default) & Activity */}
        <section
          aria-labelledby="wallet-tabs"
          className="pt-1 px-4 sm:px-6 md:px-8 xl:px-4 xl:surface xl:rounded-[28px] xl:p-6 xl:mt-3 xl:shadow-sm"
        >
          {tabs}
        </section>
      </div>
    </div>
  );
}
