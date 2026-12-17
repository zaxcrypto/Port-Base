"use client";

import Image from "next/image";
import { useState } from "react";
import { cn } from "@/lib/utils";

/** Hostnames allowed through Next's image optimizer (must stay in sync with next.config.ts). */
const OPTIMIZED_AVATAR_HOSTS = new Set([
  "pbs.twimg.com",
  "avatars.githubusercontent.com",
  "cdn.discordapp.com",
  "lh3.googleusercontent.com",
  "imagedelivery.net",
]);

/**
 * Social profile avatar shared by Claim and Send: X `_normal` thumbs are upscaled to `_200x200`
 * for retina, allowlisted hosts go through `/_next/image` (same-origin, so tracker blockers
 * can't strip third-party pbs.twimg.com loads), other HTTPS hosts fall back to a plain
 * no-referrer <img>, and any failure degrades to the initials monogram.
 */
export function SocialAvatar({
  src,
  fallbackText,
  size = 44,
  className,
}: {
  src?: string | null;
  fallbackText: string;
  size?: number;
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const upgradedSrc =
    typeof src === "string" && src.includes("pbs.twimg.com")
      ? src.replace(/_normal\.(jpg|jpeg|png|webp)$/i, "_200x200.$1")
      : src;
  const initials = fallbackText.replace(/^@/, "").slice(0, 2).toUpperCase();

  if (!upgradedSrc || failedSrc === upgradedSrc) {
    return (
      <span
        className={cn(
          "size-full bg-muted text-muted-foreground font-semibold text-sm flex items-center justify-center rounded-full select-none",
          className,
        )}
        aria-hidden="true"
      >
        {initials || "?"}
      </span>
    );
  }

  let hostname = "";
  try {
    hostname = new URL(upgradedSrc).hostname;
  } catch {
    hostname = "";
  }

  if (OPTIMIZED_AVATAR_HOSTS.has(hostname)) {
    return (
      <Image
        src={upgradedSrc}
        alt=""
        width={size}
        height={size}
        className={cn("size-full rounded-full object-cover", className)}
        onError={() => setFailedSrc(upgradedSrc)}
      />
    );
  }

  if (hostname && upgradedSrc.startsWith("https://")) {
    return (
      // Non-allowlisted hosts bypass the optimizer; they still get no-referrer + initials fallback.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={upgradedSrc}
        alt=""
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        className={cn("size-full rounded-full object-cover", className)}
        onError={() => setFailedSrc(upgradedSrc)}
      />
    );
  }

  return (
    <span
      className={cn(
        "size-full bg-muted text-muted-foreground font-semibold text-sm flex items-center justify-center rounded-full select-none",
        className,
      )}
      aria-hidden="true"
    >
      {initials || "?"}
    </span>
  );
}
