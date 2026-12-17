"use client";

import { ArrowDownToLine, Bell, Plus, Send, type LucideIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode, RefObject } from "react";
import { NetworkModeBadge } from "@/components/network-mode-badge";
import { QrScanIcon } from "@/components/qr-scanner-overlay";
import { cn } from "@/lib/utils";

/** A round action under the balance in uniform iPhone frosted glassmorphism style. */
export function QuickAction({
  href,
  label,
  icon: Icon,
  iconKey,
  onClick,
}: {
  href?: string;
  label: string;
  icon: LucideIcon | React.ComponentType<{ className?: string }>;
  iconKey?: string;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span
        data-action-circle=""
        className={cn(
          "pointer-events-auto grid size-12 xl:size-14 place-items-center rounded-full hero-liquid-glass text-white active:scale-95",
        )}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={iconKey ?? label}
            initial={{ scale: 0.5, opacity: 0, rotate: -25 }}
            animate={{ scale: 1, opacity: 1, rotate: 0 }}
            exit={{ scale: 0.5, opacity: 0, rotate: 25 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="grid place-items-center"
          >
            <Icon className="size-5 xl:size-[22px] drop-shadow-[0_1px_1.5px_rgba(0,0,20,0.2)]" aria-hidden="true" />
          </motion.span>
        </AnimatePresence>
      </span>
      <span
        className="wallet-scroll-driven pointer-events-none text-[13px] font-medium text-white/90 group-hover:text-white"
        style={{ opacity: "calc(1 - min(1, var(--p, 0) * 1.6))" }}
      >
        {label}
      </span>
    </>
  );

  const className =
    "pointer-events-none group flex flex-col items-center gap-2 rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring cursor-pointer";

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={className}>
        {content}
      </button>
    );
  }

  return (
    <Link href={href ?? "#"} prefetch={false} className={className}>
      {content}
    </Link>
  );
}

/**
 * The wallet's Arc hero card: avatar and notifications row, the balance, and the round actions.
 * Presentational only - `WalletOverview` feeds it live data and owns the collapse measurements
 * through the refs, and the landing demo renders the same card from local demo state.
 */
export function WalletHeroCard({
  cardRef,
  topRef,
  balRef,
  balInnerRef,
  navRef,
  busy = false,
  avatarUrl,
  onAvatarError,
  onOpenProfile,
  onOpenNotifications,
  hasUnread = false,
  pullIndicator,
  statusBanner,
  balanceTopCompact = false,
  balance,
  onSend,
  onReceive,
  onClaim,
  onScan,
}: {
  cardRef?: RefObject<HTMLElement | null>;
  topRef?: RefObject<HTMLDivElement | null>;
  balRef?: RefObject<HTMLDivElement | null>;
  balInnerRef?: RefObject<HTMLDivElement | null>;
  navRef?: RefObject<HTMLElement | null>;
  busy?: boolean;
  avatarUrl: string;
  onAvatarError?: () => void;
  onOpenProfile?: () => void;
  onOpenNotifications?: () => void;
  hasUnread?: boolean;
  pullIndicator?: ReactNode;
  statusBanner?: ReactNode;
  balanceTopCompact?: boolean;
  balance: ReactNode;
  onSend?: () => void;
  onReceive?: () => void;
  onClaim?: () => void;
  onScan?: () => void;
}) {
  // Main Hero Card (Clean, centered, notch-safe). The rounded teal surface slides upward on the
  // GPU compositor via translate3d so layout never reflows and hit-testing shrinks with it.
  return (
    <section
      ref={cardRef}
      aria-labelledby="balance"
      aria-busy={busy}
      className="pointer-events-none xl:pointer-events-auto relative text-white w-full px-5 pb-3 sm:px-8 sm:pb-3.5 pt-[max(env(safe-area-inset-top,0px),var(--fz-safe-top,16px))] xl:pt-6 xl:pb-6"
    >
      {/* GPU-composited sliding card background + mild top fade seam (zero backdrop-blur lag).
          The teal surface permanently extends up over the faucet-notice zone so the pill reads
          as part of the hero card (z-20 keeps the pill painted above this bg). */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-[-40px] xl:inset-0 overflow-hidden xl:overflow-visible z-0"
        style={{ top: "calc(-1 * var(--notice-space, 0px))" }}
      >
        {/* Mild soft fade mist beneath the rounded card edge (mirrors #mobile-bottom-fade) */}
        <div
          className="wallet-scroll-driven pointer-events-none absolute bottom-[12px] inset-x-0 h-[56px] z-0 bg-gradient-to-b from-background via-background/60 to-transparent xl:hidden"
          style={{
            transform:
              "translate3d(0, calc(var(--p, 0) * -1 * (var(--card-collapse, 0px) + var(--notice-space, 0px))), 0)",
            opacity: "var(--p, 0)",
          }}
        />
        <div
          className="wallet-scroll-driven pointer-events-none absolute top-0 inset-x-0 bottom-[40px] xl:bottom-0 z-10 bg-theme-hero rounded-b-[28px] xl:rounded-[32px]"
          style={{
            transform:
              "translate3d(0, calc(var(--p, 0) * -1 * (var(--card-collapse, 0px) + var(--notice-space, 0px))), 0)",
          }}
        >
          {/* Dotted World Map Background */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-b-[28px] xl:rounded-[32px] select-none">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/world-map-dots.jpg"
              alt=""
              className="wallet-hero-map size-full object-cover object-right grayscale opacity-20 mix-blend-soft-light"
            />
            <div className="absolute inset-0 bg-theme-hero-overlay" />
          </div>
        </div>
      </div>

      {/* Mobile Top-Left Profile Avatar Button (Grok-bot styled PFP); also the collapsed-row anchor.
          Slides up by --notice-space so it lands at the same collapsed position regardless of
          the spacing above the card. */}
      <div
        ref={topRef}
        className="wallet-scroll-driven xl:hidden pointer-events-auto absolute top-[max(env(safe-area-inset-top,0px),var(--fz-safe-top,16px))] left-4 sm:left-6 z-20"
        style={{ transform: "translate3d(0, calc(var(--p, 0) * -1 * var(--notice-space, 0px)), 0)" }}
      >
        <button
          type="button"
          onClick={onOpenProfile}
          className="size-9 sm:size-10 rounded-full overflow-hidden border border-white/20 bg-white/10 flex items-center justify-center hover:scale-105 active:scale-95 cursor-pointer select-none ring-1 ring-white/10"
          aria-label="Open profile"
          title="Open profile"
        >
          <Image
            src={avatarUrl}
            alt=""
            width={40}
            height={40}
            referrerPolicy="no-referrer"
            onError={onAvatarError}
            className="size-full object-cover"
            unoptimized
          />
        </button>
      </div>

      {/* Mobile Top-Right Notifications Button (Equally spaced, glassmorphic UI) */}
      <div
        className="wallet-scroll-driven xl:hidden pointer-events-auto absolute top-[max(env(safe-area-inset-top,0px),var(--fz-safe-top,16px))] right-4 sm:right-6 z-20"
        style={{ transform: "translate3d(0, calc(var(--p, 0) * -1 * var(--notice-space, 0px)), 0)" }}
      >
        <div className="flex items-center gap-2">
          <NetworkModeBadge inverted />
          <button
            type="button"
            onClick={onOpenNotifications}
          className="relative size-9 sm:size-10 rounded-full border border-white/20 bg-white/10 flex items-center justify-center text-white hover:bg-white/15 active:scale-95 cursor-pointer select-none ring-1 ring-white/10"
          aria-label="Open notifications"
          title="Open notifications"
        >
          <Bell className="size-4.5 stroke-[2] text-white" />
          {/* Clean unread red notification dot without borders */}
          {hasUnread ? (
            <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-destructive" />
          ) : null}
          </button>
        </div>
      </div>

      {pullIndicator}

      <h2 id="balance" className="sr-only">
        Balance
      </h2>

      {statusBanner}

      <div
        ref={balRef}
        className={`relative z-10 flex flex-col items-center justify-center text-center pb-0 ${
          balanceTopCompact ? "pt-2 sm:pt-3 xl:pt-1" : "pt-5 sm:pt-6 xl:pt-2"
        }`}
      >
        <div
          ref={balInnerRef}
          className="wallet-scroll-driven relative inline-flex items-center justify-center"
          style={{
            transform:
              "translate3d(0, calc(var(--p, 0) * -1 * var(--bal-dy, 0px)), 0) scale(calc(1 - var(--p, 0) * var(--bal-scale-delta, 0.59)))",
            transformOrigin: "center center",
          }}
        >
          {balance}
        </div>
      </div>

      <nav
        ref={navRef}
        aria-label="Wallet actions"
        className="wallet-scroll-driven pointer-events-none relative z-10 mt-1 xl:mt-3 flex items-center justify-center gap-4 sm:gap-7 max-w-sm mx-auto"
        style={{
          transform:
            "translate3d(0, calc(var(--p, 0) * -1 * var(--nav-dy, 0px)), 0) scale(calc(1 - var(--p, 0) * 0.22))",
          transformOrigin: "center top",
        }}
      >
        <QuickAction label="Send" icon={Send} onClick={onSend} />
        <QuickAction
          label="Receive"
          icon={Plus}
          iconKey="plus"
          onClick={onReceive}
        />
        <QuickAction label="Claim" icon={ArrowDownToLine} onClick={onClaim} />
        <QuickAction label="Scan" icon={QrScanIcon} onClick={onScan} />
      </nav>
    </section>
  );
}
