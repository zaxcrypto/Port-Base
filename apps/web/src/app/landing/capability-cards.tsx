"use client";

import Image from "next/image";
import { motion } from "motion/react";
import {
  ArrowDown,
  ArrowLeftRight,
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronUp,
  ExternalLink,
  MessageCircle,
  Phone,
  Send,
  ShieldCheck,
  Smile,
  TrendingUp,
} from "lucide-react";
import { Reveal } from "@/components/reveal";
import { BASE_BADGE_ICON_DATA_URI, getInlineTokenIcon } from "@/lib/token-icons";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";

/** Exact Fazer theme hero gradients from globals.css, applied directly so html[data-palette] never overrides them. */
const THEME_BG = {
  baseBlue: "#0000ff",
  darkRed:
    "radial-gradient(125% 75% at 50% 105%, rgba(230, 25, 55, 0.36) 0%, transparent 74%), linear-gradient(180deg, #140204 0%, #4a0610 54%, #7d0d1e 100%)",
  darkGreen:
    "radial-gradient(125% 75% at 50% 105%, rgba(16, 185, 129, 0.36) 0%, transparent 74%), linear-gradient(180deg, #011109 0%, #054023 54%, #0a6338 100%)",
  arcCyan:
    "radial-gradient(125% 75% at 50% 105%, rgba(51, 183, 221, 0.45) 0%, transparent 74%), linear-gradient(180deg, #33b7dd 0%, #2caecc 54%, #269ec0 100%)",
  darkPurple:
    "radial-gradient(125% 75% at 50% 105%, rgba(155, 48, 255, 0.42) 0%, transparent 74%), linear-gradient(180deg, #06030a 0%, #2a0a4c 54%, #681cb3 100%)",
} as const;

const PAYMENTS_CODE = [
  'import { createPayment } from "fazer/payments";',
  'const tx = await createPayment({',
  '  to: "@base", platform: "x",',
  '  amount: "1250.00", asset: "USDC",',
  '  network: "base", approval: "passkey"',
  '});',
  'await settleOnBase(tx.id);',
];

const STOCKS_CODE = [
  'import { createPublicClient, http } from "viem";',
  'import { base } from "viem/chains";',
  'const client = createPublicClient({',
  '  chain: base, transport: http()',
  '});',
  'const equities = await getBaseEquities(wallet);',
  'return formatPortfolio(equities);',
];

const SWAP_CODE = [
  'import { quoteSwap } from "fazer/swap";',
  'const route = await quoteSwap({',
  '  from: "USDC", to: "NVDA",',
  '  amount: "1000.00", chain: "base"',
  '});',
  'await walletClient.execute(route);',
];

const CHAT_CODE = [
  'import { sealMessage } from "fazer/e2ee";',
  'const cipher = await sealMessage({',
  '  peer: "@jessepollak", pinLocked: true,',
  '  body: "Sent 250 USDC on Base"',
  '});',
  'await sendThreadEvent(threadId, cipher);',
];

const VAULT_CODE = [
  'import { depositVault } from "fazer/morpho";',
  'const pos = await depositVault({',
  '  vault: "steakhouse-usdc",',
  '  amount: "4200.00", chain: "base"',
  '});',
  'return { apy: "6.84%", liquid: true };',
];

const PAYOUT_ROWS = [
  { handle: "@base", platform: "x", channel: "X · Base", amount: "$1,250" },
  { handle: "@elonmusk", platform: "x", channel: "X · Base", amount: "$500" },
  { handle: "@jessepollak", platform: "telegram", channel: "Telegram", amount: "$850" },
  { handle: "@brian_armstrong", platform: "github", channel: "GitHub", amount: "$1,650" },
] as const;

const EQUITY_ROWS = [
  { symbol: "TSLA", name: "Tesla Inc.", icon: "/tokens/tsla.png", shares: "4.50", value: "$1,919.52" },
  { symbol: "NVDA", name: "NVIDIA Corp.", icon: "/tokens/nvda.png", shares: "8.20", value: "$1,248.37" },
  { symbol: "AAPL", name: "Apple Inc.", icon: "/tokens/aapl.png", shares: "2.85", value: "$1,003.94" },
  { symbol: "SPACEX", name: "SpaceX", icon: "/tokens/spacex.png", shares: "5.33", value: "$748.67" },
] as const;

const SWAP_SCENES = [
  { pay: "1,000", receive: "6.568", symbol: "NVDA", icon: "/tokens/nvda.png" },
  { pay: "500", receive: "1.172", symbol: "TSLA", icon: "/tokens/tsla.png" },
  { pay: "750", receive: "2.129", symbol: "AAPL", icon: "/tokens/aapl.png" },
] as const;

const CHAT_MESSAGES = [
  { from: "peer", text: "Just shipped the Base update." },
  { from: "self", amount: "$250.00", token: "USDC", tx: "0x7c1e...1e88", time: "09:41" },
  { from: "peer", text: "Landed instantly. Ready to launch." },
  { from: "self", text: "Encrypted call in 5?" },
] as const;

const VAULT_CARDS = [
  { name: "Steakhouse USDC", curator: "Steakhouse", apy: "6.84%", tvl: "$48.2M", liquidity: "$12.4M" },
  { name: "Gauntlet USDC", curator: "Gauntlet", apy: "5.92%", tvl: "$34.1M", liquidity: "$9.85M" },
  { name: "Moonwell USDC", curator: "Block Analitica", apy: "6.25%", tvl: "$21.6M", liquidity: "$6.40M" },
] as const;

/**
 * Non-overlapping keyframe opacity envelopes for a 3-scene slow loop (12s total, 4s per scene).
 * Each scene fades cleanly to 0 before the next fades in so two texts never overlap.
 */
const SCENE_OPACITY: readonly number[][] = [
  [1, 1, 0, 0, 0, 0, 0, 0, 0, 1],
  [0, 0, 0, 1, 1, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 1, 1, 0, 0],
];
const SCENE_TIMES = [0, 0.28, 0.32, 0.35, 0.61, 0.65, 0.68, 0.94, 0.98, 1];

function StageTexture({ lines }: { lines: readonly string[] }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden select-none">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/world-map-dots.jpg" alt="" className="wallet-hero-map size-full object-cover object-right grayscale opacity-20 mix-blend-soft-light" />
      <pre className="absolute inset-0 overflow-hidden px-3.5 pt-2.5 font-mono text-[9.5px] leading-[1.85] text-white/[0.16]">
        {lines.join("\n")}
      </pre>
    </div>
  );
}

function PaymentsStage({ reduced }: { reduced: boolean }) {
  const loop = [...PAYOUT_ROWS, ...PAYOUT_ROWS];
  return (
    <div style={{ background: THEME_BG.baseBlue }} className="relative h-[276px] overflow-hidden px-5 pt-5 select-none">
      <StageTexture lines={PAYMENTS_CODE} />
      <div className="relative mx-auto flex h-full max-w-[276px] flex-col overflow-hidden rounded-t-[26px] border-x border-t border-black/10 bg-card text-foreground shadow-[0_16px_38px_rgba(0,0,0,0.22)] dark:border-white/12">
        <div className="flex items-center justify-between px-4 pt-2.5 pb-1">
          <span className="font-mono text-[10px] font-medium tabular-nums text-foreground/75">09:41</span>
          <span className="h-[13px] w-[52px] rounded-full bg-foreground/90 dark:bg-black" aria-hidden="true" />
          <span className="w-[26px]" aria-hidden="true" />
        </div>
        <div className="px-4 pt-2.5 pb-2.5">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-medium text-foreground/90">Payouts</span>
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground">Base Mainnet</span>
          </div>
          <p className="mt-1 font-mono text-[14.5px] font-medium tracking-tight tabular-nums text-foreground">4,250.00 USDC</p>
        </div>
        <div className="relative flex-1 overflow-hidden border-t border-border/60 px-4">
          <motion.div
            animate={reduced ? undefined : { y: ["0%", "-50%"] }}
            transition={reduced ? undefined : { duration: 18, ease: "linear", repeat: Infinity }}
            className="flex flex-col"
          >
            {loop.map((row, idx) => (
              <div key={`${row.handle}-${idx}`} className="flex items-center justify-between gap-2 border-b border-border/50 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Image src={`/brand/${row.platform}.svg`} alt="" width={24} height={24} className="size-6 shrink-0 rounded-full" />
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-medium leading-tight text-foreground">{row.handle}</p>
                    <p className="mt-0.5 text-[10px] leading-tight text-muted-foreground">{row.channel}</p>
                  </div>
                </div>
                <span className="shrink-0 font-mono text-[11px] font-normal tabular-nums text-foreground/90">{row.amount}</span>
              </div>
            ))}
          </motion.div>
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-3 bg-gradient-to-b from-card to-transparent" />
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent" />
        </div>
      </div>
    </div>
  );
}

function TokenizationStage({ reduced }: { reduced: boolean }) {
  const loop = [...EQUITY_ROWS, ...EQUITY_ROWS];
  return (
    <div style={{ background: THEME_BG.darkRed }} className="relative h-[276px] overflow-hidden pl-6 pt-5 select-none">
      <StageTexture lines={STOCKS_CODE} />
      <div className="relative flex h-full flex-col overflow-hidden rounded-tl-[18px] border-t border-l border-black/10 bg-card text-foreground shadow-[0_16px_38px_rgba(0,0,0,0.28)] dark:border-white/12">
        <div className="flex items-center gap-2 border-b border-border/60 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-foreground/15" />
            <span className="size-2 rounded-full bg-foreground/15" />
            <span className="size-2 rounded-full bg-foreground/15" />
          </div>
          <div className="ml-1.5 h-4 flex-1 rounded-full bg-muted/70" />
        </div>
        <div className="px-4 pt-3.5 pb-3">
          <div className="flex items-center gap-2">
            <Image src={BASE_BADGE_ICON_DATA_URI} alt="Base" width={18} height={18} unoptimized className="size-[18px] rounded-full" />
            <span className="text-[12.5px] font-medium text-foreground">Tokenized equities</span>
          </div>
          <p className="mt-3 font-mono text-[9.5px] font-medium uppercase tracking-[0.1em] text-muted-foreground">Portfolio on Base</p>
          <p className="mt-0.5 font-mono text-[23px] font-medium leading-none tracking-tight tabular-nums text-foreground">$4,920.50</p>
        </div>
        <div className="relative flex-1 overflow-hidden border-t border-border/60 px-4">
          <motion.div
            animate={reduced ? undefined : { y: ["0%", "-50%"] }}
            transition={reduced ? undefined : { duration: 20, ease: "linear", repeat: Infinity }}
            className="flex flex-col"
          >
            {loop.map((row, idx) => (
              <div key={`${row.symbol}-${idx}`} className="flex items-center justify-between gap-2 border-b border-border/50 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <Image
                    src={getInlineTokenIcon(row.symbol, row.icon)}
                    alt={row.symbol}
                    width={20}
                    height={20}
                    unoptimized
                    className="size-5 shrink-0 rounded-full object-cover"
                  />
                  <span className="truncate text-[12px] font-medium text-foreground">{row.symbol}</span>
                </div>
                <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] tabular-nums">
                  <span className="text-foreground/90">{row.value}</span>
                  <span className="w-[34px] text-right text-[10px] text-muted-foreground">{row.shares}</span>
                </div>
              </div>
            ))}
          </motion.div>
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-3 bg-gradient-to-b from-card to-transparent" />
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent" />
        </div>
      </div>
    </div>
  );
}

function SwapStage({ reduced }: { reduced: boolean }) {
  return (
    <div style={{ background: THEME_BG.darkGreen }} className="relative flex h-[276px] items-center justify-center overflow-hidden p-5 select-none">
      <StageTexture lines={SWAP_CODE} />
      <div className="relative w-full max-w-[278px] rounded-[20px] border border-black/10 bg-card p-4 text-foreground shadow-[0_16px_38px_rgba(0,0,0,0.26)] dark:border-white/12">
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-medium text-foreground">Swap</span>
          <span className="font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-muted-foreground">Via Base</span>
        </div>

        <div className="relative mt-3 space-y-2">
          <div className="flex items-center justify-between rounded-[14px] bg-muted/55 px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-muted-foreground">You pay</p>
              <div className="relative mt-1 h-[22px]">
                {SWAP_SCENES.map((scene, idx) => (
                  <motion.p
                    key={scene.symbol}
                    initial={idx === 0 ? { opacity: 1 } : { opacity: 0 }}
                    animate={reduced ? { opacity: idx === 0 ? 1 : 0 } : { opacity: SCENE_OPACITY[idx] }}
                    transition={reduced ? undefined : { duration: 12, times: SCENE_TIMES, repeat: Infinity, ease: "easeInOut" }}
                    className="absolute inset-0 font-mono text-[19px] font-normal leading-none tracking-tight tabular-nums text-foreground"
                  >
                    {scene.pay}
                  </motion.p>
                ))}
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-card px-2.5 py-1 text-[11px] font-medium text-foreground shadow-2xs">
              <Image src={getInlineTokenIcon("USDC", "/tokens/usdc.svg")} alt="USDC" width={16} height={16} unoptimized className="size-4 rounded-full" />
              USDC
            </span>
          </div>

          <motion.span
            aria-hidden="true"
            animate={reduced ? undefined : { rotate: [0, 0, 180, 180, 180, 360, 360, 360, 540, 540] }}
            transition={reduced ? undefined : { duration: 12, times: SCENE_TIMES, repeat: Infinity, ease: "easeInOut" }}
            className="absolute left-1/2 top-1/2 z-10 grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-border/80 bg-card text-muted-foreground shadow-2xs"
          >
            <ArrowDown className="size-3" />
          </motion.span>

          <div className="relative h-[58px] rounded-[14px] bg-muted/55 px-3.5 py-2.5">
            {SWAP_SCENES.map((scene, idx) => (
              <motion.div
                key={scene.symbol}
                initial={idx === 0 ? { opacity: 1 } : { opacity: 0 }}
                animate={reduced ? { opacity: idx === 0 ? 1 : 0 } : { opacity: SCENE_OPACITY[idx] }}
                transition={reduced ? undefined : { duration: 12, times: SCENE_TIMES, repeat: Infinity, ease: "easeInOut" }}
                className="absolute inset-0 flex items-center justify-between px-3.5 py-2.5"
              >
                <div>
                  <p className="font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-muted-foreground">You receive</p>
                  <p className="mt-1 font-mono text-[19px] font-normal leading-none tracking-tight tabular-nums text-foreground">{scene.receive}</p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-card px-2.5 py-1 text-[11px] font-medium text-foreground shadow-2xs">
                  <Image
                    src={getInlineTokenIcon(scene.symbol, scene.icon)}
                    alt={scene.symbol}
                    width={16}
                    height={16}
                    unoptimized
                    className="size-4 rounded-full object-cover"
                  />
                  {scene.symbol}
                </span>
              </motion.div>
            ))}
          </div>
        </div>

        <div className="mt-3 flex h-8 w-full items-center justify-center rounded-full bg-muted/75 text-[11.5px] font-medium text-foreground/90">
          Review swap
        </div>
      </div>
    </div>
  );
}

function ChatStage({ reduced }: { reduced: boolean }) {
  const loop = [...CHAT_MESSAGES, ...CHAT_MESSAGES];
  return (
    <div style={{ background: THEME_BG.arcCyan }} className="relative h-[276px] overflow-hidden px-6 pt-5 select-none">
      <StageTexture lines={CHAT_CODE} />
      <div className="relative mx-auto flex h-full max-w-[360px] flex-col overflow-hidden rounded-t-[24px] border-x border-t border-black/10 bg-card text-foreground shadow-[0_16px_38px_rgba(0,0,0,0.2)] dark:border-white/12">
        {/* Real Fazer chat thread header (matching chat-active-thread.tsx 1:1) */}
        <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <ChevronLeft className="size-4 shrink-0 text-foreground stroke-[2.2]" aria-hidden="true" />
            <div className="relative size-8 shrink-0 overflow-hidden rounded-full border border-border/50 bg-muted">
              <Image src="/ai-avatars/astro-bot.svg" alt="Jesse" width={32} height={32} unoptimized className="size-full object-cover" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1">
                <span className="truncate text-[12.5px] font-semibold leading-tight text-foreground">@jessepollak</span>
                <CheckCircle2 className="size-3.5 shrink-0 fill-[#0066ff] text-white" aria-hidden="true" />
              </div>
              <span className="block text-[10px] font-medium leading-tight text-success">online</span>
            </div>
          </div>
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted/70 text-foreground/80">
            <Phone className="size-3.5" aria-hidden="true" />
          </span>
        </div>

        {/* Live gliding Fazer bubbles with real friend avatar + signature dark payment receipt */}
        <div className="relative flex-1 overflow-hidden px-3 py-2">
          <motion.div
            animate={reduced ? undefined : { y: ["0%", "-50%"] }}
            transition={reduced ? undefined : { duration: 22, ease: "linear", repeat: Infinity }}
            className="flex flex-col gap-2.5 pb-2.5"
          >
            {loop.map((msg, idx) => (
              <div key={idx} className={cn("flex items-end gap-1.5", msg.from === "self" ? "justify-end" : "justify-start")}>
                {msg.from === "peer" ? (
                  <div className="mb-0.5 size-6 shrink-0 overflow-hidden rounded-full border border-border/40 bg-muted">
                    <Image src="/ai-avatars/astro-bot.svg" alt="" width={24} height={24} unoptimized className="size-full object-cover" />
                  </div>
                ) : null}
                {"amount" in msg ? (
                  <div className="w-[215px] rounded-[20px] rounded-br-[6px] border border-border/80 bg-card p-3 text-left text-foreground shadow-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[10.5px] font-semibold text-muted-foreground">
                        {msg.amount} {msg.token} Sent
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-semibold text-primary">
                        Explorer <ExternalLink className="size-2.5" aria-hidden="true" />
                      </span>
                    </div>
                    <div className="my-2 flex items-center gap-2">
                      <Image
                        src={getInlineTokenIcon("USDC", "/tokens/usdc.svg")}
                        alt="USDC"
                        width={20}
                        height={20}
                        unoptimized
                        className="size-5 shrink-0 rounded-full"
                      />
                      <span className="font-mono text-[17px] font-bold leading-none tracking-tight tabular-nums text-foreground">
                        {msg.amount}{" "}
                        <span className="font-sans text-[12px] font-semibold text-muted-foreground">{msg.token}</span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between border-t fazer-hairline pt-1.5 text-[10px] text-muted-foreground">
                      <span className="font-medium text-foreground/80">Claimed · Base</span>
                      <span className="inline-flex items-center gap-1">
                        {msg.time}
                        <CheckCheck className="size-3 text-primary stroke-[2.2]" aria-hidden="true" />
                      </span>
                    </div>
                  </div>
                ) : (
                  <div
                    className={cn(
                      "max-w-[78%] rounded-[18px] px-3 py-1.5 text-[11.5px] leading-relaxed",
                      msg.from === "self"
                        ? "rounded-br-[4px] bg-[#0066ff] text-white"
                        : "rounded-bl-[4px] bg-muted/80 text-foreground",
                    )}
                  >
                    {msg.text}
                  </div>
                )}
              </div>
            ))}
          </motion.div>
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-3 bg-gradient-to-b from-card to-transparent" />
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-card to-transparent" />
        </div>

        {/* Real Fazer chat bottom composer: Pay pill + Message capsule with Smile icon */}
        <div className="flex items-center gap-2 border-t border-border/60 bg-card px-3 py-2">
          <span className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-full bg-theme-btn px-2.5 text-[11px] font-semibold text-white">
            Pay <ChevronUp className="size-3 stroke-[2.5]" aria-hidden="true" />
          </span>
          <span className="flex h-7 flex-1 items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2.5 text-[11px] text-muted-foreground">
            <Smile className="size-3.5 shrink-0 stroke-[2]" aria-hidden="true" />
            <span>Message...</span>
          </span>
        </div>
      </div>
    </div>
  );
}

function MorphoVaultStage({ reduced }: { reduced: boolean }) {
  return (
    <div style={{ background: THEME_BG.darkPurple }} className="relative flex h-[276px] items-center justify-center overflow-hidden px-5 py-4 select-none">
      <StageTexture lines={VAULT_CODE} />
      {/* Single solid opaque Fazer VaultCard shell so background dots never bleed through during transitions */}
      <div className="relative flex w-full max-w-[360px] flex-col justify-between rounded-[22px] border border-black/10 bg-card p-4 text-foreground shadow-[0_16px_38px_rgba(0,0,0,0.3)] dark:border-white/12">
        <div className="relative" style={{ height: 128 }}>
          {VAULT_CARDS.map((vault, idx) => (
            <motion.div
              key={vault.name}
              initial={idx === 0 ? { opacity: 1 } : { opacity: 0 }}
              animate={reduced ? { opacity: idx === 0 ? 1 : 0 } : { opacity: SCENE_OPACITY[idx] }}
              transition={reduced ? undefined : { duration: 12, times: SCENE_TIMES, repeat: Infinity, ease: "easeInOut" }}
              className="absolute inset-0 flex flex-col justify-between"
            >
              {/* Real Fazer VaultCard header */}
              <div className="flex items-start justify-between gap-2.5 border-b border-border/50 pb-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Image
                    src={getInlineTokenIcon("USDC", "/tokens/usdc.svg")}
                    alt="USDC"
                    width={36}
                    height={36}
                    unoptimized
                    className="size-9 shrink-0 rounded-full"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-bold tracking-tight text-foreground">{vault.name}</p>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      Curated by <span className="font-medium text-foreground">{vault.curator}</span>
                    </p>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-[10px] text-muted-foreground">Net APY</p>
                  <p className="font-mono text-[17px] font-bold leading-tight tabular-nums text-sky-600 dark:text-sky-400">{vault.apy}</p>
                </div>
              </div>

              {/* Real Fazer VaultCard 3-column metrics strip */}
              <div className="grid grid-cols-3 gap-2 pt-2.5 text-[11px]">
                <div className="min-w-0">
                  <span className="block text-[10px] text-muted-foreground">Network</span>
                  <span className="mt-0.5 inline-flex items-center gap-1 font-semibold whitespace-nowrap text-foreground">
                    <Image src={BASE_BADGE_ICON_DATA_URI} alt="Base" width={14} height={14} unoptimized className="size-3.5 shrink-0 rounded-full" />
                    Base
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="block text-[10px] text-muted-foreground">Deposits</span>
                  <span className="mt-0.5 block font-mono font-semibold whitespace-nowrap tabular-nums text-foreground">{vault.tvl}</span>
                </div>
                <div className="min-w-0 text-right">
                  <span className="block text-[10px] text-muted-foreground">Liquidity</span>
                  <span className="mt-0.5 block font-mono font-semibold whitespace-nowrap tabular-nums text-foreground">{vault.liquidity}</span>
                </div>
              </div>
            </motion.div>
          ))}
        </div>

        {/* Real Fazer VaultCard Deposit CTA */}
        <div className="mt-3.5 flex h-9 w-full items-center justify-center rounded-full bg-theme-btn text-[12px] font-semibold text-white">
          Deposit USDC
        </div>
      </div>
    </div>
  );
}

const CAPABILITIES = [
  {
    id: "payments",
    icon: Send,
    title: "Payments",
    body: "Send USDC to any @handle on X, Telegram, Discord, or GitHub on Base in seconds.",
    stage: PaymentsStage,
    span: "md:col-span-2",
  },
  {
    id: "tokenization",
    icon: TrendingUp,
    title: "Tokenized stocks",
    body: "Hold and trade onchain equities like TSLA, NVDA, and AAPL right alongside USDC on Base.",
    stage: TokenizationStage,
    span: "md:col-span-2",
  },
  {
    id: "swap",
    icon: ArrowLeftRight,
    title: "Instant Swap",
    body: "Swap USDC into tokenized stocks or ETH at live market rates right inside your wallet.",
    stage: SwapStage,
    span: "md:col-span-2",
  },
  {
    id: "chat",
    icon: MessageCircle,
    title: "Encrypted Chat",
    body: "PIN-gated end-to-end encrypted messages and voice calls with instant USDC transfers inside every thread.",
    stage: ChatStage,
    span: "md:col-span-3",
  },
  {
    id: "morpho",
    icon: ShieldCheck,
    title: "Morpho Vaults",
    body: "Earn live onchain yield on idle USDC through curated Morpho vaults on Base with zero lockups.",
    stage: MorphoVaultStage,
    span: "md:col-span-3",
  },
] as const;

export function CapabilityCards() {
  const reduced = Boolean(useReducedMotion());
  return (
    <div className="mt-14 grid gap-5 md:grid-cols-6">
      {CAPABILITIES.map((item, i) => {
        const Icon = item.icon;
        const Stage = item.stage;
        return (
          <Reveal
            key={item.id}
            delay={i * 0.05}
            className={cn(
              "flex flex-col overflow-hidden rounded-[26px] border border-border/80 bg-card shadow-[0_2px_10px_rgba(13,16,23,0.03)] dark:shadow-[0_6px_24px_rgba(0,0,0,0.35)]",
              item.span,
            )}
          >
            <Stage reduced={reduced} />
            <div className="flex flex-1 flex-col border-t border-border/40 bg-muted/25 px-6 pt-5 pb-7 dark:bg-card">
              <span className="text-foreground/80">
                <Icon className="size-[18px] stroke-[1.75]" aria-hidden="true" />
              </span>
              <h3 className="mt-4 text-[17px] font-medium tracking-[-0.02em] text-foreground">{item.title}</h3>
              <p className="mt-1.5 text-[13.5px] leading-[1.6] text-muted-foreground">{item.body}</p>
            </div>
          </Reveal>
        );
      })}
    </div>
  );
}
