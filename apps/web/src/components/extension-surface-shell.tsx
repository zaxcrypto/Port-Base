"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { RequireSession } from "@/components/session";
import { surfaceFromLocation, useExtensionSurface } from "@/lib/extension-surface";

/**
 * Wraps a full-page route so it can never strand the extension inside the mobile web chrome: when
 * the frame's surface is active (the `?surface=` param the panel's links propagate, or the
 * tab-scoped sessionStorage guard `/panel` arms), the page renders bare - one clean full-height
 * column, no rail, no floating bottom navigation, no promo aside - exactly how it should look
 * inside the popup, the floating window and the side panel. Everywhere else the route keeps the
 * standard AppShell, so the mobile and desktop web are untouched.
 */
export function SurfaceAwareShell({ children, protect = false }: { children: ReactNode; protect?: boolean }) {
  const searchParams = useSearchParams();
  const paramSurface = surfaceFromLocation(`?${searchParams.toString()}`);
  const guardSurface = useExtensionSurface();
  const surface = paramSurface ?? guardSurface;

  const content = protect ? <RequireSession>{children}</RequireSession> : children;

  if (!surface) return <AppShell protect={protect}>{children}</AppShell>;

  return (
    <div className="panel-no-scrollbars mx-auto flex h-dvh w-full justify-center overflow-hidden">
      <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden pb-0">{content}</main>
    </div>
  );
}
