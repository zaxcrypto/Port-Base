"use client";

import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useMinute } from "@/lib/use-minute";

/** When a reset completes, in the reader's own time: "Fri 8:30 PM". */
export function resetTime(resetAfter: string): string {
  return new Date(resetAfter).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** Says a password reset is under way, at the top of every page, with the way to stop it if it wasn't you. */
export function ResetNotice({ resetAfter }: { resetAfter: string }) {
  const now = useMinute();
  const ready = now !== null && Date.parse(resetAfter) <= now;
  return (
    <div role="status" className="flex items-start gap-3 bg-destructive/8 px-4 py-3 text-sm sm:px-6">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <p className="text-pretty">
        {ready
          ? "Your password reset is ready: set a new password in Settings."
          : `A password reset is under way. A new password can be set from ${resetTime(resetAfter)}.`}{" "}
        <Link href="/settings#password" className="font-semibold text-link underline-offset-4 hover:underline">
          {ready ? "Set it" : "Not you? Cancel it"}
        </Link>
      </p>
    </div>
  );
}
