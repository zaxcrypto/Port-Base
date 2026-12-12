"use client";

import { motion } from "motion/react";
import { X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { WizardFooter } from "@/components/wizard-footer";
import { GlassTabs } from "@/components/glass-tabs";
import { TokenChainList } from "@/components/token-chain-list";
import { DefiPositionList } from "@/components/defi-position-list";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { primaryChainIdForMode } from "@/lib/chain";
import { useNetworkMode } from "@/lib/network-mode-client";
import { resolveChainBalanceDisplay } from "@/lib/wallet-display-state";

export interface PortfolioDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

const emptySubscribe = () => () => {};

const PORTFOLIO_TABS: { key: "tokens" | "defi"; label: string }[] = [
  { key: "tokens", label: "Tokens" },
  { key: "defi", label: "DeFi" },
];

export function PortfolioDrawer({ isOpen, onClose }: PortfolioDrawerProps) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [activeTab, setActiveTab] = useState<"tokens" | "defi">("tokens");
  const { remote, multiChainBalances, isMultiChainLoading, persistedSnapshot } = useLiveWallet({
    enabled: isOpen,
    includeNotifications: false,
    subscribeStream: isOpen,
  });
  const [networkMode] = useNetworkMode();

  useLockBodyScroll(isOpen);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!mounted) return null;

  const wallet = remote.status === "ready" ? remote.data.wallet : null;
  const arcDisplay = resolveChainBalanceDisplay({
    remoteStatus: remote.status,
    walletBalance: wallet?.balance ?? null,
    multiChainBalance: multiChainBalances[primaryChainIdForMode(networkMode)]?.usdc,
    snapshotBalance: persistedSnapshot?.balance,
  });
  const balance = arcDisplay.kind === "value" ? arcDisplay.usdc : undefined;

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-50">
      {/* Slide-up Bottom Sheet Drawer: connected directly to the screen bottom */}
      <motion.div
        layout
        role="dialog"
        aria-modal="true"
        aria-label="Portfolio Breakdown"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
          layout: { duration: 0.3, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col h-[85dvh] max-h-[85dvh] transform-gpu"
      >
        {/* Top native drag pill */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        {/* Header: Centered Title & Close Button */}
        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3.5 shrink-0 border-b border-border/40">
          <div className="size-8 shrink-0 pointer-events-none" aria-hidden="true" />
          <h2 className="text-[18px] sm:text-[20px] font-bold tracking-tight text-foreground text-center">
            Portfolio
          </h2>

          <button
            type="button"
            onClick={onClose}
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Top Tab Selectors: Tokens | DeFi */}
        <div className="px-5 sm:px-6 pb-2 shrink-0">
          <GlassTabs
            tabs={PORTFOLIO_TABS}
            active={activeTab}
            onChange={setActiveTab}
            ariaLabel="Portfolio sections"
          />
        </div>

        {/* Scrollable Content List */}
        <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar px-5 sm:px-6 py-3">
          {activeTab === "tokens" ? (
            <TokenChainList
              currentWalletBalance={balance}
              multiChainBalances={multiChainBalances}
              isLoading={arcDisplay.kind === "loading"}
              isMultiChainLoading={isMultiChainLoading}
              inDrawer={true}
              networkMode={networkMode}
              ethBalance={wallet?.ethBalance !== undefined ? Number(wallet.ethBalance) : undefined}
              ethPrice={wallet?.ethPrice}
            />
          ) : (
            <DefiPositionList inDrawer={true} />
          )}
        </div>

        {/* Centered Cute Done Button */}
        <WizardFooter hairline className="bg-card">
          <button
            type="button"
            onClick={onClose}
            className="h-10 min-w-[130px] px-9 rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center"
          >
            Done
          </button>
        </WizardFooter>
      </motion.div>
    </DrawerPortal>
  );
}
