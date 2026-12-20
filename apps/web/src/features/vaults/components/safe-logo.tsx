"use client";

import Image from "next/image";
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { swapAssetIcon } from "@/lib/notification-swap";
import { getInlineTokenIcon } from "@/lib/token-icons";
import { getTokenLogo } from "@/lib/token-registry";

interface SafeLogoProps {
  src?: string;
  symbol: string;
  size?: number;
}

export function SafeLogo({ src, symbol, size = 20 }: SafeLogoProps) {
  const resolvedSrc = src || getTokenLogo(symbol);
  const [failed, setFailed] = useState(false);
  const [prevSrc, setPrevSrc] = useState(resolvedSrc);
  if (resolvedSrc !== prevSrc) {
    setPrevSrc(resolvedSrc);
    if (failed) setFailed(false);
  }

  if (!resolvedSrc || failed) {
    return (
      <span className="size-full flex items-center justify-center bg-muted text-muted-foreground text-[8px] font-bold leading-none select-none">
        {symbol.slice(0, 2).toUpperCase()}
      </span>
    );
  }

  return (
    <Image
      src={resolvedSrc}
      alt={symbol}
      width={size}
      height={size}
      unoptimized
      onError={() => setFailed(true)}
      className="size-full object-cover"
    />
  );
}

type VaultProcessingDirection = "into-protocol" | "out-of-protocol";

interface ProcessingLogo {
  symbol: string;
  src: string;
}

interface VaultProcessingStateProps {
  assetSymbol: string;
  assetIcon?: string;
  direction?: VaultProcessingDirection;
  title: string;
  description: string;
  stepLabel?: string;
}

function ProcessingSide({ logo }: { logo: ProcessingLogo }) {
  return (
    <div className="flex min-w-0 flex-col items-center">
      <span aria-hidden="true" className="block size-[46px] overflow-hidden rounded-full">
        <SafeLogo src={logo.src} symbol={logo.symbol} size={46} />
      </span>
      <span className="mt-2 max-w-full truncate text-[14px] font-bold leading-tight text-foreground">
        {logo.symbol}
      </span>
    </div>
  );
}

/**
 * Shared live-transaction visual for every vault action. It mirrors the swap processing
 * language - the moving asset on the left, the destination on the right and a small
 * theme shuttle crossing the neutral track - while keeping logos direct and unboxed.
 * The shuttle itself is CSS-driven in globals.css, so processing adds no timer or polling.
 */
export function VaultProcessingState({
  assetSymbol,
  assetIcon,
  direction = "into-protocol",
  title,
  description,
  stepLabel,
}: VaultProcessingStateProps) {
  const canonicalAssetIcon = swapAssetIcon(assetSymbol) ?? assetIcon;
  const assetLogo: ProcessingLogo = {
    symbol: assetSymbol,
    src: getInlineTokenIcon(assetSymbol, canonicalAssetIcon),
  };
  const morphoLogo: ProcessingLogo = {
    symbol: "Morpho",
    src: getTokenLogo("MORPHO"),
  };
  const fromLogo = direction === "out-of-protocol" ? morphoLogo : assetLogo;
  const toLogo = direction === "out-of-protocol" ? assetLogo : morphoLogo;

  return (
    <div className="flex min-h-full flex-col" role="status" aria-live="polite" data-testid="vault-processing-state">
      <div className="py-7 text-center">
      <div className="mx-auto w-full max-w-[320px] rounded-[24px] border border-border/70 bg-muted/45 px-4 py-5 dark:bg-white/[0.04]">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
          <ProcessingSide logo={fromLogo} />
          <div className="flex flex-col items-center justify-center">
            <div className="relative h-1.5 w-14 overflow-hidden rounded-full bg-border/80 sm:w-16">
              <div className="vault-processing-shuttle h-full w-6 rounded-full bg-theme-btn" />
            </div>
            <ArrowRight className="mt-1.5 size-3.5 text-muted-foreground" aria-hidden="true" />
          </div>
          <ProcessingSide logo={toLogo} />
        </div>
      </div>

      <h3 className="mt-6 text-[16px] font-bold tracking-tight text-foreground">{title}</h3>
      <p className="mx-auto mt-1.5 max-w-[310px] text-xs leading-relaxed text-muted-foreground">
        {description}
      </p>
      {stepLabel ? (
        <p className="mt-4 text-[11px] font-medium text-muted-foreground">{stepLabel}</p>
      ) : null}
      </div>
      <p className="mt-auto pb-[max(4px,env(safe-area-inset-bottom))] text-center text-[11px] font-medium text-muted-foreground">
        Do not close
      </p>
    </div>
  );
}
