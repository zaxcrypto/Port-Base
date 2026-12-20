"use client";

import dynamic from "next/dynamic";
import { useState, useMemo, useEffect, useRef, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { X } from "lucide-react";
import { motion } from "motion/react";
import { DrawerPortal } from "@/components/drawer-shell";
import {
  ALL_ACTIONS,
  getSavedOrder,
  QuickActionButton,
  type QuickDrawerKey,
} from "@/components/aside-quick-start";
import type { ParsedPaymentQr } from "@/lib/qr-parser";

const SendDrawer = dynamic(() => import("@/components/send-drawer").then((m) => m.SendDrawer), { ssr: false });
const ClaimDrawer = dynamic(() => import("@/components/claim-drawer").then((m) => m.ClaimDrawer), { ssr: false });
const ReceiveDrawer = dynamic(() => import("@/components/receive-drawer").then((m) => m.ReceiveDrawer), { ssr: false });
const CctpBridgeDrawer = dynamic(() => import("@/components/cctp-bridge-drawer").then((m) => m.CctpBridgeDrawer), { ssr: false });
const VaultsDrawer = dynamic(() => import("@/components/vaults-drawer").then((m) => m.VaultsDrawer), { ssr: false });
const GatewayDrawer = dynamic(() => import("@/components/gateway-drawer").then((m) => m.GatewayDrawer), { ssr: false });
const ChatDrawer = dynamic(() => import("@/components/chat-drawer").then((m) => m.ChatDrawer), { ssr: false });
const PortfolioDrawer = dynamic(() => import("@/components/portfolio-drawer").then((m) => m.PortfolioDrawer), { ssr: false });
const QuickSettingsDrawer = dynamic(() => import("@/components/quick-settings-drawer").then((m) => m.QuickSettingsDrawer), { ssr: false });
const RefundsDrawer = dynamic(() => import("@/components/refunds-drawer").then((m) => m.RefundsDrawer), { ssr: false });
const SwapDrawer = dynamic(() => import("@/components/swap-drawer").then((m) => m.SwapDrawer), { ssr: false });
const QrScanDrawer = dynamic(() => import("@/components/qr-scan-drawer").then((m) => m.QrScanDrawer), { ssr: false });
import { getActiveUserId, onActiveUserChange } from "@/lib/active-user";
import { isResumableDrawerKey, readResumableDrawer, saveResumableDrawer } from "@/lib/resumable-drawer";
import {
  getPersistedWalletSnapshot,
  subscribePersistedWalletSnapshots,
} from "@/lib/use-live-wallet";
import { useAuthGate } from "@/lib/use-auth-gate";
import { useNetworkMode } from "@/lib/network-mode-client";
import { useIsMounted } from "@/lib/use-is-mounted";

function subscribeQuickActionSnapshot(notify: () => void): () => void {
  const offSnapshots = subscribePersistedWalletSnapshots(notify);
  const offUser = onActiveUserChange(notify);
  return () => {
    offSnapshots();
    offUser();
  };
}

export function MobileMoreDrawer({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const mounted = useIsMounted();
  const pathname = usePathname();
  const [activeDrawer, setActiveDrawer] = useState<QuickDrawerKey | null>(null);
  const [renderedDrawer, setRenderedDrawer] = useState<QuickDrawerKey | null>(null);
  const [isScanOpen, setIsScanOpen] = useState(false);
  const [renderedScan, setRenderedScan] = useState(false);
  const [scannedQr, setScannedQr] = useState<ParsedPaymentQr | null>(null);
  const [lastPathname, setLastPathname] = useState(pathname);

  const { gate } = useAuthGate();
  const [networkMode] = useNetworkMode();
  const activeUserId = useSyncExternalStore(onActiveUserChange, getActiveUserId, () => null);
  const restoredForKeyRef = useRef<string | null>(null);

  // Close any open quick drawer when navigating between routes so stale drawers never flash.
  if (pathname !== lastPathname) {
    setLastPathname(pathname);
    if (activeDrawer !== null) setActiveDrawer(null);
    if (isScanOpen) setIsScanOpen(false);
    saveResumableDrawer(activeUserId, networkMode, null, "mobile");
  }

  // Resume Swap/Bridge wizard after an App Lock unmount/remount cycle (without keeping children mounted while locked).
  useEffect(() => {
    if (!activeUserId) return;
    const scopeKey = `${activeUserId}:${networkMode}`;
    if (restoredForKeyRef.current === scopeKey) return;
    restoredForKeyRef.current = scopeKey;
    if (activeDrawer !== null) return;
    const resume = readResumableDrawer(activeUserId, networkMode, "mobile");
    if (resume) {
      queueMicrotask(() => setActiveDrawer((prev) => prev ?? resume));
    }
  }, [activeUserId, networkMode, activeDrawer]);

  // Same as AsideQuickStart: the persisted wallet snapshot supplies the address without a
  // /api/wallet fetch on every mount; ReceiveDrawer's gated useLiveWallet covers any miss.
  const address = useSyncExternalStore(
    subscribeQuickActionSnapshot,
    () => getPersistedWalletSnapshot(getActiveUserId(), networkMode)?.walletAddress ?? null,
    () => null,
  );

  const storageKey = useMemo(() => {
    return address
      ? `fazer_quick_actions_order_${address.toLowerCase()}`
      : "fazer_quick_actions_order_guest";
  }, [address]);

  const order = useMemo<QuickDrawerKey[]>(
    () => getSavedOrder(storageKey, networkMode),
    [storageKey, networkMode],
  );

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

  // Lazy-mount only the active drawer; hold it for 260ms on close so the exit animation completes.
  if (activeDrawer !== null && activeDrawer !== renderedDrawer) {
    setRenderedDrawer(activeDrawer);
  }
  if (isScanOpen && !renderedScan) {
    setRenderedScan(true);
  }

  useEffect(() => {
    if (activeDrawer !== null || renderedDrawer === null) return;
    const timer = setTimeout(() => setRenderedDrawer(null), 260);
    return () => clearTimeout(timer);
  }, [activeDrawer, renderedDrawer]);

  useEffect(() => {
    if (isScanOpen || !renderedScan) return;
    const timer = setTimeout(() => setRenderedScan(false), 260);
    return () => clearTimeout(timer);
  }, [isScanOpen, renderedScan]);

  const handleActionClick = (key: QuickDrawerKey) => {
    // Signed-out clicks never open a drawer: they go straight to sign-in and come back.
    gate(() => {
      // Close the More drawer and open the selected feature drawer
      onClose();
      // "qr" opens the full-screen scanner; a successful scan flows into the Send wizard drawer
      if (key === "qr") {
        saveResumableDrawer(activeUserId, networkMode, null, "mobile");
        setIsScanOpen(true);
        return;
      }
      saveResumableDrawer(activeUserId, networkMode, isResumableDrawerKey(key) ? key : null, "mobile");
      setActiveDrawer(key);
    });
  };

  const orderedItems = useMemo(() => {
    return order.map((key) => ALL_ACTIONS[key]);
  }, [order]);

  if (!mounted) return null;

  return (
    <>
      <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[100]">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Quick Actions"
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10 w-full max-w-lg bg-card dark:bg-[#0B0C10] border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col transform-gpu select-none max-h-[88dvh]"
        >
          {/* Native iOS drag handle pill */}
          <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

          {/* Top Header: Centered Title + Right Close Button */}
          <div className="relative flex items-center justify-between px-5 pt-2 pb-2.5 shrink-0 border-b border-border/40">
            {/* Left Spacer to perfectly balance the right Close button */}
            <div className="size-8 shrink-0" />

            {/* Centered Title */}
            <h2 className="text-[16px] sm:text-[17px] font-bold text-foreground tracking-tight text-center">
              Quick Actions
            </h2>

            {/* Right Close Button */}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="size-8 rounded-full bg-muted/60 hover:bg-muted dark:bg-[#232730] dark:hover:bg-[#2B303A] dark:text-[#D8DCE3] active:scale-95 text-muted-foreground flex items-center justify-center transition-all cursor-pointer shrink-0"
            >
              <X className="size-4 stroke-[2.2]" />
            </button>
          </div>

          {/* 3-column grid of Liquid Glassmorphism quick-action buttons */}
          <div className="flex-1 min-h-0 p-4 sm:p-5 overflow-y-auto overscroll-contain no-scrollbar pb-8">
            <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
              {orderedItems.map((action, idx) => (
                <QuickActionButton
                  key={action.key}
                  item={action}
                  index={idx}
                  isEditing={false}
                  isSelected={false}
                  prominent
                  onClick={() => handleActionClick(action.key)}
                />
              ))}
            </div>
          </div>
        </motion.div>
      </DrawerPortal>

      {/* Connected Drawers (lazy-mounted only when opened) */}
      {renderedDrawer === "send" ? (
        <SendDrawer
          isOpen={activeDrawer === "send"}
          initialQrScan={scannedQr}
          onClose={() => {
            setActiveDrawer(null);
            setScannedQr(null);
          }}
        />
      ) : null}

      {renderedScan ? (
        <QrScanDrawer
          isOpen={isScanOpen}
          onClose={() => setIsScanOpen(false)}
          onScan={(parsed) => {
            setScannedQr(parsed);
            setActiveDrawer("send");
          }}
          onOpenMyQr={() => setActiveDrawer("receive")}
        />
      ) : null}

      {renderedDrawer === "claim" ? (
        <ClaimDrawer
          isOpen={activeDrawer === "claim"}
          onClose={() => setActiveDrawer(null)}
        />
      ) : null}

      {renderedDrawer === "refunds" ? (
        <RefundsDrawer
          isOpen={activeDrawer === "refunds"}
          onClose={() => setActiveDrawer(null)}
        />
      ) : null}

      {renderedDrawer === "receive" ? (
        <ReceiveDrawer
          isOpen={activeDrawer === "receive"}
          onClose={() => setActiveDrawer(null)}
          address={address}
        />
      ) : null}

      {renderedDrawer === "bridge" ? (
        <CctpBridgeDrawer
          isOpen={activeDrawer === "bridge"}
          onClose={() => {
            saveResumableDrawer(activeUserId, networkMode, null, "mobile");
            setActiveDrawer(null);
          }}
        />
      ) : null}

      {renderedDrawer === "vault" ? (
        <VaultsDrawer
          isOpen={activeDrawer === "vault"}
          onClose={() => setActiveDrawer(null)}
        />
      ) : null}

      {renderedDrawer === "chat" ? (
        <ChatDrawer
          isOpen={activeDrawer === "chat"}
          onClose={() => setActiveDrawer(null)}
        />
      ) : null}

      {renderedDrawer === "swap" ? (
        <SwapDrawer
          isOpen={activeDrawer === "swap"}
          onClose={() => {
            saveResumableDrawer(activeUserId, networkMode, null, "mobile");
            setActiveDrawer(null);
          }}
        />
      ) : null}

      {renderedDrawer === "gateway" ? (
        <GatewayDrawer
          isOpen={activeDrawer === "gateway"}
          onClose={() => setActiveDrawer(null)}
        />
      ) : null}

      {renderedDrawer === "portfolio" ? (
        <PortfolioDrawer
          isOpen={activeDrawer === "portfolio"}
          onClose={() => setActiveDrawer(null)}
        />
      ) : null}

      {renderedDrawer === "settings" ? (
        <QuickSettingsDrawer
          isOpen={activeDrawer === "settings"}
          onClose={() => setActiveDrawer(null)}
        />
      ) : null}
    </>
  );
}
