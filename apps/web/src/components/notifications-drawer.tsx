"use client";

import { useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "motion/react";
import {
  ArrowLeftRight,
  Bell,
  CheckCheck,
  Loader2,
  MessageCircle,
  Phone,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useExtensionSurface, withSurface } from "@/lib/extension-surface";
import { DrawerPortal } from "@/components/drawer-shell";
import { toast } from "@/components/dynamic-island-toast";
import { useNavTransition } from "@/components/nav-transition-context";
import { CompactPagination } from "@/components/ui/compact-pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { useChat } from "@/features/chat/chat-context";
import { formatNotificationTime, useNotifications } from "@/lib/use-notifications";
import { cctpChainListForMode } from "@/lib/cctp-chains";
import type { NetworkMode } from "@/lib/network-mode";
import { useNetworkMode } from "@/lib/network-mode-client";
import { swapAssetIcon, swapPairFromNotification } from "@/lib/notification-swap";
import { notificationAssetLabel, notificationAssetSymbol, notificationChain } from "@/lib/notification-assets";
import { STACKED_CARD_CLASS, STACKED_CARD_OVERLAP } from "@/lib/stacked-card";
import type {
  NotificationFilter,
  NotificationItemDto,
  NotificationMetadataDto,
} from "@/lib/api/contract";
import { cn } from "@/lib/utils";

function initials(name?: string) {
  const parts = (name ?? "Fazer user").trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "F") + (parts[1]?.[0] ?? "");
}

const EXPLICIT_TESTNET_PATTERN = /\b(sepolia|testnet|amoy|fuji|devnet)\b/i;

function matchChainInList(value: string, list: ReturnType<typeof cctpChainListForMode>) {
  const normalized = value.toLowerCase();
  return (
    list.find(
      (chain) =>
        chain.id === normalized ||
        chain.name.toLowerCase() === normalized ||
        chain.shortName.toLowerCase() === normalized ||
        normalized.includes(chain.id) ||
        normalized.includes(chain.shortName.toLowerCase()),
    ) ?? null
  );
}

/**
 * Resolves chain display metadata for a notification row in the active network mode so
 * Mainnet rows display "Base" instead of "Base Sepolia". Strings that explicitly name a
 * testnet (e.g. "Base Sepolia") fall back to the testnet registry.
 */
export function resolveNotificationChainDetails(value?: string | null, networkMode: NetworkMode = "mainnet") {
  if (!value) return null;
  const primaryList = cctpChainListForMode(networkMode);
  if (networkMode === "mainnet" && EXPLICIT_TESTNET_PATTERN.test(value)) {
    return matchChainInList(value, cctpChainListForMode("testnet")) ?? matchChainInList(value, primaryList);
  }
  const hit = matchChainInList(value, primaryList);
  if (hit) return hit;
  return networkMode === "mainnet" ? null : matchChainInList(value, cctpChainListForMode("mainnet"));
}

function chainDetails(value?: string | null, networkMode: NetworkMode = "mainnet") {
  return resolveNotificationChainDetails(value, networkMode);
}

function SenderAvatar({ sender }: { sender?: NotificationMetadataDto["sender"] }) {
  const label = sender?.name || sender?.username || "Fazer user";
  if (sender?.avatarUrl) {
    return (
      <Image
        src={sender.avatarUrl}
        alt={label}
        width={38}
        height={38}
        className="size-9.5 rounded-full object-cover shrink-0"
      />
    );
  }
  return (
    <div className="size-9.5 rounded-full bg-muted/80 text-foreground/80 grid place-items-center shrink-0 text-[11px] font-bold uppercase tracking-wide">
      {initials(label)}
    </div>
  );
}

function UsdcBadge({ chain, symbol = "USDC" }: { chain?: ReturnType<typeof chainDetails>; symbol?: string | null }) {
  const assetSymbol = (symbol ?? "USDC").trim().toUpperCase() || "USDC";
  const assetIcon = swapAssetIcon(assetSymbol);
  return (
    <div className="relative size-9.5 shrink-0">
      {assetIcon ? (
        <Image
          src={assetIcon}
          alt={assetSymbol}
          width={38}
          height={38}
          className="size-9.5 rounded-full object-contain shrink-0"
        />
      ) : (
        <div className="size-9.5 rounded-full bg-muted border border-border/80 grid place-items-center shrink-0 text-[9px] font-bold text-foreground">
          {assetSymbol.slice(0, 4)}
        </div>
      )}
      {chain ? (
        <Image
          src={chain.icon}
          alt={chain.name}
          width={15}
          height={15}
          className="absolute -right-0.5 -bottom-0.5 size-3.5 rounded-full ring-2 ring-card bg-card object-contain"
        />
      ) : null}
    </div>
  );
}

function ChainLogo({ chain, className }: { chain: NonNullable<ReturnType<typeof chainDetails>>; className?: string }) {
  return (
    <Image
      src={chain.icon}
      alt={chain.name}
      width={24}
      height={24}
      className={cn("size-6 rounded-full object-contain shrink-0", className)}
    />
  );
}

function BridgeVisual({ metadata, networkMode }: { metadata?: NotificationMetadataDto | null; networkMode: NetworkMode }) {
  const source = chainDetails(metadata?.sourceChain, networkMode);
  const dest = chainDetails(metadata?.destChain, networkMode);
  // Every visual in the list keeps the same 38px footprint so titles line up row to row:
  // a cross-chain transfer reads as the source chain top-left and the destination bottom-right,
  // the halo ring keeping the overlap crisp instead of a wide sprawl of three icons.
  if (source && dest) {
    return (
      <div className="relative size-9.5 shrink-0 select-none">
        <ChainLogo chain={source} className="absolute left-0 top-0 z-10 size-[26px]" />
        <ChainLogo chain={dest} className="absolute right-0 bottom-0 z-20 size-[26px] ring-2 ring-card bg-card" />
      </div>
    );
  }
  const single = dest ?? source;
  if (single) {
    return (
      <Image
        src={single.icon}
        alt={single.name}
        width={38}
        height={38}
        className="size-9.5 rounded-full object-contain shrink-0"
      />
    );
  }
  return <UsdcBadge />;
}

function SwapLogo({ symbol, className }: { symbol: string; className?: string }) {
  const icon = swapAssetIcon(symbol);
  if (icon) {
    return (
      <Image
        src={icon}
        alt={symbol}
        width={28}
        height={28}
        className={cn("size-7 rounded-full object-contain shrink-0 ring-2 ring-card bg-card", className)}
      />
    );
  }
  return (
    <div
      className={cn(
        "size-7 rounded-full bg-muted grid place-items-center shrink-0 ring-2 ring-card text-muted-foreground",
        className,
      )}
      aria-label={symbol}
    >
      <ArrowLeftRight className="size-3.5" />
    </div>
  );
}

function SwapVisual({ from, to }: { from: string; to: string }) {
  // Same 38px footprint as every other row: the sold asset sits top-left, the bought one
  // bottom-right with a halo ring, so the pair reads as one compact unit. The chain badge is
  // dropped here on purpose - a swap is single-chain and the body already names the chain.
  return (
    <div className="relative size-9.5 shrink-0 select-none">
      <SwapLogo symbol={from} className="absolute left-0 top-0 z-10 size-[26px]" />
      <SwapLogo symbol={to} className="absolute right-0 bottom-0 z-20 size-[26px]" />
    </div>
  );
}

function notificationCategory(item: NotificationItemDto): NonNullable<NotificationMetadataDto["category"]> {
  if (item.metadata?.category) return item.metadata.category;
  if (item.title.toLowerCase().includes("call")) return "call";
  if (item.title.toLowerCase().includes("bridge")) return "bridge";
  if (item.title.toLowerCase().includes("gateway")) return "gateway";
  if (item.type === "payment") return "payment";
  if (item.type === "security") return "security";
  return "system";
}

function NotificationIcon({ item, networkMode }: { item: NotificationItemDto; networkMode: NetworkMode }) {
  const category = notificationCategory(item);
  if (category === "chat" || category === "call") {
    return <SenderAvatar sender={item.metadata?.sender} />;
  }
  if (category === "bridge" || category === "gateway") {
    return <BridgeVisual metadata={item.metadata} networkMode={networkMode} />;
  }
  const swapPair = swapPairFromNotification({ title: item.title, body: item.body, metadata: item.metadata });
  if (swapPair) {
    return <SwapVisual from={swapPair.from} to={swapPair.to} />;
  }
  if (category === "payment") return <UsdcBadge chain={chainDetails(notificationChain({ body: item.body, metadata: item.metadata }), networkMode)} symbol={notificationAssetSymbol({ title: item.title, body: item.body, metadata: item.metadata })} />;
  if (category === "security") {
    return (
      <div className="size-9.5 rounded-full bg-muted/70 grid place-items-center shrink-0 text-muted-foreground">
        <ShieldCheck className="size-4.5" />
      </div>
    );
  }
  return (
    <div className="size-9.5 rounded-full bg-muted/70 grid place-items-center shrink-0 text-muted-foreground">
      <Bell className="size-4.5" />
    </div>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="min-w-0 text-right font-semibold text-foreground truncate">{children}</span>
    </div>
  );
}

function expandedDetails(item: NotificationItemDto, networkMode: NetworkMode) {
  const metadata = item.metadata;
  const category = notificationCategory(item);
  const source = chainDetails(metadata?.sourceChain, networkMode);
  const dest = chainDetails(metadata?.destChain, networkMode);
  const chain = chainDetails(metadata?.chain, networkMode);
  const sender = metadata?.sender;
  const timestamp = new Date(item.createdAt).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  return (
    <div className="space-y-2.5 text-[12.5px] sm:text-[13px]">
      <DetailRow label="Status">
        <span className={cn(metadata?.status === "Completed" && "text-success")}>
          {metadata?.status ?? (item.readAt ? "Read" : "Unread")}
        </span>
      </DetailRow>
      {sender ? (
        <DetailRow label={category === "call" ? "Caller" : "From"}>
          <span className="inline-flex items-center gap-2 min-w-0">
            <span className="truncate">{sender.name || "Fazer user"}</span>
            {sender.username ? <span className="text-muted-foreground">@{sender.username}</span> : null}
          </span>
        </DetailRow>
      ) : null}
      {source || dest ? (
        <DetailRow label="Route">
          <span className="inline-flex items-center justify-end gap-1.5 min-w-0">
            {source ? (
              <>
                <Image src={source.icon} alt={source.name} width={16} height={16} className="size-4 rounded-full" />
                <span>{source.shortName}</span>
              </>
            ) : null}
            <span className="text-muted-foreground">→</span>
            <Image src="/brand/usdc-token.svg" alt="USDC" width={16} height={16} className="size-4 rounded-full" />
            <span className="text-muted-foreground">→</span>
            {dest ? (
              <>
                <Image src={dest.icon} alt={dest.name} width={16} height={16} className="size-4 rounded-full" />
                <span>{dest.shortName}</span>
              </>
            ) : null}
          </span>
        </DetailRow>
      ) : null}
      {chain ? (
        <DetailRow label="Network">
          <span className="inline-flex items-center gap-1.5">
            <Image src={chain.icon} alt={chain.name} width={16} height={16} className="size-4 rounded-full" />
            {chain.name}
          </span>
        </DetailRow>
      ) : null}
      {metadata?.amountUsdc ? <DetailRow label="Amount">{notificationAssetLabel({ title: item.title, body: item.body, metadata }) ?? metadata.amountUsdc}</DetailRow> : null}
      <DetailRow label="Date">{timestamp}</DetailRow>
      <p className="pt-1 text-muted-foreground leading-relaxed border-t fazer-hairline">{item.body}</p>
    </div>
  );
}

/** The deep link a notification's action button navigates to, by category. */
function notificationAction(item: NotificationItemDto): { url: string; label: string } {
  const category = notificationCategory(item);
  const url =
    item.metadata?.actionUrl ??
    (category === "payment"
      ? "/activity"
      : category === "bridge"
        ? "/bridge?tab=history"
        : category === "gateway"
          ? "/gateway?tab=history"
          : category === "security"
            ? "/profile?section=security"
            : "/chat");
  const label =
    item.metadata?.actionLabel ??
    (category === "call"
      ? "Call Back"
      : category === "chat"
        ? "Open Chat"
        : category === "bridge"
          ? "View Bridge"
          : category === "payment"
            ? "View Activity"
            : "Open");
  return { url, label };
}

const FILTER_TABS: readonly { id: NotificationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "payments", label: "Payments" },
  { id: "security", label: "Security" },
  { id: "people", label: "People" },
];

export function NotificationsDrawer({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const surface = useExtensionSurface();
  const router = useRouter();
  const { startTransition } = useNavTransition();
  const { setActiveConversationId } = useChat();
  const [networkMode] = useNetworkMode();
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const [page, setPage] = useState<number>(1);
  const [selectedItem, setSelectedItem] = useState<NotificationItemDto | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState<boolean>(false);
  const listRef = useRef<HTMLDivElement>(null);

  const {
    items,
    unreadCount,
    totalCount,
    totalPages,
    hasNext,
    hasAnyNotifications,
    isLoading,
    isDeletingAll,
    markRead,
    markAllRead,
    clearAll,
  } = useNotifications({ enabled: isOpen, filter, page });

  const scrollListToTop = () => {
    listRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleFilterChange = (nextFilter: NotificationFilter) => {
    if (nextFilter === filter) return;
    setFilter(nextFilter);
    setPage(1);
    setSelectedItem(null);
    scrollListToTop();
  };

  const handlePageChange = (nextPage: number) => {
    if (nextPage === page || nextPage < 1 || (totalPages > 0 && nextPage > totalPages)) return;
    setPage(nextPage);
    setSelectedItem(null);
    scrollListToTop();
  };

  const handleConfirmDeleteAll = async () => {
    const ok = await clearAll();
    if (ok) {
      setPage(1);
      setSelectedItem(null);
      setConfirmClearOpen(false);
    } else {
      toast.error("Couldn't delete notifications. Try again.");
    }
  };

  const navigate = (url: string) => {
    const target = new URL(url, window.location.origin);
    const conversationId = target.pathname === "/chat" ? target.searchParams.get("conversation") : null;
    if (conversationId) setActiveConversationId(conversationId);
    onClose();
    startTransition(target.pathname);
    router.push(withSurface(url, surface));
  };

  const canClearAll = hasAnyNotifications || totalCount > 0 || items.length > 0;

  return (
    <DrawerPortal
      isOpen={isOpen}
      onClose={() => {
        setConfirmClearOpen(false);
        onClose();
      }}
      zIndex="z-[110]"
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Notifications"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col h-[85dvh] max-h-[85dvh] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border/50 shrink-0">
          <h2 className="text-[17px] font-bold text-foreground tracking-tight">Notifications</h2>

          <div className="flex items-center gap-1.5">
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={() => void markAllRead()}
                className="text-xs font-semibold text-muted-foreground hover:text-foreground flex items-center gap-1 px-2.5 py-1 rounded-full hover:bg-muted transition-colors cursor-pointer"
                title="Mark all as read"
              >
                <CheckCheck className="size-3.5" />
                <span>Mark read</span>
              </button>
            )}
            {canClearAll ? (
              <button
                type="button"
                onClick={() => setConfirmClearOpen(true)}
                disabled={isDeletingAll}
                aria-label="Delete all notifications"
                title="Delete all notifications"
                className="size-8 rounded-full bg-muted/70 hover:bg-destructive/10 text-muted-foreground hover:text-destructive grid place-items-center transition-colors cursor-pointer disabled:opacity-40"
              >
                <Trash2 className="size-4" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setConfirmClearOpen(false);
                onClose();
              }}
              aria-label="Close"
              className="size-8 rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between sm:justify-start gap-1.5 px-4 sm:px-5 pt-2.5 pb-2 border-b border-border/40 shrink-0">
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleFilterChange(tab.id)}
                className={cn(
                  "flex-1 sm:flex-initial text-center px-2.5 sm:px-4 py-1.5 rounded-full text-[11.5px] sm:text-xs font-semibold tracking-tight transition-colors duration-150 cursor-pointer shrink-0 select-none",
                  active
                    ? "bg-white text-neutral-900 border border-border/80 shadow-none dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27]"
                    : "bg-muted/40 hover:bg-muted/70 text-muted-foreground hover:text-foreground border border-transparent"
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div
          ref={listRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain thin-scrollbar p-4"
        >
          {isLoading ? (
            [0, 1, 2, 3, 4].map((idx) => (
              <div
                key={`skeleton-${idx}`}
                aria-hidden="true"
                className="h-[64px] px-3.5 py-3 rounded-[22px] border border-border/40 bg-muted/20 flex items-center gap-3 select-none"
              >
                <Skeleton className="size-9.5 rounded-full bg-muted/60 shrink-0" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-36 rounded-full bg-muted/60" />
                  <Skeleton className="h-3 w-48 max-w-full rounded-full bg-muted/50" />
                </div>
                <Skeleton className="h-3 w-11 rounded-full bg-muted/50 shrink-0" />
              </div>
            ))
          ) : items.length === 0 ? (
            <div className="py-12 text-center select-none">
              <div className="size-12 rounded-full bg-muted/60 grid place-items-center mx-auto mb-3 text-muted-foreground">
                <Bell className="size-6 stroke-[1.8]" />
              </div>
              <p className="text-sm font-semibold text-foreground">No notifications yet</p>
              <p className="fazer-meta mt-0.5">You are all caught up.</p>
            </div>
          ) : (
            <div className="flex flex-col">
            {items.map((item, index) => {
              const unread = item.readAt === null;

              return (
                <div
                  key={item.id}
                  className={cn(STACKED_CARD_CLASS, index > 0 && STACKED_CARD_OVERLAP)}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedItem(item);
                      if (unread) void markRead(item.id);
                    }}
                    className="flex w-full min-h-[64px] items-center justify-between gap-3 px-[18px] py-4 sm:px-5 sm:py-[18px] text-left cursor-pointer select-none transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <NotificationIcon item={item} networkMode={networkMode} />
                      <div className="min-w-0">
                        <p
                          className={cn(
                            "text-[14px] tracking-tight truncate",
                            unread ? "font-bold text-foreground" : "font-semibold text-foreground/80"
                          )}
                        >
                          {item.title}
                        </p>
                        <p className="fazer-meta truncate mt-0.5">
                          {item.body}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {unread && <span className="size-2 rounded-full bg-primary shrink-0" />}
                      <span className="fazer-meta font-medium whitespace-nowrap">
                        {formatNotificationTime(item.createdAt)}
                      </span>
                    </div>
                  </button>
                </div>
              );
            })}
            </div>
          )}
        </div>

        {totalCount > 10 && totalPages > 1 ? (
          <CompactPagination
            page={page}
            hasNext={hasNext}
            loading={isLoading}
            onChange={handlePageChange}
            className="shrink-0 border-t fazer-hairline px-4 py-2.5 bg-card"
          />
        ) : null}

        <AnimatePresence>
          {confirmClearOpen ? (
            <motion.div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="clear-notifications-title"
              aria-describedby="clear-notifications-desc"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="absolute inset-0 z-30 flex items-center justify-center bg-black/45 p-5"
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={{ duration: 0.16 }}
                className="w-full max-w-sm rounded-[24px] bg-card border border-border p-5 shadow-xl space-y-4"
              >
                <div className="space-y-1.5">
                  <h3 id="clear-notifications-title" className="text-[15.5px] font-bold text-foreground">
                    Delete all notifications?
                  </h3>
                  <p id="clear-notifications-desc" className="text-[13px] text-muted-foreground leading-relaxed">
                    Delete all notifications? This will permanently delete all your notifications from our database and cannot be undone.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={isDeletingAll}
                    onClick={() => setConfirmClearOpen(false)}
                    className="h-9 px-4 rounded-full text-xs font-semibold border border-border/80 bg-muted/40 hover:bg-muted text-foreground transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isDeletingAll}
                    onClick={() => void handleConfirmDeleteAll()}
                    className="h-9 px-4 rounded-full text-xs font-semibold bg-destructive hover:bg-destructive/90 text-white transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {isDeletingAll ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                    <span>{isDeletingAll ? "Deleting..." : "Delete All"}</span>
                  </button>
                </div>
              </motion.div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </motion.div>

      {/* Nested detail sheet: the tapped notification's full content + primary action. */}
      <DrawerPortal isOpen={selectedItem != null} onClose={() => setSelectedItem(null)}>
        {selectedItem ? (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Notification"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] sm:max-h-[90dvh] transform-gpu"
          >
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <span className="size-8 shrink-0" aria-hidden="true" />
              <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center px-2">
                Notification
              </h2>
              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar px-5 sm:px-6 pt-5 pb-6 space-y-5">
              <div className="flex flex-col items-center text-center">
                <NotificationIcon item={selectedItem} networkMode={networkMode} />
                <h3 className="mt-3 text-[15px] font-bold tracking-tight text-foreground">{selectedItem.title}</h3>
                <p className="mt-1 text-[12.5px] text-muted-foreground">{formatNotificationTime(selectedItem.createdAt)}</p>
              </div>

              <div className="rounded-[22px] bg-muted/40 dark:bg-muted/20 border border-border/60 px-4 py-3">
                {expandedDetails(selectedItem, networkMode)}
              </div>

              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedItem(null);
                    navigate(notificationAction(selectedItem).url);
                  }}
                  className="h-9 min-w-[118px] px-5 rounded-full bg-theme-btn text-white text-[12.5px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-95 transition-all cursor-pointer inline-flex items-center justify-center gap-1.5"
                >
                  {notificationCategory(selectedItem) === "call" ? (
                    <Phone className="size-3.5" />
                  ) : notificationCategory(selectedItem) === "chat" ? (
                    <MessageCircle className="size-3.5" />
                  ) : null}
                  {notificationAction(selectedItem).label}
                </button>
              </div>
            </div>
          </motion.div>
        ) : null}
      </DrawerPortal>
    </DrawerPortal>
  );
}
