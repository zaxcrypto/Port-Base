"use client";

import { motion } from "motion/react";
import { DrawerPortal } from "@/components/drawer-shell";
import { useIsMounted } from "@/lib/use-is-mounted";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";
import { ChatPageView } from "@/features/chat/chat-page-view";

export function ChatDrawer({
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
      {/* Slide-up Bottom Sheet Drawer (Canonical Fazer_Wizard) */}
      <motion.div
        layout
        role="dialog"
        aria-modal="true"
        aria-label="Messages"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
          layout: { duration: 0.3, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col h-[88dvh] max-h-[860px] transform-gpu select-none"
      >
        {/* Top native drag pill */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <ChatPageView inDrawer onCloseDrawer={onClose} />
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
