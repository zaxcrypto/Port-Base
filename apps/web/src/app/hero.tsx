"use client";

import { useCallback, useRef, useState } from "react";
import { motion, useScroll, useTransform } from "motion/react";
import Image from "next/image";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DEMO_ARC_BALANCE, DEMO_RECIPIENTS, demoTotal } from "@/features/landing-demo/data";
import type { DemoStatusMessage } from "@/features/landing-demo/runtime";
import { useMediaQuery } from "@/lib/use-media-query";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { IphoneFrame, MacBookFrame } from "./landing/device-frames";
import { LiveScreen } from "./landing/live-screen";

const EASE = [0.16, 1, 0.3, 1] as const;

const LOGOS = [
  { src: "/brand/x.svg", label: "X" },
  { src: "/brand/telegram.svg", label: "Telegram" },
  { src: "/brand/discord.svg", label: "Discord" },
  { src: "/brand/github.svg", label: "GitHub" },
  { src: "/brand/google.svg", label: "Google" },
  { src: "/brand/arc-network.svg", label: "Arc" },
  { src: "/brand/base.svg", label: "Base" },
  { src: "/brand/arbitrum.svg", label: "Arbitrum" },
  { src: "/brand/solana.svg", label: "Solana" },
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
      className="relative px-5 pt-[calc(var(--landing-nav-h)+56px)] pb-24 sm:px-6 lg:pt-[calc(var(--landing-nav-h)+88px)] lg:pb-32"
    >
      <div className="mx-auto max-w-6xl">
        <div className="mx-auto max-w-3xl text-center">
          <motion.h1
            id="hero-title"
            {...enter(0)}
            className="text-[clamp(44px,7vw,84px)] font-semibold leading-[0.98] tracking-[-0.05em] text-balance text-foreground"
          >
            Money that moves like a message.
          </motion.h1>

          <motion.p {...enter(0.06)} className="mx-auto mt-6 max-w-lg text-[17px] leading-relaxed text-muted-foreground text-pretty sm:text-[19px]">
            Pay any @handle in USDC. Instantly, everywhere.
          </motion.p>

          <motion.div {...enter(0.12)} className="mt-9 flex flex-wrap items-center justify-center gap-3">
            <Button asChild size="xl" className="rounded-full bg-theme-btn px-8 font-semibold text-white shadow-none hover:opacity-95">
              <Link href="/sign-in" prefetch={false}>
                Launch Fazer
              </Link>
            </Button>
            <Button
              asChild
              size="xl"
              variant="secondary"
              className="rounded-full border border-border bg-card px-7 font-semibold hover:bg-muted/60"
            >
              <a href="#surfaces">Watch it work</a>
            </Button>
          </motion.div>

          <motion.div {...enter(0.18)} className="mt-10 flex flex-wrap items-center justify-center gap-3" aria-label="Supported platforms and networks">
            {LOGOS.map((l) => (
              <Image key={l.label} src={l.src} alt={l.label} title={l.label} width={22} height={22} className="size-[22px] rounded-full opacity-80 transition-opacity hover:opacity-100" />
            ))}
          </motion.div>
        </div>

        <motion.div ref={stageRef} {...enter(0.24)} className="relative mt-16 sm:mt-20 lg:mt-24">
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
