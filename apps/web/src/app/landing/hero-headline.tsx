"use client";

import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { DEMO_RECIPIENTS } from "@/features/landing-demo/data";
import type { DemoStatusMessage } from "@/features/landing-demo/runtime";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";

const amountFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

const PLATFORM_ICON = {
  x: { src: "/brand/x.svg", invert: true, name: "X" },
  telegram: { src: "/brand/telegram.svg", invert: false, name: "Telegram" },
  discord: { src: "/brand/discord.svg", invert: false, name: "Discord" },
} as const;

/** Typing pace: a calm, deliberate keystroke - fast enough to feel live, slow enough to read. */
const TYPE_MS = 52;
const DELETE_MS = 24;

type Phase = DemoStatusMessage["phase"];
type Recipient = (typeof DEMO_RECIPIENTS)[number];

function InlineLogo({ src, invert = false, className }: { src: string; invert?: boolean; className?: string }) {
  return (
    <Image
      src={src}
      alt=""
      width={48}
      height={48}
      className={cn("inline-block size-[0.74em] align-[-0.09em] mx-[0.05em] rounded-full", invert && "dark:invert", className)}
    />
  );
}

/**
 * The tail of the statement as one flat stream of tokens: characters plus the two icon slots.
 * Group marks the fragments that must never break across lines.
 */
type Token = { key: string; char?: string; icon?: "usdc" | Recipient["platform"]; group: number };

function tailTokens(who: Recipient): Token[] {
  const tokens: Token[] = [];
  const push = (text: string, group: number) => {
    for (const char of text) tokens.push({ key: `c${tokens.length}:${char}`, char, group });
  };
  tokens.push({ key: "usdc", icon: "usdc", group: 0 });
  push(" ", 0);
  push(`${amountFormat.format(Number(who.amount))} USDC`, 0);
  push(" to ", 1);
  push(`@${who.handle}`, 1);
  push(" on ", 2);
  tokens.push({ key: `plat:${who.platform}`, icon: who.platform, group: 2 });
  push(` ${PLATFORM_ICON[who.platform].name}`, 2);
  return tokens;
}

function tokenKey(token: Token): string {
  return token.icon ? `i:${token.icon}` : `c:${token.char}`;
}

/**
 * Types the token stream the way a person edits text: delete backwards only as far as the common
 * prefix, then type forward. One stream means one caret and strictly ordered frames, so the line
 * never jumps and the motion always reads as deliberate typing rather than noise.
 */
function useTypedTokens(target: Token[], reduce: boolean): { count: number; active: boolean } {
  const [count, setCount] = useState(target.length);
  const [active, setActive] = useState(false);
  const current = useRef(target);

  useEffect(() => {
    if (reduce) {
      current.current = target;
      return;
    }
    const cur = current.current;
    let prefix = 0;
    while (prefix < cur.length && prefix < target.length && tokenKey(cur[prefix]) === tokenKey(target[prefix])) prefix++;
    if (prefix === cur.length && cur.length === target.length) return;
    let cancelled = false;
    let timer = 0;
    let shown = Math.max(cur.length, 0);
    const tick = () => {
      if (cancelled) return;
      if (shown > prefix) {
        shown -= 1;
        setCount(shown);
        timer = window.setTimeout(tick, DELETE_MS);
        return;
      }
      if (shown < target.length) {
        shown += 1;
        setCount(shown);
        timer = window.setTimeout(tick, TYPE_MS);
        return;
      }
      setActive(false);
    };
    timer = window.setTimeout(() => {
      if (cancelled) return;
      setActive(true);
      tick();
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      current.current = target.slice(0, shown);
    };
  }, [target, reduce]);

  if (reduce) return { count: target.length, active: false };
  return { count, active };
}

/** The blinking caret, overlaid absolutely so it never shifts the line it trails. */
function Caret() {
  return <span aria-hidden="true" className="pointer-events-none relative -ml-[0.02em] inline-block h-[0.82em] w-[0.045em] animate-pulse rounded-full bg-current align-[-0.12em]" />;
}

function TokenIcon({ icon }: { icon: "usdc" | Recipient["platform"] }) {
  if (icon === "usdc") return <InlineLogo src="/brand/usdc-token.svg" />;
  const meta = PLATFORM_ICON[icon];
  return <InlineLogo src={meta.src} invert={meta.invert} />;
}

/** The live typed tail: tokens revealed one at a time, split across two fixed-height lines. */
function TypedTail({ who, reduce, verb }: { who: Recipient; reduce: boolean; verb: React.ReactNode }) {
  const target = tailTokens(who);
  const { count, active } = useTypedTokens(target, reduce);
  const visible = target.slice(0, count);
  const renderGroup = (group: number) =>
    visible
      .filter((token) => (group === 0 ? token.group === 0 : token.group >= 1))
      .map((token) => (token.icon ? <TokenIcon key={token.key} icon={token.icon} /> : <span key={token.key}>{token.char}</span>));
  const lastVisible = visible[visible.length - 1];
  const caretIn = active && lastVisible ? lastVisible.group : -1;
  return (
    <>
      <span className="block min-h-[1.06em] whitespace-nowrap">
        {verb} {renderGroup(0)}
        {caretIn === 0 ? <Caret /> : null}
      </span>
      <span className="block min-h-[1.06em] whitespace-nowrap">
        {renderGroup(1)}
        {caretIn >= 1 ? <Caret /> : null}
      </span>
    </>
  );
}

/** The verb morphs with a quick quiet crossfade - the tail is where the typing performance lives. */
function Verb({ value, reduce }: { value: string; reduce: boolean }) {
  return (
    <span className="inline-grid align-baseline">
      <AnimatePresence initial={false}>
        <motion.span
          key={value}
          className="[grid-area:1/1] whitespace-nowrap"
          initial={reduce ? false : { opacity: 0, filter: "blur(3px)" }}
          animate={{ opacity: 1, filter: "blur(0px)", transition: { duration: reduce ? 0 : 0.32, ease: [0.22, 1, 0.36, 1] } }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, filter: "blur(3px)", transition: { duration: 0.16, ease: "easeIn" } }}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** One full static statement, rendered invisibly to pin the headline's height. */
function GhostStatement({ who }: { who: Recipient }) {
  const icon = PLATFORM_ICON[who.platform];
  return (
    <>
      <span className="whitespace-nowrap">Successfully sent</span>{" "}
      <span className="whitespace-nowrap">
        <InlineLogo src="/brand/usdc-token.svg" /> {amountFormat.format(Number(who.amount))} USDC
      </span>{" "}
      <span className="whitespace-nowrap">to @{who.handle}</span>{" "}
      <span className="whitespace-nowrap">
        on <InlineLogo src={icon.src} invert={icon.invert} /> {icon.name}
      </span>
    </>
  );
}

/**
 * The proof statement for the payment the hero phone is making right now, edited live like a
 * person at a keyboard: one continuous typing stream, one caret, no jumps. Invisible ghosts of
 * the tallest statements share the grid cell, so the subhead and buttons below never move.
 */
export function HeroHeadline({ active, phase }: { active: number; phase: Phase }) {
  const reduce = useReducedMotion();
  const who = DEMO_RECIPIENTS[active % DEMO_RECIPIENTS.length];
  const verb = phase === "sent" ? "Successfully sent" : "Sending";

  return (
    <h1
      id="hero-title"
      className="text-[34px] font-semibold leading-[1.06] tracking-[-0.035em] text-[var(--landing-ink)] sm:text-5xl lg:text-[58px] xl:text-[64px]"
    >
      <span className="sr-only">Send USDC to anyone by their @handle, instantly.</span>
      <span aria-hidden="true">
        <TypedTail who={who} reduce={reduce} verb={<Verb value={verb} reduce={reduce} />} />
      </span>
    </h1>
  );
}
