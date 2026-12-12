"use client";

import Image from "next/image";
import { cn } from "@/lib/utils";
import { claimAssetIcon } from "./claim-assets";

/**
 * The circular logo for one asset: USDC, ETH, or a seeded tokenized stock icon.
 * An unknown symbol renders a NEUTRAL theme-token ticker circle - never the USDC
 * logo and never a recolored logo (same look as the AssetLogoStack empty state).
 */
export function AssetTokenIcon({ symbol, size = 28, className }: { symbol?: string | null; size?: number; className?: string }) {
  const token = (symbol ?? "USDC").trim().toUpperCase() || "USDC";
  const icon = claimAssetIcon(token);
  if (icon) {
    return (
      <Image
        src={icon}
        alt={token}
        width={size}
        height={size}
        className={cn("rounded-full object-contain shrink-0", className)}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className={cn("rounded-full bg-muted border border-border/80 font-bold text-foreground flex items-center justify-center shrink-0", className)}
      style={{ width: size, height: size, fontSize: Math.max(8, Math.round(size / 3.2)) }}
    >
      {token.slice(0, 4)}
    </span>
  );
}
