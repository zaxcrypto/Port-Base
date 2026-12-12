"use client";

import { Check, Fingerprint, Undo2 } from "lucide-react";
import { motion } from "motion/react";
import { GoogleLogo } from "@/components/google-logo";
import { ArcNetworkIcon } from "@/components/network";
import { PLATFORM_MARK, PlatformLogo } from "@/components/platform";
import { PLATFORMS } from "@/lib/platforms";
import { cn } from "@/lib/utils";
import { useMotionKey, useReducedMotion } from "@/lib/use-reduced-motion";

const EASE = [0.16, 1, 0.3, 1] as const;

/** Plays once as the card scrolls into view; with reduced motion it simply shows. */
function useEnter() {
  const reduce = useReducedMotion();
  return (delay = 0, from: { y?: number; scale?: number } = { y: 12 }) =>
    reduce
      ? {}
      : {
          initial: { opacity: 0, ...from },
          whileInView: { opacity: 1, y: 0, scale: 1 },
          viewport: { once: true, amount: 0.6 },
          transition: { duration: 0.7, ease: EASE, delay },
        };
}

/**
 * Every piece of art sits in one of these. Decorative, so hidden from screen readers. It remounts when
 * reduced motion takes effect after hydration, so art that started moving starts over still.
 */
function Frame({ className, children }: { className: string; children: React.ReactNode }) {
  const motionKey = useMotionKey();
  return (
    <div key={motionKey} aria-hidden="true" className={className}>
      {children}
    </div>
  );
}

function Done({ className }: { className?: string }) {
  return (
    <span className={`grid size-5 place-items-center rounded-full bg-success text-success-foreground ${className ?? ""}`}>
      <Check className="size-3" strokeWidth={3} aria-hidden="true" />
    </span>
  );
}

/** "No seed phrase": a Google button, then a wallet that is ready. */
export function GoogleArt() {
  const enter = useEnter();
  return (
    <Frame className="relative h-40">
      <motion.div
        className="surface absolute top-3 left-0 flex items-center gap-2 rounded-full px-4 py-2.5 text-[14px] font-semibold whitespace-nowrap"
        {...enter(0)}
      >
        <GoogleLogo className="size-4" />
        Continue with Google
      </motion.div>
      <motion.div
        className="surface absolute right-0 bottom-3 flex items-center gap-3 rounded-2xl py-3 pr-3 pl-3.5 whitespace-nowrap"
        {...enter(0.35, { y: 16, scale: 0.96 })}
      >
        <span className="dot-sphere size-7" />
        <span>
          <span className="block text-[13px] font-semibold">Wallet ready</span>
          <span className="block text-[12px] text-muted-foreground">No seed phrase</span>
        </span>
        <Done />
      </motion.div>
    </Frame>
  );
}

/** "Their account is the proof": every platform's mark, ringed as the account is verified. */
export function AccountProofArt() {
  const reduce = useReducedMotion();
  const enter = useEnter();
  return (
    <Frame className="relative grid h-40 place-items-center">
      <div className="relative grid size-24 place-items-center">
        <svg viewBox="0 0 100 100" className="absolute inset-0 -rotate-90">
          <circle cx="50" cy="50" r="46" fill="none" stroke="var(--border)" strokeWidth="3" />
          <motion.circle
            cx="50"
            cy="50"
            r="46"
            fill="none"
            stroke="var(--primary)"
            strokeWidth="3"
            strokeLinecap="round"
            {...(reduce
              ? {}
              : {
                  initial: { pathLength: 0 },
                  whileInView: { pathLength: 1 },
                  viewport: { once: true, amount: 0.6 },
                  transition: { duration: 1.1, ease: EASE, delay: 0.1 },
                })}
          />
        </svg>
        {/* The five marks on a small circle inside the ring, starting at the top. */}
        {PLATFORMS.map((platform, i) => {
          const angle = (i / PLATFORMS.length) * 2 * Math.PI - Math.PI / 2;
          return (
            <span
              key={platform}
              className={cn("absolute grid size-7 place-items-center rounded-full ring-2 ring-card", PLATFORM_MARK[platform])}
              style={{ left: `calc(50% + ${Math.cos(angle) * 26}px - 14px)`, top: `calc(50% + ${Math.sin(angle) * 26}px - 14px)` }}
            >
              <PlatformLogo platform={platform} className="size-3.5" />
            </span>
          );
        })}
      </div>
      <motion.div
        className="surface absolute right-0 bottom-2 flex items-center gap-2 rounded-full py-1.5 pr-2 pl-3.5 text-[13px] font-semibold"
        {...enter(0.9)}
      >
        @sam
        <Done />
      </motion.div>
    </Frame>
  );
}

/** "Nothing gets stuck": an unclaimed payment heading back to the sender. */
export function ReturnArt() {
  const reduce = useReducedMotion();
  const enter = useEnter();
  return (
    <Frame className="relative h-40">
      <div className="absolute inset-x-2 top-1/2 h-px -translate-y-1/2 bg-border" />
      <span className="surface absolute top-1/2 left-0 -translate-y-1/2 rounded-full px-3 py-1.5 text-[13px] font-semibold">
        You
      </span>
      <span className="surface absolute top-1/2 right-0 -translate-y-1/2 rounded-full px-3 py-1.5 text-[13px] font-semibold text-muted-foreground">
        7 days
      </span>
      {/* The track between the two chips; the dot rides it from right to left. */}
      <div className="absolute inset-y-0 right-[5.75rem] left-[4.5rem]">
        <motion.span
          className="dot-sphere dot-cast absolute top-1/2 size-6 -translate-x-1/2 -translate-y-1/2"
          style={{ left: reduce ? "0%" : "100%" }}
          {...(reduce
            ? {}
            : {
                whileInView: { left: "0%" },
                viewport: { once: true, amount: 0.6 },
                transition: { duration: 1.4, ease: EASE, delay: 0.2 },
              })}
        />
      </div>
      <motion.span
        className="surface absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-semibold whitespace-nowrap"
        {...enter(1.1)}
      >
        <Undo2 className="size-3.5" aria-hidden="true" />
        Back to you
      </motion.span>
    </Frame>
  );
}

/** "Fazer pays the gas": the network fee on Arc, covered. */
export function GasArt() {
  const enter = useEnter();
  return (
    <Frame className="relative grid h-40 place-items-center">
      <motion.div className="surface w-full max-w-[300px] rounded-2xl p-4" {...enter(0.05)}>
        <div className="flex items-center gap-3">
          <ArcNetworkIcon size={32} />
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-semibold">Network fee</span>
            <span className="block text-[12px] text-muted-foreground">Arc testnet</span>
          </span>
          <motion.span
            className="flex items-center gap-1.5 rounded-full bg-success/12 px-2.5 py-1 text-[12px] font-semibold whitespace-nowrap text-success-ink"
            {...enter(0.55, { scale: 0.8 })}
          >
            <Check className="size-3" strokeWidth={3} aria-hidden="true" />
            Paid by Fazer
          </motion.span>
        </div>
      </motion.div>
    </Frame>
  );
}

/** "Every payment needs you": the passkey prompt on every send. */
export function PasskeyArt() {
  const reduce = useReducedMotion();
  const enter = useEnter();
  return (
    <Frame className="relative grid h-40 place-items-center">
      <div className="relative grid size-20 place-items-center">
        {reduce ? null : (
          <motion.span
            className="absolute inset-0 rounded-full border-2 border-primary"
            initial={{ opacity: 0.6, scale: 0.8 }}
            animate={{ opacity: 0, scale: 1.35 }}
            transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
          />
        )}
        <span className="grid size-16 place-items-center rounded-full bg-primary text-primary-foreground shadow-[0_12px_28px_-10px_var(--dot-shadow)]">
          <Fingerprint className="size-8" strokeWidth={1.75} aria-hidden="true" />
        </span>
      </div>
      <motion.span
        className="surface absolute bottom-1 rounded-full px-3 py-1.5 text-[12px] font-semibold whitespace-nowrap"
        {...enter(0.4)}
      >
        Every payment
      </motion.span>
    </Frame>
  );
}
