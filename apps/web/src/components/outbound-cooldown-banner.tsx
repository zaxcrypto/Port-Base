"use client";

import { Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { useSession } from "@/components/session";
import { cn } from "@/lib/utils";

function formatRemaining(untilMs: number, nowMs: number): string {
  const totalMinutes = Math.max(1, Math.ceil((untilMs - nowMs) / 60_000));
  if (totalMinutes < 60) {
    return `${totalMinutes} ${totalMinutes === 1 ? "minute" : "minutes"}`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/**
 * Reads the authenticated user's 24-hour Payment PIN reset outbound cooldown from the canonical
 * session. Updates every 30s while active so banners and button states clear automatically once
 * the window expires.
 */
export function useOutboundCooldown(): {
  active: boolean;
  until: Date | null;
  remaining: string | null;
} {
  const { session } = useSession();
  const raw = session.status === "signed-in" ? (session.security.outboundCooldownUntil ?? null) : null;
  const [nowMs, setNowMs] = useState(() => Date.now());

  const untilMs = raw ? Date.parse(raw) : NaN;
  const active = Number.isFinite(untilMs) && untilMs > nowMs;

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [active]);

  if (!active) return { active: false, until: null, remaining: null };
  return {
    active: true,
    until: new Date(untilMs),
    remaining: formatRemaining(untilMs, nowMs),
  };
}

/**
 * Subtle security cooldown banner displayed on Tier 2 outbound flows (Send, External Bridge)
 * during the 24-hour pause following a Payment PIN reset. Never shown for Tier 1 self-moves.
 */
export function OutboundCooldownBanner({ className }: { className?: string }) {
  const { active, remaining } = useOutboundCooldown();
  if (!active || !remaining) return null;

  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-left",
        className,
      )}
    >
      <Clock className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <div className="min-w-0 space-y-0.5">
        <p className="text-[13px] font-semibold leading-snug text-amber-900 dark:text-amber-200">
          Outbound transfers paused for {remaining}
        </p>
        <p className="text-[12px] leading-snug text-amber-800/85 dark:text-amber-300/85">
          Your Payment PIN was recently reset. Moving funds between your own wallets and claiming incoming payments remain available.
        </p>
      </div>
    </div>
  );
}
