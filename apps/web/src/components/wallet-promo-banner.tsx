"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { useAuthGate } from "@/lib/use-auth-gate";
import { useNetworkMode } from "@/lib/network-mode-client";
import { getInlineTokenIcon } from "@/lib/token-icons";

const BRIDGE_CHAINS = [
  { name: "Base", icon: "/brand/base.svg" },
  { name: "Arbitrum", icon: "/brand/arbitrum.svg" },
  { name: "Optimism", icon: "/brand/optimism.svg" },
  { name: "Polygon", icon: "/brand/polygon.svg" },
  { name: "Avalanche", icon: "/brand/avalanche.svg" },
];

const SWAP_LOGOS = [
  { name: "NVDA", icon: getInlineTokenIcon("NVDA") },
  { name: "AAPL", icon: getInlineTokenIcon("AAPL") },
  { name: "TSLA", icon: getInlineTokenIcon("TSLA") },
  { name: "META", icon: getInlineTokenIcon("META") },
];

/** Assets you can deposit into Morpho vaults on Base: USDC vaults plus tokenized stock markets. */
const VAULT_LOGOS = [
  { name: "USDC", icon: getInlineTokenIcon("USDC") },
  { name: "NVDA", icon: getInlineTokenIcon("NVDA") },
  { name: "AAPL", icon: getInlineTokenIcon("AAPL") },
  { name: "TSLA", icon: getInlineTokenIcon("TSLA") },
];

export function WalletPromoBanner({
  className,
  flush = false,
}: {
  className?: string;
  flush?: boolean;
}) {
  const { gate, signedIn } = useAuthGate();
  const [networkMode] = useNetworkMode();
  const isMainnet = networkMode === "mainnet";
  const [slide, setSlide] = useState<0 | 1>(0);
  const [chainIndex, setChainIndex] = useState(0);
  const [logoIndex, setLogoIndex] = useState(0);
  const bannerRef = useRef<HTMLDivElement>(null);

  // Live 1-second asset/chain rotation (paused while tab or banner is hidden). Assets always rotate
  // since the Morpho vault slide shows them on every network; chains only feed the testnet slide.
  useEffect(() => {
    const chainTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (bannerRef.current && bannerRef.current.offsetParent === null) return;
      setLogoIndex((prev) => (prev + 1) % SWAP_LOGOS.length);
      if (!isMainnet) {
        setChainIndex((prev) => (prev + 1) % BRIDGE_CHAINS.length);
      }
    }, 1000);
    return () => clearInterval(chainTimer);
  }, [isMainnet]);

  // Smooth carousel auto-switch between Morpho & Bridge banners (every 6 seconds, paused while hidden)
  useEffect(() => {
    const slideTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (bannerRef.current && bannerRef.current.offsetParent === null) return;
      setSlide((prev) => (prev === 0 ? 1 : 0));
    }, 6000);
    return () => clearInterval(slideTimer);
  }, []);

  const currentChain = BRIDGE_CHAINS[chainIndex];
  const currentLogo = SWAP_LOGOS[logoIndex];
  const currentVaultAsset = VAULT_LOGOS[logoIndex % VAULT_LOGOS.length];

  return (
    <div ref={bannerRef} className={cn("w-full", flush ? "px-0 py-0" : "px-4 sm:px-6 md:px-8 pt-2 pb-1", className)}>
      <div className="relative w-full">
        {/* Fixed height container to guarantee ZERO layout shift across slides */}
        <div className="relative h-[88px] sm:h-[112px] w-full overflow-hidden rounded-[20px] sm:rounded-[24px]">
          <AnimatePresence mode="wait">
            {slide === 0 ? (
              /* SLIDE 1: MORPHO VAULT BANNER */
              <motion.div
                key="slide-morpho"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.3, ease: "easeOut" }}
                className="w-full h-full"
              >
                <Link
                  prefetch={false}
                  onClick={(e) => {
                    if (!signedIn) {
                      e.preventDefault();
                      gate(() => {});
                    }
                  }}
                  href="/vaults"
                  className="group relative flex items-center justify-between gap-3 sm:gap-4 h-full p-3 sm:p-4 rounded-[20px] sm:rounded-[24px] bg-card border border-border/80 dark:border-white/10 transition-all hover:bg-muted/30 active:scale-[0.99] cursor-pointer select-none overflow-hidden"
                  title="Discover Morpho Vault on Fazer"
                >
                  {/* Left: Content (Top headline + Bottom pinned action link) */}
                  <div className="flex-1 min-w-0 pr-1 flex flex-col justify-between h-full py-0.5">
                    <h3 className="text-[13.5px] sm:text-[15px] xl:text-[14.5px] font-bold tracking-tight text-foreground leading-tight sm:leading-snug line-clamp-2">
                      Discover Morpho Vault on Fazer
                    </h3>

                    <div className="inline-flex items-center gap-1 text-[12.5px] sm:text-[13px] font-bold text-foreground group-hover:text-foreground/80 transition-colors">
                      <span>Explore Now</span>
                      <ArrowRight className="size-3.5 transition-transform duration-200 group-hover:translate-x-1 text-foreground" />
                    </div>
                  </div>

                  {/* Right: Live deposit pair - rotating asset logo into the official Morpho butterfly */}
                  <div className="w-[74px] sm:w-[88px] h-[64px] sm:h-[84px] shrink-0 flex flex-col items-center justify-center select-none">
                    <div className="flex items-center justify-center gap-1 sm:gap-2">
                      <div className="size-[28px] sm:size-[36px] shrink-0 relative rounded-full overflow-hidden shadow-xs">
                        <AnimatePresence mode="wait">
                          <motion.div
                            key={currentVaultAsset.name}
                            initial={{ opacity: 0, scale: 0.8, y: 2 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.8, y: -2 }}
                            transition={{ duration: 0.2, ease: "easeOut" }}
                            className="size-full relative"
                          >
                            <Image
                              src={currentVaultAsset.icon}
                              alt={currentVaultAsset.name}
                              width={38}
                              height={38}
                              className="size-full object-contain"
                              unoptimized
                            />
                          </motion.div>
                        </AnimatePresence>
                      </div>

                      <ArrowRight className="size-3 sm:size-3.5 text-muted-foreground stroke-[2.2] shrink-0" />

                      <div className="size-[28px] sm:size-[36px] shrink-0 relative rounded-full overflow-hidden shadow-xs">
                        <Image
                          src="/brand/tokens/morpho.svg"
                          alt="Morpho"
                          width={38}
                          height={38}
                          className="size-full object-contain"
                          unoptimized
                        />
                      </div>
                    </div>

                    <div className="mt-1 sm:mt-2 text-[10px] sm:text-[11px] font-semibold text-muted-foreground tracking-tight text-center truncate max-w-full">
                      {currentVaultAsset.name}
                    </div>
                  </div>
                </Link>
              </motion.div>
            ) : isMainnet ? (
              /* SLIDE 2: SWAP LIVE UI BANNER (Base mainnet) */
              <motion.div
                key="slide-swap"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.3, ease: "easeOut" }}
                className="w-full h-full"
              >
                <Link
                  prefetch={false}
                  onClick={(e) => {
                    if (!signedIn) {
                      e.preventDefault();
                      gate(() => {});
                    }
                  }}
                  href="/swap"
                  className="group relative flex items-center justify-between gap-3 sm:gap-4 h-full p-3 sm:p-4 rounded-[20px] sm:rounded-[24px] bg-card border border-border/80 dark:border-white/10 transition-all hover:bg-muted/30 active:scale-[0.99] cursor-pointer select-none overflow-hidden"
                  title="Swap USDC & Tokenized Stocks on Base"
                >
                  <div className="flex-1 min-w-0 pr-1 flex flex-col justify-between h-full py-0.5">
                    <h3 className="text-[13px] sm:text-[14.5px] xl:text-[13.5px] font-bold tracking-tight text-foreground leading-tight sm:leading-snug line-clamp-2">
                      Swap USDC & Tokenized Stocks on Base
                    </h3>

                    <div className="inline-flex items-center gap-1 text-[12.5px] sm:text-[13px] font-bold text-foreground group-hover:text-foreground/80 transition-colors">
                      <span>Swap Now</span>
                      <ArrowRight className="size-3.5 transition-transform duration-200 group-hover:translate-x-1 text-foreground" />
                    </div>
                  </div>

                  <div className="w-[74px] sm:w-[88px] h-[64px] sm:h-[84px] shrink-0 flex flex-col items-center justify-center select-none">
                    <div className="flex items-center justify-center gap-1 sm:gap-2">
                      <div className="size-[28px] sm:size-[36px] shrink-0 relative rounded-full overflow-hidden shadow-xs">
                        <Image
                          src={getInlineTokenIcon("USDC")}
                          alt="USDC"
                          width={38}
                          height={38}
                          className="size-full object-contain"
                          unoptimized
                        />
                      </div>

                      <ArrowRight className="size-3 sm:size-3.5 text-muted-foreground stroke-[2.2] shrink-0" />

                      <div className="size-[28px] sm:size-[36px] shrink-0 relative rounded-full overflow-hidden shadow-xs">
                        <AnimatePresence mode="wait">
                          <motion.div
                            key={currentLogo.name}
                            initial={{ opacity: 0, scale: 0.8, y: 2 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.8, y: -2 }}
                            transition={{ duration: 0.2, ease: "easeOut" }}
                            className="size-full relative"
                          >
                            <Image
                              src={currentLogo.icon}
                              alt={currentLogo.name}
                              width={38}
                              height={38}
                              className="size-full object-contain"
                              unoptimized
                            />
                          </motion.div>
                        </AnimatePresence>
                      </div>
                    </div>

                    <div className="mt-1 sm:mt-2 text-[10px] sm:text-[11px] font-semibold text-muted-foreground tracking-tight text-center truncate max-w-full">
                      {currentLogo.name}
                    </div>
                  </div>
                </Link>
              </motion.div>
            ) : (
              /* SLIDE 2: CCTP BRIDGE LIVE UI BANNER */
              <motion.div
                key="slide-bridge"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.3, ease: "easeOut" }}
                className="w-full h-full"
              >
                <Link
                  prefetch={false}
                  onClick={(e) => {
                    if (!signedIn) {
                      e.preventDefault();
                      gate(() => {});
                    }
                  }}
                  href="/bridge"
                  className="group relative flex items-center justify-between gap-3 sm:gap-4 h-full p-3 sm:p-4 rounded-[20px] sm:rounded-[24px] bg-card border border-border/80 dark:border-white/10 transition-all hover:bg-muted/30 active:scale-[0.99] cursor-pointer select-none overflow-hidden"
                  title="Bridge USDC 1:1 on Fazer with Zero Gas Fees on Arc"
                >
                  {/* Left: Content (Top headline + Bottom pinned action link) */}
                  <div className="flex-1 min-w-0 pr-1 flex flex-col justify-between h-full py-0.5">
                    <h3 className="text-[13px] sm:text-[14.5px] xl:text-[13.5px] font-bold tracking-tight text-foreground leading-tight sm:leading-snug line-clamp-2">
                      Bridge USDC 1:1 on Fazer with Zero Gas Fees on Arc
                    </h3>

                    <div className="inline-flex items-center gap-1 text-[12.5px] sm:text-[13px] font-bold text-foreground group-hover:text-foreground/80 transition-colors">
                      <span>Bridge Now</span>
                      <ArrowRight className="size-3.5 transition-transform duration-200 group-hover:translate-x-1 text-foreground" />
                    </div>
                  </div>

                  {/* Right: Direct Live UI Widget (Pure full logos without extra outer border edge) */}
                  <div className="w-[74px] sm:w-[88px] h-[64px] sm:h-[84px] shrink-0 flex flex-col items-center justify-center select-none">
                    <div className="flex items-center justify-center gap-1 sm:gap-2">
                      {/* Fixed USDC Logo - Pure full logo, no outer edge/border */}
                      <div className="size-[28px] sm:size-[36px] shrink-0 relative rounded-full overflow-hidden shadow-xs">
                        <Image
                          src="/brand/usdc-token.svg"
                          alt="USDC"
                          width={38}
                          height={38}
                          className="size-full object-contain"
                          unoptimized
                        />
                      </div>

                      {/* Bridge Arrow Indicator */}
                      <ArrowRight className="size-3 sm:size-3.5 text-muted-foreground stroke-[2.2] shrink-0" />

                      {/* Animated 1s Rotating Chain Logo - Pure full logo, no outer edge/border */}
                      <div className="size-[28px] sm:size-[36px] shrink-0 relative rounded-full overflow-hidden shadow-xs">
                        <AnimatePresence mode="wait">
                          <motion.div
                            key={currentChain.name}
                            initial={{ opacity: 0, scale: 0.8, y: 2 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.8, y: -2 }}
                            transition={{ duration: 0.2, ease: "easeOut" }}
                            className="size-full relative"
                          >
                            <Image
                              src={currentChain.icon}
                              alt={currentChain.name}
                              width={38}
                              height={38}
                              className="size-full object-contain"
                              unoptimized
                            />
                          </motion.div>
                        </AnimatePresence>
                      </div>
                    </div>

                    {/* Active Network Label */}
                    <div className="mt-1 sm:mt-2 text-[10px] sm:text-[11px] font-semibold text-muted-foreground tracking-tight text-center truncate max-w-full">
                      {currentChain.name}
                    </div>
                  </div>
                </Link>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Carousel Pagination Dots */}
        <div className="flex items-center justify-center gap-1.5 pt-1.5">
          <button
            type="button"
            onClick={() => setSlide(0)}
            aria-label="Slide 1: Morpho Vault"
            className={cn(
              "h-1 rounded-full transition-all duration-300 cursor-pointer",
              slide === 0
                ? "w-4 bg-foreground dark:bg-white"
                : "w-1.5 bg-muted-foreground/30 hover:bg-muted-foreground/60"
            )}
          />
          <button
            type="button"
            onClick={() => setSlide(1)}
            aria-label={isMainnet ? "Slide 2: Swap" : "Slide 2: CCTP Bridge"}
            className={cn(
              "h-1 rounded-full transition-all duration-300 cursor-pointer",
              slide === 1
                ? "w-4 bg-foreground dark:bg-white"
                : "w-1.5 bg-muted-foreground/30 hover:bg-muted-foreground/60"
            )}
          />
        </div>
      </div>
    </div>
  );
}
