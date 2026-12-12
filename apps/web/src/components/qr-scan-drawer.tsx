"use client";

import { X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { QrScannerOverlay } from "@/components/qr-scanner-overlay";
import type { ParsedPaymentQr } from "@/lib/qr-parser";
import { useIsMounted } from "@/lib/use-is-mounted";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";

/**
 * Scan-to-pay inside the Fazer wizard: the shared camera scanner (QrScannerOverlay
 * variant="embedded") fills a standard slide-up bottom sheet instead of taking over
 * the full screen. A successful scan bubbles up through onScan - callers usually
 * hand the parsed payment to SendDrawer via initialQrScan.
 */
export function QrScanDrawer({
  isOpen,
  onClose,
  onScan,
  onOpenMyQr,
}: {
  isOpen: boolean;
  onClose: () => void;
  onScan: (result: ParsedPaymentQr) => void;
  onOpenMyQr?: () => void;
}) {
  const mounted = useIsMounted();

  useLockBodyScroll(isOpen);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!mounted) return null;

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[100]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Scan QR code"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[32px] overflow-hidden h-[80dvh] max-h-[80dvh] flex flex-col transform-gpu select-none"
      >
        {/* Top native drag handle pill */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-2.5 border-b border-border/40 shrink-0 min-h-[54px] gap-2">
          <h2 className="text-[15px] font-semibold text-foreground tracking-tight flex-1 min-w-0">
            Scan to Pay
          </h2>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="size-8 rounded-full bg-muted/80 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors shrink-0 cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Embedded camera scanner fills the sheet */}
        <div className="flex-1 min-h-0 relative overflow-hidden">
          <QrScannerOverlay
            variant="embedded"
            isOpen={isOpen}
            onClose={onClose}
            onScan={onScan}
            onOpenMyQr={onOpenMyQr}
          />
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
