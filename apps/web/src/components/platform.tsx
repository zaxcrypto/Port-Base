"use client";

import { DiscordLogo } from "@/components/discord-logo";
import { FarcasterLogo } from "@/components/farcaster-logo";
import { GitHubLogo } from "@/components/github-logo";
import { GoogleLogo } from "@/components/google-logo";
import { TelegramLogo } from "@/components/telegram-logo";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { XLogo } from "@/components/x-logo";
import { isPlatformTemporarilyDisabled, PLATFORM_NAMES, PLATFORMS, type Platform } from "@/lib/platforms";
import { cn } from "@/lib/utils";

const LOGOS: Record<Platform, (props: { className?: string }) => React.ReactNode> = {
  x: XLogo,
  farcaster: FarcasterLogo,
  github: GitHubLogo,
  discord: DiscordLogo,
  telegram: TelegramLogo,
  google: GoogleLogo,
};

/** A platform's logo, in the current text color. */
export function PlatformLogo({ platform, className }: { platform: Platform; className?: string }) {
  const Logo = LOGOS[platform];
  return <Logo className={className} />;
}

/** The colors of the small mark on a recipient's photo: X in the page's ink, and every other platform in its own color. */
export const PLATFORM_MARK: Record<Platform, string> = {
  x: "bg-foreground text-background",
  farcaster: "bg-[#6b52b8] text-white",
  github: "bg-[#1f2328] text-white",
  discord: "bg-[#5865f2] text-white",
  telegram: "bg-[#26a5e4] text-white",
  google: "bg-white text-foreground border border-border/60",
};

// On a phone, five names don't fit beside "To": the platforms not picked show only their logo.
const SEGMENT =
  "group h-8 gap-1.5 rounded-full px-3.5 text-[13px] font-semibold text-muted-foreground max-sm:px-2.5 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs max-sm:data-[state=on]:px-3";

/** Where the person being paid has their account: one of PLATFORMS. */
export function PlatformPicker({ value, onChange, className }: { value: Platform; onChange: (platform: Platform) => void; className?: string }) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      onValueChange={(next) => next && onChange(next as Platform)}
      aria-label="Their account is on"
      className={cn("rounded-full bg-muted p-1", className)}
    >
      {PLATFORMS.map((platform) => {
        const disabled = isPlatformTemporarilyDisabled(platform);
        return (
          <ToggleGroupItem
            key={platform}
            value={platform}
            disabled={disabled}
            className={cn(SEGMENT, disabled && "opacity-45 cursor-not-allowed pointer-events-none")}
          >
            <PlatformLogo platform={platform} className="size-3.5" />
            <span className="max-sm:sr-only max-sm:group-data-[state=on]:not-sr-only">{PLATFORM_NAMES[platform]}</span>
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}
