"use client";

import { useNetworkMode } from "@/lib/network-mode-client";
import { cn } from "@/lib/utils";

/** Persistent environment marker shown whenever the user deliberately selected testnet. */
export function NetworkModeBadge({ inverted = false, className }: { inverted?: boolean; className?: string }) {
  const [mode] = useNetworkMode();
  if (mode !== "testnet") return null;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center text-[11px] font-medium leading-none tracking-[0.01em] select-none",
        inverted ? "text-white/55" : "text-muted-foreground/60",
        className,
      )}
    >
      Testnet
    </span>
  );
}
