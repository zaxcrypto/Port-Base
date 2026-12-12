"use client";

import { motion } from "motion/react";
import { useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { DrawerPortal } from "@/components/drawer-shell";
import { SwapView } from "@/components/swap-view";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";

const emptySubscribe = () => () => {};

export function SwapDrawer({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  useLockBodyScroll(isOpen);
  if (!mounted) return null;

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-50">
      <motion.div
        layout
        role="dialog"
        aria-modal="true"
        aria-label="Swap"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] }, layout: { duration: 0.3, ease: [0.16, 1, 0.3, 1] } }}
        className="relative z-10 flex max-h-[92dvh] w-full max-w-lg transform-gpu flex-col overflow-hidden rounded-t-[36px] border-t border-border bg-card shadow-2xl"
      >
        <div className="mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-slate-300 dark:bg-slate-700" />
        <div className="relative flex shrink-0 items-center justify-between border-b border-border/40 px-5 pb-2.5 pt-3.5 sm:px-6">
          <div className="size-8 shrink-0" />
          <span className="text-center text-[17px] font-bold tracking-tight text-foreground sm:text-[18px]">Swap</span>
          <button type="button" onClick={onClose} className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-muted/70 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="Close">
            <X className="size-4 stroke-[2.5]" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-8 pt-1 thin-scrollbar sm:px-6 flex flex-col">
          <SwapView active={isOpen} onClose={onClose} />
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
