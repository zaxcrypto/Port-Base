"use client";

import { History, X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { ActivityList } from "@/components/activity";
import { DrawerPortal } from "@/components/drawer-shell";
import { PageHeader } from "@/components/page-header";
import { SwapView, type SwapStep } from "@/components/swap-view";
import { cn } from "@/lib/utils";

export function SwapPageClient() {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [step, setStep] = useState<SwapStep>("entry");
  const stretchCard = step === "entry" || step === "review";

  useEffect(() => {
    if (!historyOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHistoryOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [historyOpen]);

  const historyButton = (
    <button
      type="button"
      onClick={() => setHistoryOpen(true)}
      aria-label="Swap History"
      title="Swap History"
      className="size-9 sm:size-10 rounded-full bg-white/12 hover:bg-white/22 xl:bg-white xl:hover:bg-neutral-50 xl:text-neutral-900 xl:border xl:border-black/10 xl:dark:bg-[#12151c] xl:dark:text-white xl:dark:border-white/15 xl:dark:hover:bg-[#1a1e27] active:scale-95 text-white flex items-center justify-center transition-all cursor-pointer backdrop-blur-xs shadow-xs shrink-0"
    >
      <History className="size-4.5" />
    </button>
  );

  return (
    <>
      <PageHeader title="Swap" rightAction={historyButton} />
      <div className="mx-auto flex min-h-0 w-full flex-1 flex-col overflow-y-auto px-4 pb-0 no-scrollbar sm:px-6 md:px-8 xl:max-w-lg xl:px-0 xl:pb-6">
        <div className="flex flex-1 flex-col pb-24 xl:flex-none xl:pb-0">
          <div
            className={cn(
              "flex flex-col xl:flex-none rounded-[28px] sm:rounded-[32px] bg-card border border-border/80 shadow-xs p-4 sm:p-5",
              stretchCard && "flex-1"
            )}
          >
            <SwapView onStepChange={setStep} />
          </div>
        </div>
      </div>

      <DrawerPortal isOpen={historyOpen} onClose={() => setHistoryOpen(false)}>
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Swap History"
          layout
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{
            duration: 0.34,
            ease: [0.16, 1, 0.3, 1],
            layout: { duration: 0.28, ease: [0.16, 1, 0.3, 1] },
          }}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-lg max-h-[85dvh] rounded-t-[36px] bg-card border-t border-x border-border shadow-xl flex flex-col overflow-hidden"
        >
          <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

          <div className="flex items-center justify-between px-6 pt-3 pb-3 border-b border-border/60 shrink-0">
            <h2 className="text-[18px] font-semibold tracking-tight text-foreground">
              Swap History
            </h2>
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              aria-label="Close swap history"
              className="size-8 rounded-full bg-muted/70 hover:bg-muted flex items-center justify-center text-foreground transition-colors cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y no-scrollbar p-4 sm:p-5 pb-8">
            <ActivityList inDrawer />
          </div>
        </motion.div>
      </DrawerPortal>
    </>
  );
}
