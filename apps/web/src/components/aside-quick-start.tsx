"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState, useMemo, useSyncExternalStore, type ComponentType } from "react";
import { usePathname } from "next/navigation";
import {
  Send,
  ArrowDownToLine,
  Plus,
  ArrowLeftRight,
  ShieldCheck,
  MessageSquare,
  Landmark,
  PieChart,
  Settings,
  ChevronDown,
  ChevronUp,
  Pencil,
  Check,
  RotateCcw,
  type LucideIcon,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { QrScanIcon } from "@/components/qr-scan-icon";
import type { ParsedPaymentQr } from "@/lib/qr-parser";
import { getActiveUserId, onActiveUserChange } from "@/lib/active-user";
import { isResumableDrawerKey, readResumableDrawer, saveResumableDrawer } from "@/lib/resumable-drawer";
import {
  getPersistedWalletSnapshot,
  subscribePersistedWalletSnapshots,
} from "@/lib/use-live-wallet";
import { useAuthGate } from "@/lib/use-auth-gate";
import { useNetworkMode } from "@/lib/network-mode-client";
import { cn } from "@/lib/utils";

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

export type QuickDrawerKey =
  | "settings"
  | "send"
  | "portfolio"
  | "claim"
  | "receive"
  | "qr"
  | "bridge"
  | "swap"
  | "vault"
  | "chat"
  | "gateway"
  | "refunds";

export interface QuickActionItem {
  key: QuickDrawerKey;
  label: string;
  icon: LucideIcon | ComponentType<React.SVGProps<SVGSVGElement>>;
}

export const ALL_ACTIONS: Record<QuickDrawerKey, QuickActionItem> = {
  settings: { key: "settings", label: "Settings", icon: Settings },
  send: { key: "send", label: "Send", icon: Send },
  portfolio: { key: "portfolio", label: "Portfolio", icon: PieChart },
  claim: { key: "claim", label: "Claim", icon: ArrowDownToLine },
  receive: { key: "receive", label: "Receive", icon: Plus },
  qr: { key: "qr", label: "Scan", icon: QrScanIcon },
  bridge: { key: "bridge", label: "Bridge", icon: ArrowLeftRight },
  swap: { key: "swap", label: "Swap", icon: ArrowLeftRight },
  vault: { key: "vault", label: "Vault", icon: ShieldCheck },
  chat: { key: "chat", label: "Chat", icon: MessageSquare },
  gateway: { key: "gateway", label: "Gateway", icon: Landmark },
  refunds: { key: "refunds", label: "Refunds", icon: RotateCcw },
};

/** Default user order: Settings | Send | Portfolio as the first 3 items */
export const DEFAULT_ORDER: QuickDrawerKey[] = [
  "settings",
  "send",
  "portfolio",
  "claim",
  "receive",
  "qr",
  "bridge",
  "vault",
  "chat",
  "gateway",
  "refunds",
];

/** Mainnet default order: Bridge/Gateway replaced by Swap (Base mainnet rail). */
export const MAINNET_DEFAULT_ORDER: QuickDrawerKey[] = [
  "settings",
  "send",
  "portfolio",
  "claim",
  "receive",
  "qr",
  "swap",
  "vault",
  "chat",
  "refunds",
];

const MAINNET_EXCLUDED_KEYS: readonly QuickDrawerKey[] = ["bridge", "gateway"];
const TESTNET_EXCLUDED_KEYS: readonly QuickDrawerKey[] = ["swap"];

export function getSavedOrder(storageKey: string, mode: "testnet" | "mainnet" = "testnet"): QuickDrawerKey[] {
  const defaultOrder = mode === "mainnet" ? MAINNET_DEFAULT_ORDER : DEFAULT_ORDER;
  const excluded = mode === "mainnet" ? MAINNET_EXCLUDED_KEYS : TESTNET_EXCLUDED_KEYS;
  if (typeof window === "undefined") return defaultOrder;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      const parsed = JSON.parse(saved) as QuickDrawerKey[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        const validKeys = parsed.filter((k) => ALL_ACTIONS[k] && !excluded.includes(k));
        const missingKeys = defaultOrder.filter((k) => !validKeys.includes(k));
        return [...validKeys, ...missingKeys];
      }
    }
  } catch {
    // fallback
  }
  return defaultOrder;
}

export function QuickActionButton({
  item,
  index,
  isEditing,
  isSelected,
  onClick,
  prominent = false,
}: {
  item: QuickActionItem;
  index: number;
  isEditing: boolean;
  isSelected: boolean;
  onClick: () => void;
  prominent?: boolean;
}) {
  const Icon = item.icon;
  const jiggleClass = isEditing
    ? index % 2 === 0
      ? "animate-jiggle-1"
      : "animate-jiggle-2"
    : "";

  return (
    <motion.div
      layout={isEditing}
      transition={{
        type: "spring",
        stiffness: 420,
        damping: 28,
      }}
      className="flex flex-col items-center text-center p-1 select-none"
    >
      <button
        type="button"
        onClick={onClick}
        aria-label={item.label}
        className="w-full flex flex-col items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/20 rounded-2xl group transition-transform duration-[120ms] ease-[cubic-bezier(0.2,0,0,1)] cursor-pointer active:scale-[0.94] touch-manipulation [-webkit-tap-highlight-color:transparent]"
      >
        {/* Glassmorphism tile: dark mode is a translucent gradient over obsidian with a top-only
            specular edge, no bottom inner bevel, so the bottom rim stays clean. */}
        <div
          className={cn(
            "relative grid place-items-center transition-all duration-300 ease-out overflow-hidden select-none",
            prominent ? "size-[66px] rounded-[22px]" : "size-[54px] rounded-[18px]",
            // Frosted glass background (no backdrop blur: it composites each
            // tile against an already-opaque surface, so it costs GPU but changes nothing)
            "bg-gradient-to-b from-white/90 via-white/60 to-white/35 dark:from-white/[0.085] dark:via-white/[0.03] dark:to-white/[0.015] dark:bg-[#14161B]",
            // Hairline rim + bevel highlights
            "border border-white/80 dark:border-white/[0.09]",
            "shadow-[inset_0_1.5px_1px_0_rgba(255,255,255,0.95),inset_0_-1px_1px_0_rgba(0,0,0,0.04),0_6px_16px_-4px_rgba(0,0,0,0.08),0_2px_4px_rgba(0,0,0,0.02)]",
            "dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_8px_20px_rgba(0,0,0,0.35)]",
            // iOS Jiggle shake animation while in edit mode
            jiggleClass,
            // Selected item for swap highlight
            isSelected &&
              "ring-2 ring-primary ring-offset-2 ring-offset-background scale-105 shadow-lg !border-primary/80",
            // Hover response when not in edit mode
            !isEditing && [
              "group-hover:scale-105 group-hover:bg-gradient-to-b group-hover:from-white group-hover:via-white/75 group-hover:to-white/50",
              "dark:group-hover:from-white/[0.12] dark:group-hover:via-white/[0.055] dark:group-hover:to-white/[0.025]",
              "group-hover:border-white dark:group-hover:border-white/[0.16] dark:group-active:border-white/[0.16]",
              "group-hover:shadow-[inset_0_2px_2px_0_rgba(255,255,255,1),0_12px_24px_-4px_rgba(0,0,0,0.12),0_4px_8px_rgba(0,0,0,0.04)]",
              "dark:group-hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_14px_28px_-4px_rgba(0,0,0,0.5)]",
            ]
          )}
        >
          {/* Faint specular top sheen */}
          <div className="absolute inset-x-0 top-0 h-[45%] bg-gradient-to-b from-white/70 to-transparent dark:from-white/[0.05] pointer-events-none" />

          <Icon
            className={cn(
              "relative z-10 text-neutral-900 dark:text-[#F5F7FA] transition-transform duration-300 group-hover:scale-110",
              prominent ? "size-[23px]" : "size-[21px]",
            )}
            strokeWidth={2}
          />
        </div>

        <span className="mt-2 text-[11px] font-semibold text-neutral-900 dark:text-[#D8DCE3] dark:font-medium tracking-tight leading-tight transition-colors text-center truncate w-full">
          {item.label}
        </span>
      </button>
    </motion.div>
  );
}

function AsideQuickStartPanel({
  storageKey,
  address,
}: {
  storageKey: string;
  address: string | null;
}) {
  const { gate } = useAuthGate();
  const [networkMode] = useNetworkMode();
  const activeUserId = useSyncExternalStore(onActiveUserChange, getActiveUserId, () => null);
  const restoredForKeyRef = useRef<string | null>(null);
  const defaultOrder = networkMode === "mainnet" ? MAINNET_DEFAULT_ORDER : DEFAULT_ORDER;
  const [isExpanded, setIsExpanded] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [selectedSwapIndex, setSelectedSwapIndex] = useState<number | null>(null);
  const [activeDrawer, setActiveDrawer] = useState<QuickDrawerKey | null>(null);
  const [renderedDrawer, setRenderedDrawer] = useState<QuickDrawerKey | null>(null);
  const [isScanOpen, setIsScanOpen] = useState(false);
  const [renderedScan, setRenderedScan] = useState(false);
  const [scannedQr, setScannedQr] = useState<ParsedPaymentQr | null>(null);

  // Resume Swap/Bridge wizard after an App Lock unmount/remount cycle.
  useEffect(() => {
    if (!activeUserId) return;
    const scopeKey = `${activeUserId}:${networkMode}`;
    if (restoredForKeyRef.current === scopeKey) return;
    restoredForKeyRef.current = scopeKey;
    if (activeDrawer !== null) return;
    const resume = readResumableDrawer(activeUserId, networkMode, "desktop");
    if (resume) {
      queueMicrotask(() => setActiveDrawer((prev) => prev ?? resume));
    }
  }, [activeUserId, networkMode, activeDrawer]);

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

  // Lazy initialize state from localStorage
  const [order, setOrder] = useState<QuickDrawerKey[]>(() => getSavedOrder(storageKey, networkMode));

  // Save custom order to localStorage
  const saveOrder = (newOrder: QuickDrawerKey[]) => {
    setOrder(newOrder);
    try {
      localStorage.setItem(storageKey, JSON.stringify(newOrder));
    } catch {
      // ignore
    }
  };

  // Reset order to default Settings | Send | Portfolio
  const handleResetOrder = () => {
    saveOrder(defaultOrder);
    setSelectedSwapIndex(null);
  };

  const isCustomized = useMemo(() => {
    return order.some((key, i) => key !== defaultOrder[i]);
  }, [order, defaultOrder]);

  const handleActionClick = (key: QuickDrawerKey, index: number) => {
    if (isEditing) {
      if (selectedSwapIndex === null) {
        setSelectedSwapIndex(index);
      } else if (selectedSwapIndex === index) {
        // Deselect if tapped again
        setSelectedSwapIndex(null);
      } else {
        // Smoothly swap items at selectedSwapIndex and index
        const nextOrder = [...order];
        const temp = nextOrder[selectedSwapIndex];
        nextOrder[selectedSwapIndex] = nextOrder[index];
        nextOrder[index] = temp;
        saveOrder(nextOrder);
        setSelectedSwapIndex(null);
      }
      return;
    }

    // Signed-out clicks never open a drawer: they go straight to sign-in and come back.
    gate(() => {
      // "qr" opens the full-screen scanner; a successful scan flows into the Send wizard drawer
      if (key === "qr") {
        saveResumableDrawer(activeUserId, networkMode, null, "desktop");
        setIsScanOpen(true);
        return;
      }
      saveResumableDrawer(activeUserId, networkMode, isResumableDrawerKey(key) ? key : null, "desktop");
      setActiveDrawer(key);
    });
  };

  // Get active item array based on order
  const orderedItems = useMemo(() => {
    return order.map((key) => ALL_ACTIONS[key]);
  }, [order]);

  // First 3 items (always visible when collapsed): Settings | Send | Portfolio by default
  const primaryRowItems = orderedItems.slice(0, 3);
  // Every remaining item (visible when expanded) - 3 per row
  const extendedRowItems = orderedItems.slice(3);

  return (
    <>
      <section
        aria-labelledby="aside-quick-start"
        className="surface rounded-[24px] p-3.5 sm:p-4 select-none transition-all duration-300 relative"
      >
        <h2 id="aside-quick-start" className="sr-only">
          Quick Action
        </h2>

        {/* Row 1: First 3 items (Settings | Send | Portfolio by default) */}
        <div className="grid grid-cols-3 gap-2 sm:gap-2.5">
          {primaryRowItems.map((action, idx) => (
            <QuickActionButton
              key={action.key}
              item={action}
              index={idx}
              isEditing={isEditing}
              isSelected={selectedSwapIndex === idx}
              onClick={() => handleActionClick(action.key, idx)}
            />
          ))}
        </div>

        {/* Dropdown Expand Toggle: Clean downside arrow only in the middle */}
        {!isExpanded && (
          <div className="flex justify-center pt-1.5">
            <button
              type="button"
              onClick={() => setIsExpanded(true)}
              aria-label="Expand actions"
              className="p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/40 active:scale-95 transition-all cursor-pointer select-none group flex items-center justify-center"
            >
              <ChevronDown className="size-4 text-muted-foreground/80 group-hover:text-foreground transition-transform duration-200 group-hover:translate-y-0.5" />
            </button>
          </div>
        )}

        {/* Animated Collapsible Rows: Remaining 6 actions + Edit / Done & Reset controls */}
        <AnimatePresence initial={false}>
          {isExpanded && (
            <motion.div
              key="quick-start-expanded"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="overflow-hidden"
            >
              <div className="pt-2.5 space-y-2.5">
                {/* 2 remaining rows (3 items each) */}
                <div className="grid grid-cols-3 gap-2.5">
                  {extendedRowItems.map((action, extendedIdx) => {
                    const actualIdx = extendedIdx + 3;
                    return (
                      <QuickActionButton
                        key={action.key}
                        item={action}
                        index={actualIdx}
                        isEditing={isEditing}
                        isSelected={selectedSwapIndex === actualIdx}
                        onClick={() => handleActionClick(action.key, actualIdx)}
                      />
                    );
                  })}
                </div>

                {/* Edit Mode Instruction Line */}
                {isEditing && (
                  <motion.div
                    initial={{ opacity: 0, y: -3 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -3 }}
                    className="text-center pt-0.5"
                  >
                    <span className="text-[10.5px] font-medium text-muted-foreground/80 bg-muted/60 dark:bg-muted/30 px-3 py-0.5 rounded-full inline-block tracking-tight">
                      {selectedSwapIndex !== null
                        ? "Tap another item to swap places"
                        : "Tap items to rearrange"}
                    </span>
                  </motion.div>
                )}

                {/* Bottom Bar: Left Reset (Only in Edit mode), Center Chevron Up, Right Edit / Done */}
                <div className="flex items-center justify-between pt-1.5 pb-0.5 px-2">
                  {/* Left: Reset order button - ONLY visible when in edit mode and order is customized */}
                  <div className="w-16 flex items-center">
                    {isEditing && isCustomized ? (
                      <button
                        type="button"
                        onClick={handleResetOrder}
                        title="Reset to default order"
                        className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground/75 hover:text-foreground transition-colors cursor-pointer select-none py-1"
                      >
                        <RotateCcw className="size-3" />
                        <span>Reset</span>
                      </button>
                    ) : (
                      <div className="w-4" />
                    )}
                  </div>

                  {/* Center: Chevron Up to collapse */}
                  <div className="flex justify-center flex-1">
                    <button
                      type="button"
                      onClick={() => {
                        setIsExpanded(false);
                        setIsEditing(false);
                        setSelectedSwapIndex(null);
                      }}
                      aria-label="Collapse actions"
                      className="p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/40 active:scale-95 transition-all cursor-pointer select-none group flex items-center justify-center"
                    >
                      <ChevronUp className="size-4 text-muted-foreground/80 group-hover:text-foreground transition-transform duration-200 group-hover:-translate-y-0.5" />
                    </button>
                  </div>

                  {/* Right: Edit / Done button (Moved comfortably inward from the right margin) */}
                  <div className="w-20 flex justify-end pr-2">
                    {isEditing ? (
                      <button
                        type="button"
                        onClick={() => {
                          setIsEditing(false);
                          setSelectedSwapIndex(null);
                        }}
                        className={cn(
                          "flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold transition-all cursor-pointer select-none active:scale-95",
                          // White in white theme, Dark Card in dark theme
                          "bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50",
                          "dark:bg-card dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-muted"
                        )}
                      >
                        <Check className="size-3 stroke-[2.5]" />
                        <span>Done</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          gate(() => {
                            setIsEditing(true);
                            setSelectedSwapIndex(null);
                          })
                        }
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium text-muted-foreground/80 hover:text-foreground transition-all cursor-pointer select-none hover:bg-muted/50"
                      >
                        <Pencil className="size-3" />
                        <span>Edit</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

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
            saveResumableDrawer(activeUserId, networkMode, null, "desktop");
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
            saveResumableDrawer(activeUserId, networkMode, null, "desktop");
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

function subscribeQuickStartSnapshot(notify: () => void): () => void {
  const offSnapshots = subscribePersistedWalletSnapshots(notify);
  const offUser = onActiveUserChange(notify);
  return () => {
    offSnapshots();
    offUser();
  };
}

/**
 * Top-level AsideQuickStart wrapper keyed by `${storageKey}-${pathname}`
 * This guarantees:
 * 1. Fresh state on navigation (never stays open or auto-extends when clicking left navigation)
 * 2. Proper per-user layout loading without useEffect setState anti-patterns
 */
export function AsideQuickStart() {
  const pathname = usePathname();
  const [networkMode] = useNetworkMode();
  const activeUserId = useSyncExternalStore(onActiveUserChange, getActiveUserId, () => null);
  const lastPathnameRef = useRef(pathname);
  // Clear desktop resume marker when navigating to a different route so stale drawers never reopen.
  useEffect(() => {
    if (lastPathnameRef.current !== pathname) {
      lastPathnameRef.current = pathname;
      saveResumableDrawer(activeUserId, networkMode, null, "desktop");
    }
  }, [pathname, activeUserId, networkMode]);
  // The grid needs the wallet address only for its per-address order key and the Receive drawer.
  // Read it from the persisted wallet snapshot instead of fetching /api/wallet on every shell
  // mount; the Receive drawer's own gated useLiveWallet fills in any missing address when opened.
  const address = useSyncExternalStore(
    subscribeQuickStartSnapshot,
    () => getPersistedWalletSnapshot(getActiveUserId(), networkMode)?.walletAddress ?? null,
    () => null,
  );

  const storageKey = useMemo(() => {
    return address
      ? `fazer_quick_actions_order_${address.toLowerCase()}`
      : "fazer_quick_actions_order_guest";
  }, [address]);

  return (
    <AsideQuickStartPanel
      key={`${storageKey}-${pathname}-${networkMode}`}
      storageKey={storageKey}
      address={address}
    />
  );
}
