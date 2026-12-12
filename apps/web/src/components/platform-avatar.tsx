import type { Platform } from "@/lib/platforms";
import { cn } from "@/lib/utils";

const platformTitles: Record<string, string> = {
  x: "X account",
  telegram: "Telegram account",
  discord: "Discord account",
  farcaster: "Farcaster account",
  github: "GitHub account",
  google: "Google account",
  arc: "Arc (EVM Address)",
  solana: "Solana account",
};

/**
 * Official branded avatar for each supported platform:
 * Renders the pixel-perfect curved square SVG directly from public/brand:
 * - X: Authentic black curved square with white X mark
 * - Telegram: Authentic Telegram Blue (#2AABEE -> #229ED9) curved square with white paper plane
 * - Discord: Authentic Blurple (#5865F2) curved square with white Clyde mark
 * - Farcaster: Authentic purple (#855DCD) curved square with white monolith arch
 * - GitHub: Authentic dark (#181717) curved square with white Octocat mark
 * - Google: Authentic Google multicolored "G"
 * - Arc: Official Arc network curved square mark
 * - Solana: Official Solana gradient mark
 */
export function PlatformAvatar({
  platform,
  size = 40,
  className,
}: {
  platform: Platform | "google" | "arc" | "solana";
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={`/brand/${platform}.svg`}
      alt={platformTitles[platform] ?? `${platform} account`}
      width={size}
      height={size}
      className={cn("rounded-full shrink-0 shadow-xs select-none object-cover", className)}
      style={{ width: size, height: size }}
    />
  );
}
