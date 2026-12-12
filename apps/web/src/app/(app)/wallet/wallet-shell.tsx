"use client";

import { useRef } from "react";
import { WalletTabsSection } from "@/components/wallet-tabs-section";
import { WalletOverview } from "./wallet-overview";
import { WalletShellLayout } from "./wallet-shell-layout";

/**
 * Mobile: the balance hero floats over the scroll area (absolute, pointer-events only on its own
 * interactive parts) while a constant-height spacer keeps the list's scrollHeight identical to the
 * expanded layout, so collapsing the header never changes how far the page can scroll, and the
 * collapse can't feed back on itself (no scroll-bounce loop). xl keeps the old in-flow header.
 */
export function WalletShell() {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  return (
    <WalletShellLayout
      rootRef={rootRef}
      scrollRef={scrollRef}
      hero={<WalletOverview scrollRef={scrollRef} rootRef={rootRef} />}
      tabs={<WalletTabsSection />}
    />
  );
}
