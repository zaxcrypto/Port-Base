import { cn } from "@/lib/utils";

/** Farcaster's arch, for "Sign in with Farcaster" and recipients on Farcaster. */
export function FarcasterLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cn("size-4 fill-current", className)}>
      <path d="M5.25 3.5h13.5v2.2h-1.5v14.8h-3v-6.2a2.25 2.25 0 0 0-4.5 0v6.2h-3V5.7h-1.5z" />
    </svg>
  );
}
