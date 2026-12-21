"use client";

import { ArrowDownToLine, ArrowLeftRight, ChevronDown, ChevronUp, House, Landmark, MessageSquare, Send, Settings, ShieldCheck } from "lucide-react";
import { motion } from "motion/react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { RouteSkeleton } from "@/components/route-skeleton";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@/features/chat/chat-context";
import { Account } from "@/components/account";
import { NavTransitionContext, useNavTransition } from "@/components/nav-transition-context";
import { NetworkModeBadge } from "@/components/network-mode-badge";
import { LogoMark, Wordmark } from "@/components/wordmark";
import { useNetworkMode } from "@/lib/network-mode-client";
import { cn } from "@/lib/utils";

const loadMobileMoreDrawer = () =>
  import("@/components/mobile-more-drawer").then((m) => m.MobileMoreDrawer);

const MobileMoreDrawer = dynamic(loadMobileMoreDrawer, { ssr: false });

const MAINNET_ITEMS = [
  { href: "/wallet", label: "Home", icon: House },
  { href: "/send", label: "Send", icon: Send },
  { href: "/claim", label: "Claim", icon: ArrowDownToLine },
  { href: "/swap", label: "Swap", icon: ArrowLeftRight },
  { href: "/vaults", label: "Vaults", icon: ShieldCheck },
  { href: "/chat", label: "Chat", icon: MessageSquare },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

const TESTNET_ITEMS = [
  { href: "/wallet", label: "Home", icon: House },
  { href: "/send", label: "Send", icon: Send },
  { href: "/claim", label: "Claim", icon: ArrowDownToLine },
  { href: "/bridge", label: "Bridge", icon: ArrowLeftRight },
  { href: "/vaults", label: "Vaults", icon: ShieldCheck },
  { href: "/gateway", label: "Gateway", icon: Landmark },
  { href: "/chat", label: "Chat", icon: MessageSquare },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

const APP_SHELL_ROUTE_PREFIXES = [
  "/wallet",
  "/send",
  "/claim",
  "/bridge",
  "/swap",
  "/vaults",
  "/gateway",
  "/chat",
  "/settings",
  "/activity",
  "/profile",
] as const;

function isShellRoutePath(path: string): boolean {
  return APP_SHELL_ROUTE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * Navigation links prefetch ONLY on real user intent (hover, touch, keyboard focus) - never on
 * viewport entry or shell mount. With `cacheComponents` every prefetch is a live serverless
 * invocation of the target route, so viewport-triggered prefetching across the whole nav rail
 * cost one full route execution per sibling page on every cold open. The click-time optimistic
 * skeleton in NavTransitionProvider keeps navigation feeling instant without it.
 */
export function IntentPrefetchLink(props: React.ComponentProps<typeof Link>) {
  const [intent, setIntent] = useState(false);
  const arm = useCallback(() => setIntent(true), []);
  return (
    <Link
      {...props}
      prefetch={intent ? true : false}
      onMouseEnter={(event) => {
        arm();
        props.onMouseEnter?.(event);
      }}
      onTouchStart={(event) => {
        arm();
        props.onTouchStart?.(event);
      }}
      onPointerDown={(event) => {
        arm();
        props.onPointerDown?.(event);
      }}
      onFocus={(event) => {
        arm();
        props.onFocus?.(event);
      }}
    />
  );
}

export { useNavTransition };

/** Grace window before the pending skeleton paints. Warm route switches commit inside it, so
 * only genuinely slow transitions ever show the intermediate RouteSkeleton. */
export const PENDING_SKELETON_DELAY_MS = 320;

export function NavTransitionProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [optimisticNav, setOptimisticNav] = useState<{ fromPath: string; targetHref: string } | null>(null);
  const [showPendingSkeleton, setShowPendingSkeleton] = useState(false);

  const pendingHref =
    optimisticNav && optimisticNav.fromPath === pathname && optimisticNav.targetHref !== pathname
      ? optimisticNav.targetHref
      : null;

  // Count mounted mobile PageHeaders: hidden routes kept alive by React <Activity> unmount their
  // effects, so only the visible page's back header counts and the tab bar collapses per-screen.
  const [backHeaders, setBackHeaders] = useState(0);
  const registerMobileBackHeader = useCallback(() => {
    setBackHeaders((n) => n + 1);
    return () => setBackHeaders((n) => Math.max(0, n - 1));
  }, []);

  // Next.js 16 Cache Components preserves hidden routes via React <Activity>.
  // Clear transient nav state when this route is hidden so returning to it never flashes the previous departure skeleton.
  useLayoutEffect(() => {
    return () => {
      setOptimisticNav(null);
      setShowPendingSkeleton(false);
    };
  }, []);

  const startTransition = useCallback(
    (href: string) => {
      const clean = href.split("?")[0]?.split("#")[0] || "/";
      if (!isShellRoutePath(clean)) return;
      setShowPendingSkeleton(false);
      setOptimisticNav(clean === pathname ? null : { fromPath: pathname, targetHref: clean });
    },
    [pathname],
  );

  // Intercept any same-origin AppShell link click immediately for 0ms skeleton feedback
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) {
        return;
      }
      const target = (e.target as HTMLElement | null)?.closest("a");
      if (!target || target.target === "_blank") return;
      const href = target.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) {
        return;
      }
      try {
        const url = new URL(href, window.location.href);
        if (url.origin === window.location.origin) {
          startTransition(url.pathname);
        }
      } catch {
        // ignore invalid URLs
      }
    }
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, [startTransition]);

  // Delay the fallback skeleton slightly so warm/cached routes switch instantaneously without a flash,
  // while still showing the target route's skeleton on slow transitions and recovering if aborted.
  useEffect(() => {
    if (!pendingHref) return;
    const clear = () => {
      setOptimisticNav(null);
      setShowPendingSkeleton(false);
    };
    const skeletonTimer = setTimeout(() => setShowPendingSkeleton(true), PENDING_SKELETON_DELAY_MS);
    const abortTimer = setTimeout(clear, 8000);
    window.addEventListener("popstate", clear);
    return () => {
      clearTimeout(skeletonTimer);
      clearTimeout(abortTimer);
      window.removeEventListener("popstate", clear);
    };
  }, [pendingHref]);

  const hasMobileBackHeader = backHeaders > 0;
  const navContextValue = useMemo(
    () => ({ pendingHref, showPendingSkeleton, startTransition, hasMobileBackHeader, registerMobileBackHeader }),
    [pendingHref, showPendingSkeleton, startTransition, hasMobileBackHeader, registerMobileBackHeader],
  );

  return (
    <NavTransitionContext.Provider value={navContextValue}>
      {children}
    </NavTransitionContext.Provider>
  );
}

export function MainRouteViewport({ children }: { children: React.ReactNode }) {
  const { pendingHref, showPendingSkeleton } = useNavTransition();
  // Keep {children} mounted so Next.js 16 <Activity> route caches stay alive even when a slow
  // transition crosses PENDING_SKELETON_DELAY_MS. Shell chrome (rails, aside, tab bar) never swaps.
  const showPending = Boolean(showPendingSkeleton && pendingHref);
  const variant = pendingHref?.startsWith("/chat")
    ? "chat"
    : pendingHref?.startsWith("/settings") ||
        pendingHref?.startsWith("/profile") ||
        pendingHref?.startsWith("/activity")
      ? "rows"
      : "cards";
  return (
    <>
      {showPending ? <RouteSkeleton variant={variant} /> : null}
      <div className={showPending ? "hidden" : "contents"}>{children}</div>
    </>
  );
}

type IsCurrent = (href: string) => boolean;

function useIsCurrent(): IsCurrent {
  const pathname = usePathname();
  const { pendingHref } = useNavTransition();
  const effectivePath = pendingHref ?? pathname;
  return (href: string) =>
    href === "/" ? effectivePath === "/" : effectivePath === href || effectivePath.startsWith(`${href}/`);
}

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * The side rail from tablet up: icons only at first, then labels too on wide screens.
 */
export function RailNav({ currentHref }: { currentHref?: string } = {}) {
  const routeIsCurrent = useIsCurrent();
  const isCurrent: IsCurrent = currentHref ? (href) => href === currentHref : routeIsCurrent;
  const { startTransition } = useNavTransition();
  const [networkMode] = useNetworkMode();
  return (
    <RailNavView
      isCurrent={isCurrent}
      onNavClick={startTransition}
      items={networkMode === "mainnet" ? MAINNET_ITEMS : TESTNET_ITEMS}
    />
  );
}

function RailNavView({
  isCurrent,
  onNavClick,
  items,
}: {
  isCurrent: IsCurrent;
  onNavClick?: (href: string) => void;
  items: readonly { href: string; label: string; icon: typeof House }[];
}) {
  return (
    <nav
      aria-label="Main"
      className="sticky top-0 hidden h-dvh w-[76px] xl:w-[252px] shrink-0 flex-col items-center xl:items-stretch gap-1 px-2 xl:px-3 py-5 md:flex"
    >
      {/* A signed-in session hitting "/" is server-redirected to /wallet anyway; linking it
          directly skips the dynamic render whose app/loading.tsx flashes the boot screen. */}
      <Link href="/wallet" prefetch={false} className={cn("mb-6 flex h-11 flex-col items-center justify-center gap-0.5 rounded-full xl:flex-row xl:justify-start xl:gap-2 xl:px-4", focusRing)}>
        <LogoMark className="xl:hidden" />
        <Wordmark className="hidden xl:inline-flex" />
        <NetworkModeBadge className="text-[9.5px] xl:text-[11px] xl:mt-1" />
      </Link>

      {items.map(({ href, label, icon: Icon }) => {
        const current = isCurrent(href);
        return (
          <IntentPrefetchLink
            key={href}
            href={href}
            onClick={() => onNavClick?.(href)}
            title={label}
            aria-label={label}
            aria-current={current ? "page" : undefined}
            className={cn(
              "relative flex size-12 items-center justify-center rounded-full px-0 text-[16px] text-muted-foreground transition-colors duration-200 hover:text-foreground xl:w-full xl:justify-start xl:gap-3.5 xl:px-4",
              current && "bg-card font-semibold text-foreground shadow-[0_0_0_1px_var(--border),var(--shadow-soft)]",
              focusRing,
            )}
          >
            <Icon className="size-5 shrink-0" strokeWidth={current ? 2.2 : 1.8} aria-hidden="true" />
            <span className="hidden xl:inline">{label}</span>
          </IntentPrefetchLink>
        );
      })}

      <div className="mt-auto w-full shrink-0 pb-3 flex justify-center xl:block">
        <div className="xl:hidden">
          <Account compact />
        </div>
        <div className="hidden xl:block">
          <Account />
        </div>
      </div>
    </nav>
  );
}

const leftMobileItems = [
  { href: "/wallet", label: "Home", icon: House },
  { href: "/send", label: "Send", icon: Send },
] as const;

const testnetRightMobileItems = [
  { href: "/bridge", label: "Bridge", icon: ArrowLeftRight },
  { href: "/vaults", label: "Vaults", icon: ShieldCheck },
] as const;

const mainnetRightMobileItems = [
  { href: "/swap", label: "Swap", icon: ArrowLeftRight },
  { href: "/vaults", label: "Vaults", icon: ShieldCheck },
] as const;

/** The tab bar on phones, floating glassmorphism pill with smooth sliding active indicator. */
export function TabBar() {
  const isCurrent = useIsCurrent();
  const { startTransition } = useNavTransition();
  const [networkMode] = useNetworkMode();
  const rightMobileItems = networkMode === "mainnet" ? mainnetRightMobileItems : testnetRightMobileItems;
  const allMobileItems = [...leftMobileItems, ...rightMobileItems];
  const activeHref = allMobileItems.find((item) => isCurrent(item.href))?.href ?? "/wallet";

  return (
    <TabBarView
      currentTab={activeHref}
      onTabClick={startTransition}
      rightMobileItems={rightMobileItems}
    />
  );
}

function TabBarView({
  currentTab,
  onTabClick,
  rightMobileItems,
}: {
  currentTab: string;
  onTabClick?: (href: string) => void;
  rightMobileItems: readonly { href: string; label: string; icon: typeof House }[];
}) {
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const tabLayoutId = useId();
  const [moreEverOpened, setMoreEverOpened] = useState(false);
  if (isMoreOpen && !moreEverOpened) {
    setMoreEverOpened(true);
  }
  const pathname = usePathname();
  const [lastPathname, setLastPathname] = useState(pathname);
  if (pathname !== lastPathname) {
    setLastPathname(pathname);
    if (isMoreOpen) setIsMoreOpen(false);
  }
  const { activeConversationId } = useChat();
  const { hasMobileBackHeader } = useNavTransition();
  // Reveal is derived per-route, so an opened bar collapses again the moment the page changes.
  const [navRevealedPath, setNavRevealedPath] = useState<string | null>(null);
  const navRevealed = navRevealedPath === pathname;

  const navRef = useRef<HTMLElement>(null);
  const isMoreOpenRef = useRef(isMoreOpen);
  // Scroll-reactive compact state: shrinks smoothly via GPU CSS transform when scrolling down
  // and expands back when scrolling up or returning near the top.
  // Keyed by pathname so route transitions automatically restore full size without effect resets.
  const [compactState, setCompactState] = useState<{ path: string; value: boolean }>({ path: pathname, value: false });
  const navCompact = !isMoreOpen && compactState.path === pathname && compactState.value;

  useLayoutEffect(() => {
    isMoreOpenRef.current = isMoreOpen;
    if (isMoreOpen && navRef.current) {
      delete navRef.current.dataset.navCompact;
    }
  }, [isMoreOpen]);

  useLayoutEffect(() => {
    const lastTops = new WeakMap<EventTarget, number>();
    let accumDelta = 0;

    const applyCompact = (next: boolean) => {
      const navEl = navRef.current;
      if (navEl) {
        if (next && !isMoreOpenRef.current) {
          navEl.dataset.navCompact = "true";
        } else {
          delete navEl.dataset.navCompact;
        }
      }
      setCompactState((cur) => (cur.path === pathname && cur.value === next ? cur : { path: pathname, value: next }));
    };

    const initialScrollEl =
      document.querySelector<HTMLElement>('[data-wallet-scroll="true"]') ??
      Array.from(document.querySelectorAll<HTMLElement>('[data-app-shell="true"] main *')).find(
        (node) => node.scrollHeight > node.clientHeight + 24 && node.offsetParent !== null,
      ) ??
      null;
    if (initialScrollEl && initialScrollEl.scrollTop > 32) {
      lastTops.set(initialScrollEl, initialScrollEl.scrollTop);
      applyCompact(true);
    } else {
      applyCompact(false);
    }

    const handleScroll = (event: Event) => {
      const raw = event.target;
      const el =
        raw === document || raw === window
          ? document.scrollingElement
          : raw instanceof HTMLElement
            ? raw
            : null;
      if (!el) return;
      // Ignore scrolling inside modal/bottom-sheet dialogs so sheets never shrink the nav behind them.
      if (el.closest?.('[role="dialog"]')) return;
      if (el.scrollHeight <= el.clientHeight + 24) return;

      const top = Math.max(0, el.scrollTop);
      const prev = lastTops.get(el) ?? 0;
      lastTops.set(el, top);

      if (top <= 16) {
        accumDelta = 0;
        applyCompact(false);
        return;
      }

      const delta = top - prev;
      if (Math.abs(delta) < 1) return;
      // Reset directional accumulator on direction flip so reversal feels immediate and crisp.
      if ((delta > 0 && accumDelta < 0) || (delta < 0 && accumDelta > 0)) {
        accumDelta = 0;
      }
      accumDelta += delta;

      if (accumDelta >= 14 && top > 32) {
        accumDelta = 0;
        applyCompact(true);
      } else if (accumDelta <= -12) {
        accumDelta = 0;
        applyCompact(false);
      }
    };

    document.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", handleScroll, { capture: true });
  }, [pathname]);

  const isInActiveChat = pathname === "/chat" && Boolean(activeConversationId);
  // Focused-task screens (a PageHeader back button on top) collapse the bar to a bare chevron so
  // the content isn't crowded; the user slides it back up whenever they actually need it.
  const navCollapsed = hasMobileBackHeader && !navRevealed;
  const navHidden = isInActiveChat || navCollapsed;

  // Warm the More drawer chunk quietly after mount so the first tap opens immediately
  // without a 2-3s network download lag.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadMobileMoreDrawer();
    }, 600);
    return () => window.clearTimeout(timer);
  }, []);

  const preloadMore = useCallback(() => {
    void loadMobileMoreDrawer();
  }, []);

  return (
    <>
      {/* Bare up-chevron on back-button screens: no chrome, just the hint that the bar exists. */}
      {hasMobileBackHeader && !isInActiveChat && !navRevealed ? (
        <button
          type="button"
          onClick={() => setNavRevealedPath(pathname)}
          aria-label="Show navigation bar"
          className="fixed inset-x-0 bottom-2.5 z-40 mx-auto flex justify-center py-1.5 text-muted-foreground/70 hover:text-foreground transition-colors md:hidden cursor-pointer"
        >
          <ChevronUp className="size-4.5" aria-hidden="true" />
        </button>
      ) : null}
      <nav
        ref={navRef}
        id="mobile-bottom-nav"
        data-nav-hidden={navHidden ? "true" : undefined}
        data-nav-compact={navCompact ? "true" : undefined}
        aria-label="Main"
        className={cn(
          "fixed bottom-5 inset-x-0 flex justify-center z-40 transition-all duration-300 ease-out md:hidden",
          navHidden
            ? "translate-y-36 opacity-0 pointer-events-none"
            : "translate-y-0 opacity-100 pointer-events-none"
        )}
      >
        <div
          data-mobile-nav-pill="true"
          style={{ transformOrigin: "bottom center" }}
          className="pointer-events-auto relative flex items-center py-1.5 rounded-full fazer-android-solid bg-gradient-to-b from-white/55 via-white/35 to-white/25 dark:from-white/[0.12] dark:via-white/[0.06] dark:to-white/[0.03] backdrop-blur-2xl backdrop-saturate-150 border border-white/50 dark:border-white/[0.12] shadow-[0_8px_24px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.65)] dark:shadow-[0_12px_28px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.1)] transform-gpu will-change-transform"
        >
          {/* Five equal-width slots: the center More control is dead-center by construction. */}
          {/* Slot 1-2: Home & Send */}
          {leftMobileItems.map(({ href, label, icon: Icon }) => {
            const current = currentTab === href;
            return (
              <div key={href} className="flex w-[56px] items-center justify-center">
                <IntentPrefetchLink
                  href={href}
                  onClick={() => onTabClick?.(href)}
                  aria-label={label}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "relative size-10 flex items-center justify-center rounded-full transition-colors duration-200 select-none",
                    current
                      ? "text-white"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white",
                    focusRing
                  )}
                >
                  {/* Smooth sliding active background pill */}
                  {current ? (
                    <motion.div
                      layoutId={`active-bottom-tab-${tabLayoutId}`}
                      initial={false}
                      className="absolute inset-0 rounded-full bg-theme-nav-active shadow-xs"
                      transition={{ type: "spring", stiffness: 480, damping: 36 }}
                    />
                  ) : null}

                  <Icon className="relative z-10 size-[19px]" strokeWidth={current ? 2.3 : 1.8} aria-hidden="true" />
                  <span className="sr-only">{label}</span>
                </IntentPrefetchLink>
              </div>
            );
          })}

          {/* Slot 3: MORE Button (Larger than side options, Upside Arrow + More font) */}
          <div className="flex w-[56px] items-center justify-center">
            <button
              type="button"
              onClick={() => setIsMoreOpen(true)}
              onPointerEnter={preloadMore}
              onTouchStart={preloadMore}
              aria-label="More Quick Actions"
              aria-expanded={isMoreOpen}
              className={cn(
                "relative h-11 min-w-[54px] px-2.5 flex flex-col items-center justify-center rounded-full transition-transform duration-150 select-none cursor-pointer active:scale-95 group bg-transparent hover:bg-white/35 dark:hover:bg-white/[0.08] text-slate-700 dark:text-slate-200",
                focusRing
              )}
            >
              <ChevronUp
                className="size-4 stroke-[2.6] transition-transform duration-200 text-slate-900 dark:text-white group-hover:-translate-y-0.5"
                aria-hidden="true"
              />
              <span className="text-[10px] font-bold tracking-tight leading-none mt-0.5 text-slate-900 dark:text-slate-100">
                More
              </span>
            </button>
          </div>

          {/* Slot 4-5: Swap/Bridge & Vaults */}
          {rightMobileItems.map(({ href, label, icon: Icon }) => {
            const current = currentTab === href;
            return (
              <div key={href} className="flex w-[56px] items-center justify-center">
                <IntentPrefetchLink
                  href={href}
                  onClick={() => onTabClick?.(href)}
                  aria-label={label}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "relative size-10 flex items-center justify-center rounded-full transition-colors duration-200 select-none",
                    current
                      ? "text-white"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white",
                    focusRing
                  )}
                >
                  {/* Smooth sliding active background pill */}
                  {current ? (
                    <motion.div
                      layoutId={`active-bottom-tab-${tabLayoutId}`}
                      initial={false}
                      className="absolute inset-0 rounded-full bg-theme-nav-active shadow-xs"
                      transition={{ type: "spring", stiffness: 480, damping: 36 }}
                    />
                  ) : null}

                  <Icon className="relative z-10 size-[19px]" strokeWidth={current ? 2.3 : 1.8} aria-hidden="true" />
                  <span className="sr-only">{label}</span>
                </IntentPrefetchLink>
              </div>
            );
          })}
        </div>
      </nav>

      {/* Down-chevron under the revealed bar: slides it back out of the way. */}
      {hasMobileBackHeader && !isInActiveChat && navRevealed ? (
        <button
          type="button"
          onClick={() => setNavRevealedPath(null)}
          aria-label="Hide navigation bar"
          className="fixed inset-x-0 bottom-0 z-40 mx-auto flex justify-center pb-0.5 pt-1 text-muted-foreground/70 hover:text-foreground transition-colors md:hidden cursor-pointer"
        >
          <ChevronDown className="size-4.5" aria-hidden="true" />
        </button>
      ) : null}

      {/* Mobile More Quick Actions Drawer (kept mounted after first open so sub-drawers stay alive) */}
      {moreEverOpened ? (
        <MobileMoreDrawer
          isOpen={isMoreOpen}
          onClose={() => setIsMoreOpen(false)}
        />
      ) : null}
    </>
  );
}
