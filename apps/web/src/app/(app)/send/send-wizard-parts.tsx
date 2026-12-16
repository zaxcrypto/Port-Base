"use client";

import { ArrowLeft, ChevronDown, ChevronRight, X } from "lucide-react";
import { motion } from "motion/react";
import Image from "next/image";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";
import { WizardFooter } from "@/components/wizard-footer";
import { FazerMark } from "@/components/wordmark";

export type SocialPlatformId = "x" | "telegram" | "discord" | "github" | "google";

export const SOCIAL_PLATFORMS: {
  id: SocialPlatformId;
  name: string;
  subtitle: string;
  icon: string;
  placeholder: string;
}[] = [
    { id: "x", name: "X", subtitle: "Social Handle", icon: "/brand/x.svg", placeholder: "e.g. elonmusk or sama" },
    { id: "telegram", name: "Telegram", subtitle: "User ID", icon: "/brand/telegram.svg", placeholder: "e.g. 123456789" },
    { id: "discord", name: "Discord", subtitle: "User ID", icon: "/brand/discord.svg", placeholder: "e.g. 123456789012345678" },
    { id: "github", name: "GitHub", subtitle: "Username", icon: "/brand/github.svg", placeholder: "e.g. octocat" },
    { id: "google", name: "Google", subtitle: "Email ID", icon: "/brand/google.svg", placeholder: "e.g. alex@gmail.com" },
  ];

export const CRYPTO_TOP_LOGOS = [
  { id: "arbitrum", name: "Arbitrum", icon: "/brand/arbitrum.svg" },
  { id: "solana", name: "Solana", icon: "/brand/solana.svg" },
  { id: "arc", name: "Arc", icon: "/brand/arc.svg" },
  { id: "base", name: "Base", icon: "/brand/base.svg" },
  { id: "optimism", name: "Optimism", icon: "/brand/optimism.svg" },
] as const;

export type SendModeLogo = {
  id: string;
  name: string;
  icon: string;
  lightBackdrop?: boolean;
};

/** Exact Social Profile tile order: X -> Telegram -> Discord -> Google -> GitHub. */
export const SOCIAL_TILE_LOGOS: readonly SendModeLogo[] = [
  { id: "x", name: "X", icon: "/brand/x.svg" },
  { id: "telegram", name: "Telegram", icon: "/brand/telegram.svg" },
  { id: "discord", name: "Discord", icon: "/brand/discord.svg" },
  { id: "google", name: "Google", icon: "/brand/google.svg" },
  { id: "github", name: "GitHub", icon: "/brand/github.svg" },
] as const;

/** Exact Crypto Wallet tile order: MetaMask -> Rabby -> OKX -> Bitget -> Coinbase. */
export const CRYPTO_WALLET_TILE_LOGOS: readonly SendModeLogo[] = [
  { id: "metamask", name: "MetaMask", icon: "/brand/wallets/metamask.svg" },
  { id: "rabby", name: "Rabby Wallet", icon: "/brand/wallets/rabby.svg" },
  { id: "okx", name: "OKX Wallet", icon: "/brand/wallets/okx.svg", lightBackdrop: true },
  { id: "bitget", name: "Bitget Wallet", icon: "/brand/wallets/bitget.svg" },
  { id: "coinbase", name: "Coinbase Wallet", icon: "/brand/wallets/coinbase.svg" },
] as const;

/**
 * The send wizard's presentational parts. `SendWizard` composes them around its live state, and
 * the landing demo composes the very same parts around local demo state, so both render one UI.
 */

/** The bottom sheet that holds the send wizard: drag handle, rounded top, fixed height. */
export function SendSheet({ children, label = "Send USDC" }: { children: ReactNode; label?: string }) {
  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      initial={{ y: "100%" }}
      animate={{ y: 0 }}
      exit={{ y: "100%" }}
      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
      className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden h-[630px] max-h-[90dvh] flex flex-col transform-gpu select-none"
    >
      {/* Top native drag handle pill */}
      <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

      {/* Content area */}
      <div className="flex-1 min-h-0 flex flex-col">{children}</div>
    </motion.div>
  );
}

/** The wizard's outer column. */
export function SendWizardFrame({ children }: { children: ReactNode }) {
  return <div className="flex flex-col flex-1 min-h-0 md:h-full w-full select-none bg-card">{children}</div>;
}

/** Top Header Bar: consistent fixed height, zero layout shift on all steps. */
export function SendHeaderBar({ left, center, right }: { left: ReactNode; center: ReactNode; right: ReactNode }) {
  return (
    <div className="relative h-12 px-5 flex items-center justify-between shrink-0 select-none">
      {left}
      <div className="absolute left-1/2 -translate-x-1/2 max-w-[calc(100%-9.5rem)] flex items-center justify-center">
        {center}
      </div>
      {right}
    </div>
  );
}

export function SendHeaderSpacer() {
  return <div className="w-[72px] shrink-0" />;
}

export function SendBackButton({ onClick }: { onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-muted/60 hover:bg-muted active:scale-95 text-foreground text-[13px] font-medium transition-all cursor-pointer group shrink-0"
      aria-label="Back"
    >
      <ArrowLeft className="size-3.5 stroke-[2.2] group-hover:-translate-x-0.5 transition-transform" />
      <span>Back</span>
    </button>
  );
}

export function SendCloseButton({ onClick }: { onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Close"
      className="size-8 rounded-full bg-muted/60 hover:bg-muted active:scale-95 text-muted-foreground hover:text-foreground flex items-center justify-center transition-all cursor-pointer shrink-0"
    >
      <X className="size-4 stroke-[2.2]" />
    </button>
  );
}

export function SendStepTitle({ children }: { children: ReactNode }) {
  return <h2 className="text-[15px] font-semibold text-foreground tracking-tight truncate text-center">{children}</h2>;
}

/** The amount step's "Paying ..." recipient pill for social and crypto recipients. */
export function SendRecipientPill({ icon, children }: { icon: string; children: ReactNode }) {
  return (
    <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100/90 dark:bg-slate-800/70 border border-border/70 text-[12px] font-medium text-foreground max-w-[210px] truncate shadow-2xs">
      <Image src={icon} alt="" width={14} height={14} className="size-3.5 object-contain shrink-0" />
      <span className="truncate">{children}</span>
    </div>
  );
}

/** The scrolling step body under the header. */
export function sendBodyClass(amountStep: boolean, noScrollbar: boolean): string {
  return cn(
    "flex-1 min-h-0 px-5 flex flex-col relative",
    amountStep ? "overflow-y-auto no-scrollbar py-1" : cn("overflow-y-auto py-2", noScrollbar ? "no-scrollbar" : "thin-scrollbar"),
  );
}

/** Action Button Bar under the step body - the shared WizardFooter primitive. */
export function SendFooterBar({ children }: { children: ReactNode }) {
  return <WizardFooter>{children}</WizardFooter>;
}

/** The wizard's primary pill: Next, Review, and Confirm & Send. */
export function SendWizardButton({
  disabled = false,
  wide = false,
  onClick,
  children,
}: {
  disabled?: boolean;
  wide?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "h-11 px-9 rounded-full text-[14px] font-semibold tracking-tight transition-all select-none flex items-center justify-center",
        wide ? "min-w-[180px]" : "min-w-[170px]",
        disabled
          ? "bg-slate-100 dark:bg-secondary text-slate-400 dark:text-[#6b7280] cursor-not-allowed border border-slate-200/60 dark:border-white/[0.06]"
          : "bg-theme-btn text-white shadow-none hover:brightness-110 active:scale-95 cursor-pointer",
      )}
    >
      {children}
    </button>
  );
}

/** Balanced three-up grid for the recipient mode tiles. */
export function SendModeGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-3 items-start gap-2.5 sm:gap-3 pt-1.5">{children}</div>;
}

/** One curved glass recipient-mode tile with its label directly beneath. */
export function SendModeOption({ label, onClick, children }: { label: string; onClick?: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex min-w-0 cursor-pointer select-none flex-col items-center gap-2.5 transition-transform active:scale-[0.98] focus-visible:outline-none"
    >
      <span
        className={cn(
          "aspect-square w-full rounded-[24px] sm:rounded-[26px] overflow-hidden flex items-center justify-center backdrop-blur-xl transition-all",
          "border border-black/[0.07] dark:border-white/[0.11]",
          "bg-gradient-to-b from-white/70 via-white/45 to-white/30 dark:from-white/[0.095] dark:via-white/[0.055] dark:to-white/[0.025]",
          "shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.82),0_8px_20px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.1),0_8px_20px_rgba(0,0,0,0.24)]",
          "group-hover:border-black/[0.11] dark:group-hover:border-white/[0.16] group-focus-visible:ring-2 group-focus-visible:ring-foreground/25",
        )}
      >
        {children}
      </span>
      <span className="max-w-full text-center text-[13px] sm:text-[14px] font-semibold text-foreground tracking-[-0.01em] whitespace-nowrap">
        {label}
      </span>
    </button>
  );
}

export function FazerUserModeLogo() {
  return (
    <span className="flex size-full items-center justify-center">
      <span className="relative block size-[54%]">
        <Image src="/brand/fazer-mark-3d-light.svg" alt="Fazer" fill sizes="56px" className="dark:hidden object-contain" />
        <Image src="/brand/fazer-mark-3d-dark.svg" alt="Fazer" fill sizes="56px" className="hidden dark:block object-contain" />
      </span>
    </span>
  );
}

function useCyclingLogoIndex(length: number, paused: boolean): number {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (paused || length <= 1) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    const start = () => {
      if (timer !== null || document.hidden) return;
      timer = window.setInterval(() => setIndex((current) => (current + 1) % length), 1800);
    };
    const sync = () => {
      if (document.hidden) stop();
      else start();
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [length, paused]);

  return index;
}

/** Preloaded in-place brand cycling for Social Profile and Crypto Wallet tiles. */
export function SendModeLogos({
  items,
  fit = "cover",
}: {
  items: readonly SendModeLogo[];
  fit?: "cover" | "contain";
}) {
  const reducedMotion = useReducedMotion();
  const index = useCyclingLogoIndex(items.length, reducedMotion);

  return (
    <span className="relative block size-[52px] sm:size-14 shrink-0" aria-hidden="true">
      {items.map((p, itemIndex) => {
        const active = itemIndex === index;
        const image = (
          <Image
            src={p.icon}
            alt=""
            width={56}
            height={56}
            unoptimized
            loading="eager"
            className={cn(
              fit === "cover" ? "size-full rounded-full object-cover" : "size-[86%] object-contain",
              p.lightBackdrop && "size-[58%]",
            )}
          />
        );
        return (
          <motion.span
            key={p.id}
            initial={false}
            animate={{ opacity: active ? 1 : 0, scale: active ? 1 : 0.92, y: active ? 0 : 3 }}
            transition={reducedMotion ? { duration: 0 } : { duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            className="absolute inset-0 flex items-center justify-center"
          >
            {p.lightBackdrop ? (
              <span className="flex size-[88%] items-center justify-center rounded-full bg-white shadow-[inset_0_0_0_1px_rgba(15,23,42,0.08)]">
                {image}
              </span>
            ) : (
              image
            )}
          </motion.span>
        );
      })}
    </span>
  );
}

/** One platform row on the social step. */
export function SocialPlatformOption({
  icon,
  name,
  subtitle,
  disabled = false,
  onClick,
}: {
  icon: string;
  name: string;
  subtitle: string;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "w-full p-3.5 sm:p-4 rounded-[20px] sm:rounded-[22px] bg-card border border-border/80 transition-all flex items-center justify-between group select-none shadow-xs",
        disabled
          ? "opacity-45 cursor-not-allowed"
          : "hover:bg-slate-50 dark:hover:bg-slate-900/40 hover:border-border active:scale-[0.99] cursor-pointer",
      )}
    >
      <div className="flex items-center gap-3.5">
        {/* Full-bleed authentic circular brand avatar matching Image 1 */}
        <Image src={icon} alt={name} width={36} height={36} className="size-9 rounded-full shrink-0 shadow-xs object-cover" />
        <div className="text-left">
          <div className="text-[15px] font-semibold text-foreground tracking-[-0.01em]">{name}</div>
          <div className="text-[12px] text-muted-foreground font-normal">{subtitle}</div>
        </div>
      </div>
      <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
    </button>
  );
}

/** Top Skeleton / Profile Preview card on the handle step. */
export function SocialRecipientCard({ tone, children }: { tone: "found" | "error" | "idle"; children: ReactNode }) {
  return (
    <div
      className={cn(
        "rounded-[22px] p-4 transition-all duration-300",
        tone === "found"
          ? "bg-white dark:bg-white/[0.04] border border-black/[0.08] dark:border-white/[0.08] shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:shadow-none"
          : tone === "error"
            ? "bg-card border border-destructive/25 shadow-2xs"
            : "bg-slate-50/70 dark:bg-secondary border border-border/70 shadow-2xs",
      )}
    >
      {children}
    </div>
  );
}

/** Empty Skeleton Body before a handle is checked. */
export function SocialRecipientSkeleton() {
  return (
    <div className="flex items-center gap-3.5">
      <div className="size-11 rounded-full bg-muted-foreground/15 animate-pulse shrink-0" />
      <div className="space-y-1.5 flex-1">
        <div className="h-3.5 w-36 rounded-full bg-muted-foreground/15 animate-pulse" />
        <div className="h-2.5 w-52 rounded-full bg-muted-foreground/10" />
      </div>
    </div>
  );
}

/** A verified recipient: avatar with the platform badge, name, and handle line. */
export function SocialRecipientFound({
  avatar,
  platformIcon,
  name,
  onFazer,
  subline,
  children,
}: {
  avatar: ReactNode;
  platformIcon: string;
  name: string;
  /** True when the account is linked to Fazer, so a payment lands in their wallet at once. */
  onFazer?: boolean;
  subline: ReactNode;
  children?: ReactNode;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 2 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className="space-y-3"
    >
      <div className="flex items-center gap-3.5">
        {/* Avatar + Unclipped Bottom-Right Platform Badge */}
        <div className="relative size-11 shrink-0">
          <div className="size-11 rounded-full flex items-center justify-center overflow-hidden bg-muted/60">{avatar}</div>
          <Image
            src={platformIcon}
            alt=""
            width={18}
            height={18}
            className="absolute -bottom-0.5 -right-0.5 size-[18px] rounded-full ring-2 ring-card bg-card object-cover"
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[14px] font-sans fazer-num font-bold text-foreground truncate">{name}</span>
          </div>
          <div className="text-[11.5px] font-sans fazer-num text-muted-foreground truncate">{subline}</div>
        </div>

        {onFazer ? (
          <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11.5px] font-semibold bg-muted border border-border/60 whitespace-nowrap">
            <FazerMark className="h-[1.15em] text-foreground" />
            <span className="text-foreground">Fazer Verified</span>
          </span>
        ) : null}
      </div>
      {children}
    </motion.div>
  );
}

export function RecipientAtPrefix() {
  return <span className="text-muted-foreground font-semibold text-[14px]">@</span>;
}

/** Handle input with the inline Check button. */
export function RecipientHandleField({
  label,
  prefix,
  inputProps,
  onClear,
  checkReady,
  checkDisabled,
  checkLabel,
  onCheck,
  children,
}: {
  label: string;
  prefix?: ReactNode;
  inputProps: ComponentProps<"input">;
  onClear?: () => void;
  checkReady: boolean;
  checkDisabled: boolean;
  checkLabel: string;
  onCheck?: () => void;
  children?: ReactNode;
}) {
  return (
    <div>
      <label className="text-[12.5px] font-medium text-foreground px-1 mb-1.5 block">{label}</label>
      <div className="h-12 pl-4 pr-1.5 rounded-full border border-border/80 bg-card flex items-center gap-2 focus-within:border-foreground/30 focus-within:ring-2 focus-within:ring-foreground/10 transition-all shadow-2xs">
        {prefix}
        <input
          {...inputProps}
          className="flex-1 bg-transparent text-[14px] font-medium text-foreground placeholder:text-muted-foreground/50 outline-none border-none min-w-0"
        />
        {inputProps.value && (
          <button type="button" onClick={onClear} className="text-muted-foreground hover:text-foreground p-1 cursor-pointer">
            <X className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          disabled={checkDisabled}
          onClick={onCheck}
          className={cn(
            "h-9 px-4 rounded-full text-[13px] font-semibold tracking-tight transition-all shrink-0 select-none flex items-center justify-center gap-1.5",
            !checkReady
              ? "bg-muted/60 text-muted-foreground/50 border border-border/50 cursor-not-allowed"
              : "bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] active:scale-95 cursor-pointer backdrop-blur-md",
          )}
        >
          {checkLabel}
        </button>
      </div>
      {children}
    </div>
  );
}

/** 1. Big Amount Input, driven by the on-screen keypad. */
export function SendAmountDisplay({ amount, isOverBalance }: { amount: string; isOverBalance: boolean }) {
  return (
    <div className="w-full flex justify-center">
      <input
        id="fazer-amount-display"
        type="text"
        inputMode="none"
        readOnly
        value={amount}
        placeholder="0"
        className={cn(
          "w-full text-center font-normal fazer-num text-[54px] sm:text-[64px] tracking-tight bg-transparent border-none outline-none leading-none cursor-default select-none transition-colors",
          isOverBalance ? "text-destructive" : "text-foreground",
          !amount && "placeholder:text-muted-foreground/25",
        )}
      />
    </div>
  );
}

/** 2. Token Pill with Overlaid Chain Badge. */
export function SendTokenPill({
  tokenIcon,
  chainIcon,
  onClick,
  children,
}: {
  tokenIcon: string;
  chainIcon: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-2.5 h-9.5 px-4 rounded-full border border-border/80 bg-muted/40 hover:bg-muted/70 text-[13px] font-medium text-muted-foreground transition-all cursor-pointer"
    >
      <span className="relative size-5 shrink-0">
        <Image src={tokenIcon} alt="" width={20} height={20} className="size-full rounded-full" />
        <span className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full border border-card bg-card overflow-hidden flex items-center justify-center">
          <Image src={chainIcon} alt="" width={12} height={12} className="size-full object-contain" />
        </span>
      </span>
      {children}
      <ChevronDown className="size-3.5 text-muted-foreground ml-0.5" />
    </button>
  );
}

/** The review step's summary card with the big amount header. */
export function SendReviewCard({ amount, token, children }: { amount: string; token: string; children: ReactNode }) {
  return (
    <div className="rounded-[24px] bg-slate-50/80 dark:bg-secondary border border-border/70 p-4 space-y-3 shadow-xs">
      {/* Big Amount Header */}
      <div className="text-center py-1 border-b border-border/80 pb-3">
        <span className="text-[12px] text-muted-foreground font-medium block">You are sending</span>
        <div className="text-3xl font-light text-foreground tracking-tight mt-0.5">
          {amount} <span className="text-xl font-normal text-muted-foreground">{token}</span>
        </div>
      </div>
      {children}
    </div>
  );
}

export function SendReviewRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between pb-2.5 border-b border-border/80">
      <span className="text-[13px] text-muted-foreground font-normal">{label}</span>
      {children}
    </div>
  );
}

export function SendReviewFeeRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-[13px] text-muted-foreground font-normal whitespace-nowrap">{label}</span>
      {children}
    </div>
  );
}

export function SendReviewTotalRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between pt-2 border-t fazer-hairline">
      <span className="text-[13px] text-muted-foreground font-medium whitespace-nowrap">{label}</span>
      {children}
    </div>
  );
}

export function SendReviewFree({ children }: { children: ReactNode }) {
  return <span className="text-[12.5px] font-semibold text-success whitespace-nowrap">{children}</span>;
}

export function SendReviewAmount({ children }: { children: ReactNode }) {
  return <span className="text-[13.5px] font-bold text-foreground fazer-num">{children}</span>;
}
