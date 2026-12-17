"use client";

import { X } from "lucide-react";
import { Suspense, useCallback, useEffect } from "react";
import { SendForm } from "@/app/(app)/send/send-form";
import type { EvmChainId } from "@/app/(app)/send/send-wizard";
import { SendSheet } from "@/app/(app)/send/send-wizard-parts";
import { DrawerPortal } from "@/components/drawer-shell";
import { formatUsdc } from "@/lib/chain";
import type { ParsedPaymentQr } from "@/lib/qr-parser";
import { PLATFORM_NAMES, type Platform } from "@/lib/platforms";
import { DEFAULT_POLICY } from "@/lib/policy";
import { useIsMounted } from "@/lib/use-is-mounted";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";
import { isAddress } from "viem";

export function SendDrawer({
  isOpen,
  onClose,
  initialQrScan,
  initialAsset,
  initialChain,
}: {
  isOpen: boolean;
  onClose: () => void;
  initialQrScan?: ParsedPaymentQr | null;
  initialAsset?: string | null;
  initialChain?: EvmChainId | "solana" | null;
}) {
  const mounted = useIsMounted();

  // Lock background body scroll and hide bottom navigation bar when drawer is open without scrollbar layout jump
  useLockBodyScroll(isOpen);

  // Close on Escape key press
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
      {/* Smooth slide-up bottom drawer card: consistent height matching Fazer standard */}
      <SendSheet>
        <Suspense
          fallback={
            <div className="p-8 text-center text-sm text-muted-foreground">Loading send form…</div>
          }
        >
          <SendForm
            passkeyAbove={formatUsdc(DEFAULT_POLICY.passkeyThreshold)}
            inDrawer
            onDone={onClose}
            initialQrScan={initialQrScan}
            initialAsset={initialAsset}
            initialChain={initialChain}
          />
        </Suspense>
      </SendSheet>
    </DrawerPortal>
  );
}
