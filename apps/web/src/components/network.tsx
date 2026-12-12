import Image from "next/image";
import { cn } from "@/lib/utils";

/**
 * Arc's network icon, the official file from Circle's Arc logo kit. Arc's guidelines reserve this
 * navy circle for references to the Arc network, and the file is shown as provided, never recolored.
 */
export function ArcNetworkIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <Image
      src="/brand/arc-network.svg"
      alt=""
      width={size}
      height={size}
      unoptimized
      className={cn("shrink-0 rounded-full dark:ring-1 dark:ring-white/15", className)}
    />
  );
}

/** The network chip: Arc's icon and the network's name. */
export function NetworkChip({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full bg-muted py-1 pr-3 pl-1 text-xs font-medium text-foreground/80",
        className,
      )}
    >
      <ArcNetworkIcon size={18} />
      Arc testnet
    </span>
  );
}
