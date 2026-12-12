"use client";

import { Plus_Jakarta_Sans } from "next/font/google";
import Image from "next/image";
import { useEffect, useState } from "react";
import { DiscordLogo } from "@/components/discord-logo";
import { GitHubLogo } from "@/components/github-logo";
import { TelegramLogo } from "@/components/telegram-logo";
import { XLogo } from "@/components/x-logo";
import { FazerMark } from "@/components/wordmark";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import signInBg from "./sign-in-bg.jpg";

const guardbaseFont = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500"],
});

type SocialIconKind = "x" | "discord" | "telegram" | "google" | "github" | "bitcoin";

const RECIPIENTS: readonly { handle: string; icon: SocialIconKind }[] = [
  { handle: "@elon", icon: "x" },
  { handle: "@jerallaire", icon: "x" },
  { handle: "@steve", icon: "discord" },
  { handle: "@pavel", icon: "telegram" },
  { handle: "@defunkt", icon: "github" },
  { handle: "vitalik.eth", icon: "bitcoin" },
  { handle: "sundar@gmail.com", icon: "google" },
];

function MonochromePlatformIcon({ kind }: { kind: SocialIconKind }) {
  switch (kind) {
    case "x":
      return <XLogo className="size-3.5 text-white/80 shrink-0" />;
    case "discord":
      return <DiscordLogo className="size-4 text-white/80 shrink-0" />;
    case "telegram":
      return <TelegramLogo className="size-3.5 text-white/80 shrink-0" />;
    case "github":
      return <GitHubLogo className="size-3.5 text-white/80 shrink-0" />;
    case "bitcoin":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className="size-3.5 text-white/80 shrink-0 fill-current">
          <path d="M16.92 10.64c.24-1.58-.97-2.43-2.61-2.99l.53-2.14-1.3-.32-.52 2.08c-.34-.08-.69-.16-1.04-.24l.52-2.1-1.3-.32-.53 2.14c-.28-.06-.56-.13-.83-.2l-1.8-.45-.35 1.39s.97.22.95.24c.53.13.62.48.61.76l-.61 2.45c.04.01.08.02.13.05l-.13-.03-.85 3.43c-.06.16-.23.4-.6.31.01.02-.95-.24-.95-.24l-.65 1.49 1.7.42c.32.08.63.16.94.24l-.54 2.17 1.3.32.53-2.14c.36.1.7.19 1.04.27l-.53 2.13 1.3.32.54-2.16c2.22.42 3.89.25 4.59-1.76.57-1.62-.03-2.55-1.2-3.16.85-.2 1.49-.76 1.66-1.91zm-2.97 4.16c-.4 1.62-3.13.74-4.01.52l.72-2.87c.88.22 3.71.66 3.29 2.35zm.4-4.19c-.37 1.47-2.64.72-3.38.54l.65-2.6c.74.18 3.12.53 2.73 2.06z" />
        </svg>
      );
    case "google":
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className="size-3.5 text-white/80 shrink-0 fill-current">
          <path d="M23.52 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.81zM12 24c3.24 0 5.96-1.07 7.94-2.91l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.28v3.11A12 12 0 0 0 12 24zM5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.29V6.6H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.4l4.01-3.11zM12 4.77c1.76 0 3.34.61 4.59 1.8l3.43-3.43C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4.01 3.11C6.23 6.88 8.88 4.77 12 4.77z" />
        </svg>
      );
  }
}

function LiveSentTypewriter() {
  const reduceMotion = useReducedMotion();
  const [state, setState] = useState<{ index: number; chars: number }>({
    index: 0,
    chars: RECIPIENTS[0]!.handle.length,
  });

  useEffect(() => {
    if (reduceMotion) return;

    let index = 0;
    let chars = 0;
    let deleting = false;
    let timer: ReturnType<typeof setTimeout>;

    const tick = () => {
      const target = RECIPIENTS[index % RECIPIENTS.length]!.handle;

      if (!deleting) {
        chars++;
        setState({ index: index % RECIPIENTS.length, chars });
        if (chars >= target.length) {
          deleting = true;
          timer = setTimeout(tick, 1100);
          return;
        }
      } else {
        chars--;
        setState({ index: index % RECIPIENTS.length, chars });
        if (chars <= 0) {
          deleting = false;
          index = (index + 1) % RECIPIENTS.length;
          timer = setTimeout(tick, 160);
          return;
        }
      }

      timer = setTimeout(tick, deleting ? 22 : 42);
    };

    timer = setTimeout(tick, 150);
    return () => clearTimeout(timer);
  }, [reduceMotion]);

  const item = RECIPIENTS[state.index] ?? RECIPIENTS[0]!;
  const visibleHandle = reduceMotion ? item.handle : item.handle.slice(0, state.chars);

  return (
    <div className="mt-2 inline-flex min-h-[24px] items-center justify-center gap-1.5 text-[clamp(13px,1.25vw,16px)] font-normal tracking-[-0.015em] text-white/55">
      <span>Sent 1000 USDC To</span>
      <span className="inline-flex items-center gap-1.5 text-white/75 font-medium">
        <span>{visibleHandle}</span>
        <span className="inline-flex items-center justify-center rounded-full bg-white/[0.08] p-1 ring-1 ring-white/15">
          <MonochromePlatformIcon kind={item.icon} />
        </span>
      </span>
      {!reduceMotion && (
        <span
          aria-hidden="true"
          className="inline-block h-[1em] w-[1.5px] translate-y-[0.5px] bg-white/45 animate-pulse"
        />
      )}
    </div>
  );
}

/**
 * The left half of sign-in on split-screen / desktop viewports:
 * HD purple-night landscape background with the headline:
 * "Your Super App for Payments & Onchain Finance" and live typewriter subline.
 */
export function BrandPanel({ mobileBare = false }: { mobileBare?: boolean } = {}) {
  return (
    <section
      aria-hidden="true"
      className={`relative isolate block flex-1 overflow-hidden bg-[#06000f] md:mr-[-36px] md:h-auto md:min-h-0 md:flex-none md:pr-[36px] lg:mr-[-44px] lg:pr-[44px] ${mobileBare ? "min-h-[110px]" : "min-h-[170px]"}`}
    >
      <div className="absolute inset-0 md:right-[36px] lg:right-[44px]">
        <Image
          src={signInBg}
          alt=""
          fill
          priority
          placeholder="blur"
          quality={90}
          sizes="(min-width: 1024px) 55vw, (min-width: 768px) 50vw, 100vw"
          className="object-cover object-[72%_82%] select-none pointer-events-none"
        />

        {/* Mobile only: the brand mark sits on the image, since the panel header is desktop-only.
            The bare variant (account setup) centers it in the middle of the shorter image. */}
        <div
          className={`absolute z-10 flex items-center gap-2 md:hidden ${
            mobileBare ? "left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" : "left-5 top-5"
          }`}
        >
          <FazerMark className="h-6 text-white" />
          <span className="text-[17px] font-semibold tracking-[-0.03em] text-white">Fazer</span>
        </div>

        {/* Centered Headline + Close Live Typewriter Line. The bare mobile variant (account setup)
            hides both on phones only - image and brand mark stay, desktop always shows everything. */}
        <div
          className={`${guardbaseFont.className} absolute inset-x-0 top-[24%] z-10 md:top-[18%] flex-col items-center justify-center px-4 text-center select-none pointer-events-none antialiased ${mobileBare ? "hidden md:flex" : "flex"}`}
        >
          <p className="max-w-[300px] text-[clamp(17px,3.4vh,22px)] font-normal tracking-[-0.03em] leading-tight text-white md:max-w-none md:text-[clamp(17px,1.8vw,26px)] md:whitespace-nowrap">
            Your Super App for Payments &amp; Onchain Finance
          </p>

          <LiveSentTypewriter />
        </div>
      </div>
    </section>
  );
}
