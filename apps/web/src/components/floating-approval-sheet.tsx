"use client";

import { motion } from "motion/react";
import { ApprovalPrompt, PasskeyApprovalSheet } from "@/components/approval-prompt";
import { DrawerPortal } from "@/components/drawer-shell";
import type { Approver } from "@/lib/use-approval";

/**
 * Floating approval prompts use the same canonical bottom-anchored sliding sheet geometry as every
 * other credential prompt. The passkey step sheets separately through PasskeyApprovalSheet and PIN
 * asks portal separately inside ApprovalPrompt - this sheet only frames the legacy password ask.
 */
export function FloatingApprovalSheet({ approver }: { approver: Approver }) {
  const pinAsk = Boolean(approver.ask?.isPin);
  const open = Boolean(approver.ask) && !pinAsk;

  return (
    <>
      {pinAsk ? <ApprovalPrompt approver={approver} /> : null}
      <PasskeyApprovalSheet approver={approver} />
      <DrawerPortal isOpen={open} onClose={approver.cancel} zIndex="z-[150]">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Approve this action"
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10 w-full max-w-lg rounded-t-[28px] border-t border-border bg-card shadow-2xl"
        >
          <div className="mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25" aria-hidden="true" />
          <div className="space-y-3 p-5 pb-[max(20px,env(safe-area-inset-bottom))] sm:p-6">
            <ApprovalPrompt approver={approver} />
          </div>
        </motion.div>
      </DrawerPortal>
    </>
  );
}
