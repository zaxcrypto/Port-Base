"use client";

import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useEffect, useId, useState } from "react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  ChevronUp,
  Gift,
  House,
  Layers,
  Loader2,
  MessageCircle,
  MoreHorizontal,
  Plus,
  RotateCcw,
  ScanLine,
  Send,
  Settings,
  ShieldCheck,
  X,
} from "lucide-react";
import { FazerReceiptCard } from "@/components/fazer-receipt";
import { FazerMark, Wordmark } from "@/components/wordmark";
import { STATIC_CHAIN_ICONS } from "@/lib/static-chain-icons";
import { BASE_BADGE_ICON_DATA_URI, getInlineTokenIcon } from "@/lib/token-icons";
import { formatStockAmount, TOKENIZED_STOCK_SEEDS } from "@/lib/tokenized-stocks";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";

const EASE = [0.16, 1, 0.3, 1] as const;

export type DemoSurface = "phone" | "tma" | "desktop" | "extension";
type DemoView = "home" | "send" | "bridge" | "vaults";
type HomeTab = "tokens" | "defi" | "activity";
type FlowStep = "form" | "review" | "confirming" | "done";

const BALANCE = 8973.79;

/**
 * The demo portfolio mirrors a real Base Mainnet wallet: USDC plus live tokenized stocks,
 * priced with the seed fallbacks so the landing never touches the network. The USDC row is
 * the remainder that keeps the hero total honest against the stock rows.
 */
const DEMO_STOCKS = [
  { symbol: "TSLA", shares: 4.5 },
  { symbol: "NVDA", shares: 8.2 },
  { symbol: "AAPL", shares: 2.85 },
] as const;
const DEMO_STOCK_ROWS = DEMO_STOCKS.map(({ symbol, shares }) => {
  const seed = TOKENIZED_STOCK_SEEDS.find((entry) => entry.symbol === symbol)!;
  return { seed, shares, usdValue: shares * seed.fallbackPrice };
});
const STOCK_TOTAL = DEMO_STOCK_ROWS.reduce((sum, row) => sum + row.usdValue, 0);
const USDC_BALANCE = BALANCE - STOCK_TOTAL;

const ACTIVITY = [
  { handle: "@maya_design", platform: "x", amount: -50, when: "2m" },
  { handle: "@ravi.eth", platform: "telegram", amount: 120, when: "1h" },
  { handle: "@lena", platform: "discord", amount: -18.5, when: "Yesterday" },
  { handle: "@octo-dev", platform: "github", amount: 250, when: "Mon" },
] as const;

const VAULTS = [
  { name: "Steakhouse USDC", curator: "Morpho", apy: "6.84%", deposited: "2,400.00" },
  { name: "Gauntlet USDC Prime", curator: "Morpho", apy: "5.92%", deposited: "0.00" },
] as const;

const NAV = [
  { id: "home", label: "Home", icon: House },
  { id: "send", label: "Send", icon: Send },
  { id: "bridge", label: "Bridge", icon: ArrowLeftRight },
  { id: "vaults", label: "Vaults", icon: ShieldCheck },
] as const;

const RAIL = [
  { id: "home", label: "Home", icon: House },
  { id: "send", label: "Send", icon: Send },
  { id: "claim", label: "Claim", icon: Gift },
  { id: "bridge", label: "Bridge", icon: ArrowLeftRight },
  { id: "vaults", label: "Vault", icon: ShieldCheck },
  { id: "gateway", label: "Gateway", icon: Layers },
  { id: "chat", label: "Chat", icon: MessageCircle },
  { id: "settings", label: "Settings", icon: Settings },
] as const;

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function usd(value: number) {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Advances a demo flow from "confirming" to "done" after a short, cancellable delay. */
function useConfirmTimer(step: FlowStep, setStep: (s: FlowStep) => void, ms: number) {
  useEffect(() => {
    if (step !== "confirming") return;
    const timer = window.setTimeout(() => setStep("done"), ms);
    return () => window.clearTimeout(timer);
  }, [step, setStep, ms]);
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
  testIdPrefix,
  compact,
}: {
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  testIdPrefix?: string;
  compact?: boolean;
}) {
  const layoutId = useId();
  return (
    <div role="tablist" className="flex items-center gap-1 rounded-full border border-border bg-muted/60 p-1">
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={testIdPrefix ? `${testIdPrefix}-${o.id}` : undefined}
            onClick={() => onChange(o.id)}
            className={cn(
              "relative flex-1 cursor-pointer rounded-full font-semibold transition-colors",
              compact ? "h-7 px-2.5 text-[11.5px]" : "h-8 px-3 text-[12.5px]",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              FOCUS,
            )}
          >
            {active ? (
              <motion.span
                layoutId={layoutId}
                className="absolute inset-0 rounded-full border border-border bg-card shadow-2xs"
                transition={{ type: "spring", stiffness: 480, damping: 38 }}
              />
            ) : null}
            <span className="relative">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Mirrors the real wallet hero one-to-one: the full-bleed theme surface (rounded-b-[40px] on
 * the phone, rounded-[32px] inside the desktop column), the dotted world map washed over it,
 * glass avatar and bell up top, the centered balance, and the circular hero-liquid-glass quick
 * actions riding on the surface itself. Mainnet carries no network pill at all - the real
 * NetworkModeBadge renders null outside testnet, so the demo shows none either.
 */
function WalletHero({
  compact,
  extensionCompact,
  onNavigate,
}: {
  compact: boolean;
  extensionCompact?: boolean;
  onNavigate: (v: DemoView) => void;
}) {
  const actions = extensionCompact
    ? ([
        { id: "send", label: "Send", icon: Send, wired: true },
        { id: "receive", label: "Receive", icon: Plus, wired: false },
        { id: "claim", label: "Claim", icon: ArrowDownToLine, wired: false },
        { id: "refund", label: "Refund", icon: RotateCcw, wired: false },
        { id: "settings", label: "Settings", icon: Settings, wired: false },
      ] as const)
    : ([
        { id: "send", label: "Send", icon: ArrowUpRight, wired: true },
        { id: "receive", label: "Receive", icon: Plus, wired: false },
        { id: "claim", label: "Claim", icon: ArrowDownToLine, wired: false },
        { id: "scan", label: "Scan", icon: ScanLine, wired: false },
      ] as const);
  const topRadius = extensionCompact ? "rounded-b-[36px]" : compact ? "rounded-b-[40px]" : "rounded-[32px]";
  return (
    <div
      className={cn(
        "relative overflow-hidden bg-theme-hero text-white",
        topRadius,
        extensionCompact
          ? "px-5 pt-3.5 pb-4"
          : compact
            ? "px-5 pt-[calc(var(--demo-top)+6px)] pb-5"
            : "px-8 pt-6 pb-6",
      )}
    >
      {/* Dotted world map, treated exactly like the real hero (the base-blue palette styles
          .wallet-hero-map globally, so the wash matches production pixel for pixel). */}
      <div aria-hidden="true" className={cn("pointer-events-none absolute inset-0 overflow-hidden select-none", topRadius)}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/world-map-dots.jpg" alt="" className="wallet-hero-map size-full object-cover object-right grayscale opacity-20 mix-blend-soft-light" />
      </div>

      {compact || extensionCompact ? (
        <div className="relative z-10 flex items-center justify-between">
          <span className="grid size-9 select-none place-items-center rounded-full border border-white/20 bg-white/10 text-[13px] font-bold text-white/90 ring-1 ring-white/10">
            A
          </span>
          <span className="relative grid size-9 place-items-center rounded-full border border-white/20 bg-white/10 ring-1 ring-white/10">
            <Bell className="size-4 stroke-[2] text-white" aria-hidden="true" />
            <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-destructive" />
          </span>
        </div>
      ) : null}

      <div className={cn("relative z-10 flex flex-col items-center text-center", compact || extensionCompact ? "mt-2" : "mt-1")}>
        <span className="text-[12px] font-medium text-white/75">Total balance</span>
        <p className={cn("mt-1 font-bold leading-none tracking-tight", compact || extensionCompact ? "text-[38px]" : "text-[44px]")}>
          <span className="text-white/70">$</span>
          {usd(BALANCE)}
        </p>
        <p className="mt-2 text-[12px] font-medium text-white/75">@alex</p>
      </div>

      <nav
        aria-label="Wallet actions"
        className={cn("relative z-10 mt-4 flex items-center justify-center", extensionCompact ? "gap-3" : "gap-5 sm:gap-7")}
      >
        {actions.map(({ id, label, icon: Icon, wired }) => (
          <button
            key={id}
            type="button"
            onClick={() => wired && onNavigate("send")}
            className={cn("group flex cursor-pointer flex-col items-center gap-1.5 rounded-2xl", FOCUS)}
          >
            <span
              className={cn(
                "grid place-items-center rounded-full hero-liquid-glass text-white transition-transform active:scale-95",
                extensionCompact ? "size-10.5" : "size-12",
              )}
            >
              <Icon className={extensionCompact ? "size-[18px]" : "size-[20px]"} aria-hidden="true" />
            </span>
            <span className="text-[11px] font-medium text-white/85">{label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

/**
 * Static replica of the real BaseMainnetTokenList row: same geometry, same badge overlay,
 * same typography, fed with local demo numbers so the landing never fetches.
 */
function DemoTokenRow({
  symbol,
  name,
  icon,
  price,
  balance,
  usdValue,
  isStock,
}: {
  symbol: string;
  name: string;
  icon: string;
  price: number;
  balance: number;
  usdValue: number;
  isStock?: boolean;
}) {
  return (
    <div className="flex items-center justify-between rounded-[22px] border border-border/80 bg-card p-3.5 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
      <div className="flex min-w-0 items-center gap-3.5">
        <div className="relative size-11 shrink-0">
          <Image src={icon} alt={symbol} width={48} height={48} unoptimized className="size-full rounded-full object-cover" />
          <div className="absolute -bottom-1 -right-1 flex size-5 items-center justify-center overflow-hidden rounded-full border-2 border-card bg-card shadow-xs">
            <Image src={BASE_BADGE_ICON_DATA_URI} alt="Base" width={20} height={20} unoptimized className="size-full object-cover" />
          </div>
        </div>
        <div className="flex min-w-0 flex-col">
          <span className="text-[15px] font-bold leading-snug tracking-tight text-foreground">{symbol}</span>
          <span className="mt-0.5 truncate text-[12px] leading-tight text-muted-foreground">
            {name} · ${usd(price)}
          </span>
        </div>
      </div>
      <div className="shrink-0 pl-2 text-right">
        <div className="text-[15px] font-bold leading-snug tracking-tight text-foreground">${usd(usdValue)}</div>
        <div className="mt-0.5 text-[12px] font-medium leading-tight text-muted-foreground">
          {isStock ? formatStockAmount(balance) : usd(balance)} {symbol}
        </div>
      </div>
    </div>
  );
}

function DemoMainnetTokenList() {
  const rows = DEMO_STOCK_ROWS.map(({ seed, shares, usdValue }) => ({
    symbol: seed.symbol,
    name: `${seed.name} on Base`,
    icon: getInlineTokenIcon(seed.symbol, seed.icon),
    price: seed.fallbackPrice,
    balance: shares,
    usdValue,
    isStock: true,
  })).sort((a, b) => b.usdValue - a.usdValue);
  return (
    <div className="space-y-2 pb-4">
      <DemoTokenRow
        symbol="USDC"
        name="USD Coin on Base"
        icon={getInlineTokenIcon("USDC", "/tokens/usdc.svg")}
        price={1}
        balance={USDC_BALANCE}
        usdValue={USDC_BALANCE}
      />
      {rows.map((row) => (
        <DemoTokenRow key={row.symbol} {...row} />
      ))}
    </div>
  );
}

function HomeView({ compact, onNavigate }: { compact: boolean; onNavigate: (v: DemoView) => void }) {
  const [tab, setTab] = useState<HomeTab>("tokens");
  return (
    <div>
      <WalletHero compact={compact} onNavigate={onNavigate} />
      <div className={cn("mt-4 space-y-4", compact && "px-4")}>
        <Segmented
          options={[
            { id: "tokens", label: "Tokens" },
            { id: "defi", label: "DeFi" },
            { id: "activity", label: "Activity" },
          ]}
          value={tab}
          onChange={setTab}
          testIdPrefix="demo-tab"
        />
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={tab}
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -16 }}
            transition={{ duration: 0.24, ease: EASE }}
          >
            {tab === "tokens" ? (
              <DemoMainnetTokenList />
            ) : tab === "defi" ? (
              <div className="space-y-2">
                {VAULTS.slice(0, 1).map((v) => (
                  <div key={v.name} className="flex items-center justify-between gap-3 rounded-[22px] border border-border/80 bg-card p-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <Image src={STATIC_CHAIN_ICONS.usdc} alt="" width={40} height={40} unoptimized className="size-10 rounded-full" />
                      <div className="min-w-0">
                        <p className="truncate text-[13.5px] font-semibold">{v.name}</p>
                        <p className="text-[11.5px] text-muted-foreground">{v.curator} · {v.apy} APY</p>
                      </div>
                    </div>
                    <p className="shrink-0 text-[13.5px] font-semibold">${v.deposited}</p>
                  </div>
                ))}
              </div>
            ) : (
              <ul className="space-y-2" data-testid="demo-activity-list">
                {ACTIVITY.map((a) => (
                  <li key={a.handle} className="flex items-center justify-between gap-3 rounded-[22px] border border-border/80 bg-card px-3.5 py-3">
                    <div className="flex min-w-0 items-center gap-3 overflow-hidden">
                      <Image src={`/brand/${a.platform}.svg`} alt="" width={32} height={32} className="size-8 shrink-0" />
                      <div className="min-w-0">
                        <p className="truncate text-[13.5px] font-semibold">{a.handle}</p>
                        <p className="text-[11.5px] text-muted-foreground">{a.when}</p>
                      </div>
                    </div>
                    <span className={cn("shrink-0 text-[13.5px] font-semibold", a.amount > 0 ? "text-success" : "text-foreground")}>
                      {a.amount > 0 ? "+" : "-"}
                      {usd(Math.abs(a.amount))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

function FeeRows({ rows }: { rows: readonly { label: string; value: string; success?: boolean }[] }) {
  return (
    <div className="space-y-2.5 rounded-[20px] border border-border/70 bg-muted/40 p-3.5">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center justify-between text-[12.5px]">
          <span className="font-medium text-muted-foreground">{r.label}</span>
          <span className={cn("font-semibold", r.success ? "text-success" : "text-foreground")}>{r.value}</span>
        </div>
      ))}
    </div>
  );
}

function PrimaryButton({ children, onClick, disabled, testId }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; testId?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className={cn(
        "flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-theme-btn text-[14px] font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-default disabled:opacity-80",
        FOCUS,
      )}
    >
      {children}
    </button>
  );
}

function SendView({
  compact,
  onDone,
  onBack,
  recipient = "@maya_design",
}: {
  compact: boolean;
  onDone: () => void;
  onBack?: () => void;
  recipient?: string;
}) {
  const [amount, setAmount] = useState(50);
  const [step, setStep] = useState<FlowStep>("form");
  useConfirmTimer(step, setStep, 900);

  if (step === "done") {
    return (
      <div data-testid="demo-receipt" className={cn("pt-2", compact && "px-4 pt-[var(--demo-top)]")}>
        <FazerReceiptCard
          title={`${amount} USDC sent`}
          subtitle={`to ${recipient}`}
          network={{ name: "Base", icon: STATIC_CHAIN_ICONS.base }}
          txHash={{ hash: "0x7c1e4a9b2f03d8e6a51c94b07e2d3f8a6b19c0de42f7a8135e6b0c9d2a4f1e88" }}
          onDone={onDone}
        />
      </div>
    );
  }

  return (
    <div className={cn("space-y-4", compact && "px-4 pt-[var(--demo-top)]")}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to your wallet"
              className={cn("grid size-8 -ml-1.5 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground", FOCUS)}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
            </button>
          ) : null}
          <h3 className="text-[17px] font-semibold tracking-tight">Send</h3>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[12px] font-semibold">
          <Image src="/brand/x.svg" alt="" width={14} height={14} className="size-3.5" />
          {recipient}
        </span>
      </div>
      <div className="rounded-[24px] border border-border bg-card p-5 text-center">
        <p className="text-[44px] font-bold leading-none tracking-tight">
          {amount}
          <span className="ml-1.5 text-[18px] font-semibold text-muted-foreground">USDC</span>
        </p>
        <div className="mt-4 flex justify-center gap-2">
          {[10, 25, 50].map((preset) => (
            <button
              key={preset}
              type="button"
              aria-pressed={amount === preset}
              data-testid={`demo-preset-${preset}`}
              disabled={step !== "form"}
              onClick={() => setAmount(preset)}
              className={cn(
                "h-8 cursor-pointer rounded-full border px-3.5 text-[12.5px] font-semibold transition-colors",
                amount === preset ? "border-border bg-muted text-foreground" : "border-border/70 bg-card text-muted-foreground hover:text-foreground",
                FOCUS,
              )}
            >
              {preset}
            </button>
          ))}
        </div>
      </div>
      <AnimatePresence initial={false}>
        {step !== "form" ? (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} transition={{ duration: 0.28, ease: EASE }} className="overflow-hidden">
            <FeeRows
              rows={[
                { label: "Network", value: "Base" },
                { label: "Network Fee", value: "< 0.01 USDC" },
                { label: "Fazer Fee", value: "0.05%" },
              ]}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
      {step === "form" ? (
        <PrimaryButton testId="demo-review" onClick={() => setStep("review")}>Review</PrimaryButton>
      ) : (
        <PrimaryButton testId="demo-pay" disabled={step === "confirming"} onClick={() => setStep("confirming")}>
          {step === "confirming" ? (
            <>
              <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Confirming...
            </>
          ) : (
            `Pay ${amount} USDC`
          )}
        </PrimaryButton>
      )}
    </div>
  );
}

function BridgeView({ compact, onDone }: { compact: boolean; onDone: () => void }) {
  const [step, setStep] = useState<FlowStep>("form");
  useConfirmTimer(step, setStep, 1400);

  if (step === "done") {
    return (
      <div data-testid="demo-receipt" className={cn("pt-2", compact && "px-4 pt-[var(--demo-top)]")}>
        <FazerReceiptCard
          title="100 USDC bridged"
          subtitle="Base to Arbitrum"
          network={{ name: "Arbitrum One", icon: STATIC_CHAIN_ICONS.arbitrum }}
          networkFee="0.02 USDC"
          txHash={{ hash: "0x3fa98c21d7e0b45a6c13e9f2b8d07a4c51e6f9b2a0d3c8e7f41b26a95c0e7d13" }}
          onDone={onDone}
        />
      </div>
    );
  }

  const chain = (name: string, icon: string, label: string) => (
    <div className="flex items-center justify-between rounded-[20px] border border-border bg-card px-4 py-3">
      <div className="flex items-center gap-2.5">
        <Image src={icon} alt="" width={28} height={28} unoptimized className="size-7 rounded-full" />
        <div>
          <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
          <p className="text-[13.5px] font-semibold">{name}</p>
        </div>
      </div>
      <p className="text-[15px] font-semibold">100 USDC</p>
    </div>
  );

  return (
    <div className={cn("space-y-3", compact && "px-4 pt-[var(--demo-top)]")}>
      <h3 className="text-[17px] font-semibold tracking-tight">Bridge</h3>
      <div className="relative space-y-2">
        {chain("Base", STATIC_CHAIN_ICONS.base, "From")}
        <span className="absolute left-1/2 top-1/2 z-10 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-border bg-card text-muted-foreground">
          <ArrowDown className="size-4" aria-hidden="true" />
        </span>
        {chain("Arbitrum", STATIC_CHAIN_ICONS.arbitrum, "To")}
      </div>
      <FeeRows
        rows={[
          { label: "Fazer Fee", value: "Free", success: true },
          { label: "Network Gas (USDC)", value: "0.02" },
          { label: "You'll receive", value: "99.98 USDC" },
        ]}
      />
      <PrimaryButton testId="demo-bridge" disabled={step === "confirming"} onClick={() => setStep("confirming")}>
        {step === "confirming" ? (
          <>
            <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Bridging...
          </>
        ) : (
          "Start Bridge"
        )}
      </PrimaryButton>
    </div>
  );
}

function VaultsView({ compact }: { compact: boolean }) {
  return (
    <div className={cn("space-y-3", compact && "px-4 pt-[var(--demo-top)]")}>
      <h3 className="text-[17px] font-semibold tracking-tight">Vaults</h3>
      {VAULTS.map((v) => (
        <div key={v.name} className="rounded-[24px] border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <Image src={STATIC_CHAIN_ICONS.usdc} alt="" width={36} height={36} unoptimized className="size-9 rounded-full" />
              <div className="min-w-0">
                <p className="truncate text-[13.5px] font-semibold">{v.name}</p>
                <p className="text-[11.5px] text-muted-foreground">{v.curator}</p>
              </div>
            </div>
            <span className="shrink-0 rounded-full border border-border/80 bg-card px-2.5 py-1 text-[11.5px] font-semibold">{v.apy}</span>
          </div>
          <div className="mt-3 flex items-center justify-between border-t fazer-hairline pt-3 text-[12.5px]">
            <span className="text-muted-foreground">Deposited</span>
            <span className="font-semibold">${v.deposited}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function ViewSwitch({ view, children }: { view: string; children: React.ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={view}
        initial={reduce ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
        transition={{ duration: 0.22, ease: EASE }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

function MobileNav({ view, onChange }: { view: DemoView; onChange: (v: DemoView) => void }) {
  const layoutId = useId();
  const tab = (item: (typeof NAV)[number]) => {
    const Icon = item.icon;
    const current = view === item.id;
    return (
      <button
        key={item.id}
        type="button"
        aria-label={item.label}
        aria-pressed={current}
        data-testid={`demo-nav-${item.id}`}
        onClick={() => onChange(item.id)}
        className={cn(
          "relative flex size-10 cursor-pointer items-center justify-center rounded-full transition-colors",
          current ? "text-white" : "text-muted-foreground hover:text-foreground",
          FOCUS,
        )}
      >
        {current ? (
          <motion.span layoutId={layoutId} className="absolute inset-0 rounded-full bg-theme-nav-active shadow-xs" transition={{ type: "spring", stiffness: 480, damping: 36 }} />
        ) : null}
        <Icon className="relative z-10 size-[19px]" strokeWidth={current ? 2.3 : 1.8} aria-hidden="true" />
      </button>
    );
  };
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex justify-center">
      <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-white/60 bg-white/85 p-1 shadow-[0_16px_36px_rgba(0,0,0,0.12),0_4px_16px_rgba(0,0,0,0.06)] backdrop-blur-2xl dark:border-border dark:bg-card/85 dark:shadow-[0_20px_40px_-10px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.12)]">
        {NAV.slice(0, 2).map(tab)}
        <button
          type="button"
          aria-label="More"
          onClick={() => onChange("home")}
          className={cn("mx-0.5 flex h-11 min-w-[54px] cursor-pointer flex-col items-center justify-center rounded-full border border-border bg-card text-foreground", FOCUS)}
        >
          <ChevronUp className="size-4" aria-hidden="true" />
          <span className="text-[9.5px] font-semibold leading-none">More</span>
        </button>
        {NAV.slice(2).map(tab)}
      </div>
    </div>
  );
}

function TelegramHeader() {
  return (
    <div className="absolute inset-x-0 top-0 z-20 flex h-[88px] items-end justify-between border-b border-border bg-card/90 px-4 pb-2.5 text-[13px] font-semibold text-foreground backdrop-blur-xl">
      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-3 py-1.5">
        <X className="size-3.5" aria-hidden="true" /> Close
      </span>
      <span className="inline-flex items-center gap-1.5">
        <FazerMark className="h-3.5 w-auto text-[#315cff]" />
        Fazer
      </span>
      <span className="grid size-7 place-items-center rounded-full bg-muted">
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </span>
    </div>
  );
}

function renderView(view: DemoView, compact: boolean, go: (v: DemoView) => void, recipient?: string) {
  if (view === "send") return <SendView compact={compact} recipient={recipient} onDone={() => go("home")} />;
  if (view === "bridge") return <BridgeView compact={compact} onDone={() => go("home")} />;
  if (view === "vaults") return <VaultsView compact={compact} />;
  return <HomeView compact={compact} onNavigate={go} />;
}

/** The live Fazer UI rendered with local demo state. It never touches the network. */
export function DemoWalletApp({ surface, initialView = "home", recipient }: { surface: DemoSurface; initialView?: DemoView; recipient?: string }) {
  const [view, setView] = useState<DemoView>(initialView);

  if (surface === "desktop") {
    return (
      <div data-testid="demo-desktop" className="flex h-full w-full bg-background text-foreground">
        <nav aria-label="Demo navigation" className="flex w-[220px] shrink-0 flex-col gap-1 border-r border-border px-4 py-6">
          <Wordmark className="mb-6 px-3 text-[22px]" />
          {RAIL.map(({ id, label, icon: Icon }) => {
            const interactive = id === "home" || id === "send" || id === "bridge" || id === "vaults";
            const current = view === id;
            return (
              <button
                key={id}
                type="button"
                disabled={!interactive}
                aria-pressed={interactive ? current : undefined}
                data-testid={interactive ? `demo-rail-${id}` : undefined}
                onClick={() => interactive && setView(id as DemoView)}
                className={cn(
                  "flex h-11 items-center gap-3 rounded-full px-3 text-[14px] font-medium transition-colors",
                  current ? "bg-card text-foreground shadow-2xs ring-1 ring-border" : "text-muted-foreground",
                  interactive ? "cursor-pointer hover:text-foreground" : "cursor-default",
                  FOCUS,
                )}
              >
                <Icon className="size-[18px]" aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </nav>
        <main className="no-scrollbar min-w-0 flex-1 overflow-y-auto px-8 py-8">
          <div className="mx-auto w-full max-w-lg">
            <ViewSwitch view={view}>{renderView(view, false, setView)}</ViewSwitch>
          </div>
        </main>
        <aside className="w-[280px] shrink-0 px-6 pt-8">
          <div className="space-y-2 rounded-[24px] border border-border bg-card p-3">
            {(["send", "bridge", "vaults"] as const).map((id) => {
              const item = NAV.find((n) => n.id === id)!;
              const Icon = item.icon;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setView(id)}
                  className={cn("flex h-11 w-full cursor-pointer items-center gap-3 rounded-full border border-border bg-card px-4 text-[13.5px] font-semibold shadow-2xs hover:bg-muted/50", FOCUS)}
                >
                  <Icon className="size-4" aria-hidden="true" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </aside>
      </div>
    );
  }

  if (surface === "extension") {
    return (
      <div data-testid="demo-extension" className="no-scrollbar flex h-full flex-col overflow-y-auto bg-background text-foreground">
        <ViewSwitch view={view}>
          {view === "home" ? (
            <div className="pb-6">
              <WalletHero compact={false} extensionCompact onNavigate={setView} />
              <div className="mt-3.5 space-y-3 px-4">
                <DemoMainnetTokenList />
              </div>
            </div>
          ) : (
            <div className="p-4">
              <div className="mb-3 flex items-center justify-between">
                <Wordmark className="text-[18px]" />
                <span className="rounded-full border border-border bg-card px-2.5 py-1 text-[11.5px] font-semibold">${usd(BALANCE)}</span>
              </div>
              <SendView compact={false} recipient={recipient} onBack={() => setView("home")} onDone={() => setView("home")} />
            </div>
          )}
        </ViewSwitch>
      </div>
    );
  }

  const tma = surface === "tma";
  return (
    <div
      data-testid={tma ? "demo-tma" : "demo-phone"}
      className="absolute inset-0"
      style={{ "--demo-top": tma ? "100px" : "56px" } as React.CSSProperties}
    >
      {tma ? <TelegramHeader /> : null}
      <div className="no-scrollbar h-full overflow-y-auto">
        <div className="pb-28">
          <ViewSwitch view={view}>{renderView(view, true, setView, recipient)}</ViewSwitch>
        </div>
      </div>
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-24 bg-gradient-to-t from-background via-background/70 to-transparent" />
      <MobileNav view={view} onChange={setView} />
    </div>
  );
}
