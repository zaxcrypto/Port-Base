"use client";

import { Maximize2, X } from "lucide-react";
import { motion } from "motion/react";
import { useRouter } from "next/navigation";
import { Suspense } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { RefundsContent, RefundsSkeleton } from "@/app/refunds/refunds-view";

/**
 * Refunds quick drawer: the same /refunds view embedded in a slide-up bottom sheet
 * (wizard layout), matching ClaimDrawer so core routes adapt identically.
 * The expand button closes the drawer and opens the full-screen /refunds page.
 */
export function RefundsDrawer({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const router = useRouter();

  const openFullPage = () => {
    onClose();
    router.push("/refunds");
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[100]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Refunds"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[32px] overflow-hidden h-[80dvh] max-h-[80dvh] flex flex-col transform-gpu"
      >
        {/* Top native drag handle pill */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-2.5 border-b border-border/40 shrink-0 min-h-[54px] gap-2">
          <h2 className="text-[15px] font-semibold text-foreground tracking-tight">Refunds</h2>

          <div className="flex items-center gap-1.5 ml-auto">
            {/* Expand to full page */}
            <button
              type="button"
              onClick={openFullPage}
              aria-label="Open full page"
              title="Open full page"
              className="size-8 rounded-full bg-muted/80 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors shrink-0 cursor-pointer"
            >
              <Maximize2 className="size-3.5" />
            </button>

            {/* Close Button */}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="size-8 rounded-full bg-muted/80 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors shrink-0 cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Content area */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-6 pb-6 pt-3 flex flex-col gap-4 thin-scrollbar">
          <Suspense fallback={<RefundsSkeleton />}>
            <RefundsContent variant="wizard" />
          </Suspense>
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
