"use client";

import { motion } from "motion/react";
import { useState, useSyncExternalStore } from "react";
import { History, X } from "lucide-react";
import { BridgeHistoryDrawer } from "@/components/bridge-history-drawer";
import { CctpBridgeView, SUPPORTED_CHAINS, type ChainOption } from "@/components/cctp-bridge-view";
import { DrawerPortal } from "@/components/drawer-shell";
import { useBridge } from "@/lib/bridge-context";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";

export { SUPPORTED_CHAINS, type ChainOption };

const emptySubscribe = () => () => { };

export function CctpBridgeDrawer({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { txState, resetBridge } = useBridge();

  useLockBodyScroll(isOpen);

  if (!mounted) return null;

  const handleClose = () => {
    if (txState?.isCompleted) {
      resetBridge();
    }
    onClose();
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={handleClose} zIndex="z-50">
      {/* Slide-up Bottom Sheet Drawer */}
      <motion.div
        layout
        role="dialog"
        aria-modal="true"
        aria-label="CCTP Bridge"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
          layout: { duration: 0.3, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[92dvh] transform-gpu"
      >
        {/* Top native drag pill */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        {/* Header: Left History, Centered Title & Close Button */}
        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-2.5 shrink-0 border-b border-border/40">
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            className="grid size-8 place-items-center rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Bridge History"
            title="Bridge History"
          >
            <History className="size-4 stroke-[2.2]" />
          </button>
          <span className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
            CCTP Bridge
          </span>
          <button
            type="button"
            onClick={handleClose}
            className="grid size-8 place-items-center rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="size-4 stroke-[2.5]" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 pb-8 pt-1 thin-scrollbar">
          <CctpBridgeView isDrawer={true} active={isOpen} onClose={handleClose} />
        </div>
      </motion.div>
      <BridgeHistoryDrawer isOpen={historyOpen} onClose={() => setHistoryOpen(false)} />
    </DrawerPortal>
  );
}
