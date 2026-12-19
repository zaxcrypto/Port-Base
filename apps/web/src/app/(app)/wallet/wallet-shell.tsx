"use client";

import dynamic from "next/dynamic";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { WalletTabsSection } from "@/components/wallet-tabs-section";
import type { AssetDetailTarget } from "@/components/asset-detail-sheet";
import { useVaults } from "@/features/vaults/vault-context";
import type { TokenRowSwipe } from "@/components/token-chain-list";
import { scheduleWalletDrawerPreload } from "@/lib/preload-wallet-drawers";
import { useLazyMount } from "@/lib/use-lazy-mount";
import { WalletOverview } from "./wallet-overview";
import { WalletShellLayout } from "./wallet-shell-layout";

const AssetDetailSheet = dynamic(
  () => import("@/components/asset-detail-sheet").then((m) => m.AssetDetailSheet),
  { ssr: false },
);
const SwapDrawer = dynamic(
  () => import("@/components/swap-drawer").then((m) => m.SwapDrawer),
  { ssr: false },
);
const VaultBorrowDrawer = dynamic(
  () => import("@/features/vaults/components/vault-borrow-drawer").then((m) => m.VaultBorrowDrawer),
  { ssr: false },
);

/**
 * Mobile: the balance hero floats over the scroll area (absolute, pointer-events only on its own
 * interactive parts) while a constant-height spacer keeps the list's scrollHeight identical to the
 * expanded layout, so collapsing the header never changes how far the page can scroll, and the
 * collapse can't feed back on itself (no scroll-bounce loop). xl keeps the old in-flow header.
 */
export function WalletShell() {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => scheduleWalletDrawerPreload(), []);
  // Row swipe intents cross the hero/tabs sibling boundary through the shell: the rows live in
  // the tabs subtree while the send/receive drawers are owned by the overview hero.
  const [swipeSend, setSwipeSend] = useState<TokenRowSwipe | null>(null);
  const [swipeReceive, setSwipeReceive] = useState<TokenRowSwipe | null>(null);
  // Tapped asset rows open the classic detail sheet here at the shell; its Send/Receive quick
  // actions feed the exact same exactly-once drawer channels the row swipes use.
  const [assetDetail, setAssetDetail] = useState<AssetDetailTarget | null>(null);
  // Swap and Borrow stay in place too: the sheet's quick actions open the canonical wizard
  // drawers here at the shell instead of navigating to /swap or /vaults.
  const [swapOpen, setSwapOpen] = useState(false);
  const [borrowSymbol, setBorrowSymbol] = useState<string | null>(null);
  const { borrowMarkets } = useVaults();
  const borrowMarket = borrowSymbol
    ? borrowMarkets.find((m) => {
        const target = borrowSymbol.toUpperCase();
        const sym = m.symbol.toUpperCase();
        return sym === target || `${sym}C` === target || target.replace(/C$/, "") === sym;
      }) ?? null
    : null;
  const renderAssetDetail = useLazyMount(assetDetail !== null);
  const renderSwap = useLazyMount(swapOpen);
  const renderBorrow = useLazyMount(borrowMarket !== null);

  // Close transient shell sheets when Next.js 16 <Activity> hides /wallet so returning never flashes them.
  useLayoutEffect(() => {
    return () => {
      setAssetDetail(null);
      setSwapOpen(false);
      setBorrowSymbol(null);
    };
  }, []);

  return (
    <WalletShellLayout
      rootRef={rootRef}
      scrollRef={scrollRef}
      hero={
        <WalletOverview
          scrollRef={scrollRef}
          rootRef={rootRef}
          swipeSend={swipeSend}
          swipeReceive={swipeReceive}
          externalSheetOpen={assetDetail !== null || swapOpen || borrowMarket !== null}
        />
      }
      tabs={<WalletTabsSection onSwipeSend={setSwipeSend} onSwipeReceive={setSwipeReceive} onRowTap={setAssetDetail} />}
      sheet={
        <>
          {renderAssetDetail ? (
            <AssetDetailSheet
              target={assetDetail}
              onClose={() => setAssetDetail(null)}
              onSend={(t) => setSwipeSend({ symbol: t.symbol, chain: null, icon: t.icon, name: t.name })}
              onReceive={(t) => setSwipeReceive({ symbol: t.symbol, chain: null, icon: t.icon, name: t.name })}
              onSwap={() => setSwapOpen(true)}
              onBorrow={(t) => setBorrowSymbol(t.symbol)}
            />
          ) : null}
          {renderSwap ? <SwapDrawer isOpen={swapOpen} onClose={() => setSwapOpen(false)} /> : null}
          {renderBorrow ? (
            <VaultBorrowDrawer market={borrowMarket} isOpen={borrowMarket !== null} onClose={() => setBorrowSymbol(null)} />
          ) : null}
        </>
      }
    />
  );
}
