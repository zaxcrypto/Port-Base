import Image from "next/image";
import { cn } from "@/lib/utils";

/** Circle's brand rules set a minimum height for the USDC token logo. */
const MIN_SIZE = 32;

/**
 * The USDC token logo, the official file from Circle's USDC logo kit, shown as provided. Pass a label
 * when the coin stands alone; next to the word "USDC" it is decorative.
 */
export function UsdcCoin({ size = MIN_SIZE, label, className }: { size?: number; label?: string; className?: string }) {
  const px = size;
  return (
    <Image
      src="/brand/usdc-token.svg"
      alt={label ?? ""}
      width={px}
      height={px}
      unoptimized
      className={cn("shrink-0", className)}
    />
  );
}
