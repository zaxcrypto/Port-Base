"use client";

import Link from "next/link";
import { useMotionValueEvent, useScroll } from "motion/react";
import { useState } from "react";
import { handleLandingStartClick } from "@/app/landing/eligibility-flow";
import { ThemeToggle } from "@/components/theme-toggle";
import { LANDING_THEME_PINNED } from "@/app/landing/theme-pin";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/wordmark";
import { cn } from "@/lib/utils";

const NAV_LINKS = [
  { href: "#features", label: "Features" },
  { href: "#security", label: "Security" },
  { href: "#faq", label: "FAQ" },
] as const;

/**
 * Fixed glass navigation. The page reserves `--landing-nav-h` above the hero so the pill never sits
 * on top of copy; it only firms up its glass once content scrolls beneath it. Zero eager prefetching.
 */
export function SiteHeader() {
  const { scrollY } = useScroll();
  const [scrolled, setScrolled] = useState(false);
  useMotionValueEvent(scrollY, "change", (y) => setScrolled(y > 8));

  return (
    <header data-testid="landing-header" className="pointer-events-none fixed inset-x-0 top-0 z-50 px-4 pt-3 sm:pt-4">
      <div
        data-scrolled={scrolled ? "true" : undefined}
        className={cn(
          "pointer-events-auto mx-auto flex h-14 max-w-5xl items-center justify-between gap-3 rounded-full border px-3 pl-5 transition-[background-color,border-color,box-shadow] duration-300 sm:px-3.5 sm:pl-6",
          scrolled
            ? "border-border bg-card/80 shadow-[0_10px_30px_-12px_rgba(13,16,23,0.12)] backdrop-blur-2xl backdrop-saturate-[180%] dark:shadow-[0_16px_36px_-12px_rgba(0,0,0,0.6)]"
            : "border-transparent bg-transparent",
        )}
      >
        <Link href="/" prefetch={false} className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
          <Wordmark className="text-[21px]" />
        </Link>

        <nav aria-label="Landing sections" className="hidden items-center gap-7 text-[13.5px] font-medium text-muted-foreground md:flex">
          {NAV_LINKS.map((item) => (
            <a key={item.href} href={item.href} className="transition-colors hover:text-foreground">
              {item.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-1.5 sm:gap-2">
          {/* While the hackathon pin holds the landing in light Base Blue, the toggle would be a
              dead control here - the forced theme ignores it - so it stays off the nav entirely. */}
          {LANDING_THEME_PINNED ? null : <ThemeToggle />}
          <Button asChild variant="ghost" size="sm" className="hidden rounded-full text-[13.5px] font-medium text-foreground/80 hover:bg-muted/70 sm:inline-flex">
            <Link href="/claim" prefetch={false}>
              Claim
            </Link>
          </Button>
          <Button asChild size="sm" className="h-9 rounded-full bg-theme-btn px-4 text-[13.5px] font-semibold text-white shadow-none hover:opacity-95">
            <Link href="/sign-in" prefetch={false} onClick={handleLandingStartClick}>
              Open Fazer
            </Link>
          </Button>
        </div>
      </div>
    </header>
  );
}
