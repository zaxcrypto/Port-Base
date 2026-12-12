"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * WizardFooter: the canonical bottom action bar for every Fazer_Wizard sheet.
 * Renders as the LAST child of the sheet, outside the scrolling step body, so
 * the primary action (Next / Review / Confirm / Done) stays pinned to the
 * bottom of the sheet with a comfortable safe-area inset instead of floating
 * under short content.
 *
 * Layout rule: the sheet is `flex flex-col`, the step body is
 * `flex-1 min-h-0 overflow-y-auto`, and `WizardFooter` is `shrink-0`.
 */
export function WizardFooter({
  children,
  hairline = false,
  className,
}: {
  children: ReactNode;
  /** Hairline top border - use only on sheets that already separate with hairlines. */
  hairline?: boolean;
  className?: string;
}) {
  return (
    <div
      data-wizard-footer
      className={cn(
        "shrink-0 px-5 sm:px-6 pt-3 pb-[max(20px,env(safe-area-inset-bottom))] flex flex-col items-center justify-center",
        hairline && "border-t border-border/40",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * WizardBody: the scrolling step body above `WizardFooter`. Children stack
 * vertically; long content scrolls while the footer stays put.
 */
export function WizardBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex-1 min-h-0 overflow-y-auto overscroll-contain thin-scrollbar", className)}>
      {children}
    </div>
  );
}
