"use client";

import { useCallback, useRef, useState } from "react";
import { motion, useScroll, useTransform } from "motion/react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DEMO_ARC_BALANCE, DEMO_RECIPIENTS, demoTotal } from "@/features/landing-demo/data";
import type { DemoStatusMessage } from "@/features/landing-demo/runtime";
import { useMediaQuery } from "@/lib/use-media-query";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { IphoneFrame, MacBookFrame } from "./landing/device-frames";
import { handleLandingStartClick } from "./landing/eligibility-flow";
import { LiveScreen } from "./landing/live-screen";

const EASE = [0.16, 1, 0.3, 1] as const;

function ChromeIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 shrink-0" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="#4285F4" />
      <path d="M12 2a10 10 0 0 1 8.66 5H12a5 5 0 0 0-4.33 2.5L4.34 4.2A9.96 9.96 0 0 1 12 2Z" fill="#EA4335" />
      <path d="M12 22a10 10 0 0 1-7.66-17.8l3.33 5.3A5 5 0 0 0 12 17l-3.3 5.45A10.1 10.1 0 0 1 12 22Z" fill="#34A853" />
      <path d="M20.66 7A10 10 0 0 1 12 22l3.33-5.75A5 5 0 0 0 12 7h8.66Z" fill="#FBBC05" />
      <circle cx="12" cy="12" r="4" fill="#fff" />
      <circle cx="12" cy="12" r="3" fill="#4285F4" />
    </svg>
  );
}

function AppleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 shrink-0 fill-current" aria-hidden="true">
      <path d="M16.37 12.64c-.02-2.06 1.68-3.05 1.76-3.1-.96-1.4-2.45-1.59-2.98-1.61-1.27-.13-2.48.75-3.12.75-.64 0-1.64-.73-2.7-.71-1.39.02-2.67.81-3.38 2.05-1.44 2.5-.37 6.2 1.03 8.23.69 1 1.51 2.11 2.58 2.07 1.04-.04 1.43-.67 2.68-.67 1.25 0 1.61.67 2.7.65 1.12-.02 1.82-1.01 2.5-2.01.79-1.15 1.11-2.27 1.13-2.33-.02-.01-2.18-.84-2.2-3.32ZM14.32 6.57c.57-.69.95-1.65.85-2.61-.82.03-1.82.55-2.41 1.24-.53.61-.99 1.59-.86 2.53.91.07 1.85-.46 2.42-1.16Z" />
    </svg>
  );
}

function PlayStoreIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5 shrink-0" aria-hidden="true">
      <path d="M3.6 2.4a1.4 1.4 0 0 0-.6 1.16v16.88a1.4 1.4 0 0 0 .6 1.16l9.6-9.6-9.6-9.6Z" fill="#00D2FF" />
      <path d="M16.6 15.4 13.2 12l3.4-3.4 3.84 2.2c.88.5.88 1.9 0 2.4l-3.84 2.2Z" fill="#FFCE00" />
      <path d="M16.6 15.4 13.2 12 3.6 21.6c.42.26.98.26 1.54-.06l11.46-6.14Z" fill="#FF3A44" />
      <path d="M16.6 8.6 5.14 2.46A1.48 1.48 0 0 0 3.6 2.4L13.2 12l3.4-3.4Z" fill="#00F076" />
    </svg>
  );
}

const MARQUEE_ITEMS = [
  { label: "Chrome Extension", badge: "Soon", icon: ChromeIcon },
  { label: "iOS App", badge: "Soon", icon: AppleIcon },
  { label: "Android App", badge: "Soon", icon: PlayStoreIcon },
] as const;

type HeroStatus = Omit<DemoStatusMessage, "type">;

const DEFAULT_STATUS: HeroStatus = {
  index: 0,
  phase: "ready",
  amount: DEMO_RECIPIENTS[0].amount,
  handle: DEMO_RECIPIENTS[0].handle,
  platform: DEMO_RECIPIENTS[0].platform,
  total: demoTotal(DEMO_ARC_BALANCE),
};

const DESKTOP_DEMO = { width: 1440, height: 900 } as const;
const PHONE_DEMO = { width: 402, height: 913 } as const;

export function Hero() {
  const reduce = useReducedMotion();
  const showDesktopDemo = useMediaQuery("(min-width: 640px)");
  const stageRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<HeroStatus>(DEFAULT_STATUS);
  const onStatus = useCallback((next: DemoStatusMessage) => setStatus(next), []);
  const { scrollYProgress } = useScroll({ target: stageRef, offset: ["start end", "end start"] });
  const phoneY = useTransform(scrollYProgress, [0, 1], reduce ? [0, 0] : [40, -40]);
  const macY = useTransform(scrollYProgress, [0, 1], reduce ? [0, 0] : [12, -12]);

  // Always animate to the resting state: dropping the props after hydration would strand the copy at opacity 0.
  const enter = (delay: number) => ({
    initial: { opacity: 0, y: 16 },
    animate: { opacity: 1, y: 0 },
    transition: reduce ? { duration: 0 } : { duration: 0.7, ease: EASE, delay },
  });

  return (
    <section
      aria-labelledby="hero-title"
      style={{ paddingTop: "calc(var(--landing-nav-h) + 48px)" }}
      className="relative px-5 pb-24 sm:px-6 lg:pb-32"
    >
      <div className="mx-auto max-w-6xl">
        <div className="mx-auto max-w-2xl text-center">
          <motion.p
            {...enter(0)}
            className="inline-flex h-5 items-center justify-center font-mono text-[10.5px] font-medium uppercase tracking-[0.16em] text-primary"
          >
            <span aria-hidden="true">{"{"}</span>
            <motion.span
              animate={
                reduce
                  ? undefined
                  : {
                      maxWidth: ["360px", "360px", "0px", "0px", "360px"],
                      opacity: [1, 1, 0, 0, 1],
                      paddingLeft: ["0.55em", "0.55em", "0em", "0em", "0.55em"],
                      paddingRight: ["0.55em", "0.55em", "0em", "0em", "0.55em"],
                    }
              }
              transition={
                reduce
                  ? undefined
                  : {
                      duration: 7.2,
                      times: [0, 0.52, 0.68, 0.78, 0.94],
                      repeat: Infinity,
                      ease: [0.65, 0, 0.35, 1],
                    }
              }
              className="inline-block overflow-hidden whitespace-nowrap px-[0.55em]"
            >
              The onchain social payment app
            </motion.span>
            <span aria-hidden="true">{"}"}</span>
          </motion.p>

          <motion.h1
            id="hero-title"
            {...enter(0.04)}
            style={{ fontSize: "clamp(32px, 4.4vw, 52px)" }}
            className="mt-3.5 font-semibold leading-[1.06] tracking-[-0.04em] text-balance text-foreground"
          >
            Money that moves like a message.
          </motion.h1>

          <motion.p {...enter(0.08)} className="mx-auto mt-3.5 max-w-lg text-[15px] leading-relaxed text-muted-foreground text-pretty sm:text-[16px]">
            Pay any @handle in USDC or tokenized stocks, and earn on Base.
          </motion.p>

          <motion.div {...enter(0.12)} className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            <Button asChild size="lg" className="h-11 rounded-full bg-theme-btn px-7 text-[14px] font-semibold text-white shadow-none hover:opacity-95">
              <Link href="/sign-in" prefetch={false} onClick={handleLandingStartClick}>
                Launch Fazer
              </Link>
            </Button>
            <Button
              asChild
              size="lg"
              variant="secondary"
              className="h-11 rounded-full border border-border bg-card px-6 text-[14px] font-semibold hover:bg-muted/60"
            >
              <a href="#features">Watch it work</a>
            </Button>
          </motion.div>

          {/* Slow horizontal marquee of upcoming native apps (seamless GPU loop, zero clutter) */}
          <motion.div
            {...enter(0.16)}
            aria-label="Upcoming apps"
            className="mx-auto mt-7 max-w-md overflow-hidden"
            style={{
              WebkitMaskImage: "linear-gradient(to right, transparent, black 14%, black 86%, transparent)",
              maskImage: "linear-gradient(to right, transparent, black 14%, black 86%, transparent)",
            }}
          >
            <motion.div
              animate={reduce ? undefined : { x: ["0%", "-50%"] }}
              transition={reduce ? undefined : { duration: 18, ease: "linear", repeat: Infinity }}
              className="flex w-max items-center gap-2.5 pr-2.5"
            >
              {[...MARQUEE_ITEMS, ...MARQUEE_ITEMS, ...MARQUEE_ITEMS, ...MARQUEE_ITEMS].map((item, idx) => {
                const Icon = item.icon;
                return (
                  <span
                    key={`${item.label}-${idx}`}
                    className="inline-flex shrink-0 items-center gap-2 rounded-full border border-border/80 bg-card/90 px-3.5 py-1.5 text-[12px] font-medium whitespace-nowrap text-foreground shadow-2xs"
                  >
                    <Icon />
                    <span>{item.label}</span>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{item.badge}</span>
                  </span>
                );
              })}
            </motion.div>
          </motion.div>
        </div>

        <motion.div ref={stageRef} {...enter(0.22)} className="relative mt-14 sm:mt-16 lg:mt-18">
          <div className="relative mx-auto max-w-5xl lg:pr-28">
            <motion.div style={{ y: macY }} className="hidden sm:block">
              <MacBookFrame testId="macbook-mockup">
                <LiveScreen scene="send" width={DESKTOP_DEMO.width} height={DESKTOP_DEMO.height} eager={showDesktopDemo} mirror={status} />
              </MacBookFrame>
            </motion.div>
            <motion.div style={{ y: phoneY }} className="relative z-20 sm:mt-12 lg:absolute lg:right-0 lg:-bottom-14 lg:mt-0">
              <IphoneFrame testId="iphone-mockup-wallet">
                <LiveScreen scene="send" width={PHONE_DEMO.width} height={PHONE_DEMO.height} eager onStatus={onStatus} />
              </IphoneFrame>
            </motion.div>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
