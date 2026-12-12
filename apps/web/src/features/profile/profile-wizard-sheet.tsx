"use client";

import { motion } from "motion/react";
import { ArrowLeft, X } from "lucide-react";
import type { ReactNode } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { WizardFooter } from "@/components/wizard-footer";

/** Canonical Fazer_Wizard bottom-connected slide-up sheet (FDS §35.2). */
export function ProfileWizardSheet({
  isOpen,
  onClose,
  title,
  zIndex = "z-50",
  footer,
  children,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  zIndex?: string;
  /** Primary action rendered in the pinned bottom bar, outside the scroll body. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex={zIndex}>
      <motion.div
        layout
        role="dialog"
        aria-modal="true"
        aria-label={title}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
          layout: { duration: 0.3, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] sm:max-h-[90dvh] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Back"
          >
            <ArrowLeft className="size-4 stroke-[2.2]" />
          </button>

          <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
            {title}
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

        <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar p-5 sm:p-6 space-y-4">
          {children}
        </div>
        {footer ? <WizardFooter>{footer}</WizardFooter> : null}
      </motion.div>
    </DrawerPortal>
  );
}
