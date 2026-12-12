"use client";

import { motion } from "motion/react";
import { X, ExternalLink } from "lucide-react";
import Link from "next/link";
import { GatewayView } from "@/features/gateway/gateway-view";
import { DrawerPortal } from "@/components/drawer-shell";
import { useIsMounted } from "@/lib/use-is-mounted";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";

export function GatewayDrawer({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const mounted = useIsMounted();

  useLockBodyScroll(isOpen);

  if (!mounted) return null;

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-50">
      {/* Slide-up Bottom Sheet Drawer */}
      <motion.div
        layout
        role="dialog"
        aria-modal="true"
        aria-label="Circle Gateway"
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

        {/* Header: Centered Title, Deep-link & Close Button */}
        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-2.5 shrink-0 border-b border-border/40">
          <div className="flex items-center gap-1.5 w-16">
            <Link
              href="/gateway"
              prefetch={false}
              onClick={onClose}
              className="grid size-8 place-items-center rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              title="Open full page /gateway"
            >
              <ExternalLink className="size-3.5 stroke-[2.2]" />
            </Link>
          </div>

          <span className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
            Circle Gateway
          </span>

          <div className="flex justify-end w-16">
            <button
              type="button"
              onClick={onClose}
              className="grid size-8 place-items-center rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              aria-label="Close"
            >
              <X className="size-4 stroke-[2.5]" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 pt-1 pb-8 thin-scrollbar">
          <GatewayView isDrawer={true} />
        </div>
      </motion.div>
    </DrawerPortal>
  );
}

