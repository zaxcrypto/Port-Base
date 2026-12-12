"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

interface CompactPaginationProps {
  /** Current 1-based page. */
  page: number;
  /** Total pages when the count is known, omit for cursor/"hasMore" feeds. */
  totalPages?: number;
  /** Whether a next page exists (cursor feeds where totalPages is unknown). */
  hasNext?: boolean;
  /** In-flight page fetch, locks the control so a double-tap can't queue two fetches. */
  loading?: boolean;
  onChange: (page: number) => void;
  className?: string;
}

const buttonClass = (disabled: boolean) =>
  cn(
    "size-9 inline-flex items-center justify-center rounded-full border transition-all select-none",
    disabled
      ? "opacity-35 cursor-not-allowed border-border/40 text-muted-foreground bg-transparent"
      : "border-border/70 text-foreground bg-slate-50 dark:bg-secondary/60 hover:bg-muted/70 hover:border-border active:scale-95 cursor-pointer shadow-2xs",
  );

/** Pure state for the `< N >` bar, testable without a DOM. */
export function paginationState({
  page,
  totalPages,
  hasNext,
  loading,
}: Pick<CompactPaginationProps, "page" | "totalPages" | "hasNext" | "loading">) {
  const knownLast = totalPages !== undefined;
  const canPrev = page > 1;
  const canNext = knownLast ? page < (totalPages ?? 0) : !!hasNext;
  const visible = knownLast ? (totalPages ?? 0) > 1 : canPrev || canNext;
  return { canPrev: canPrev && !loading, canNext: canNext && !loading, visible };
}

/**
 * The one pagination bar: `<  1  >`. Never lists page numbers, so it can't overflow the
 * viewport at any page count or mobile width. Hidden entirely when a second page can't exist.
 */
export function CompactPagination({ page, totalPages, hasNext, loading, onChange, className }: CompactPaginationProps) {
  const knownLast = totalPages !== undefined;
  const state = paginationState({ page, totalPages, hasNext, loading });
  if (!state.visible) return null;

  const go = (next: number) => {
    if (loading) return;
    if (next === page || next < 1 || (knownLast && next > (totalPages ?? 0))) return;
    onChange(next);
  };

  return (
    <nav
      aria-label="Pagination"
      className={cn("flex w-full max-w-full items-center justify-center gap-3 select-none", className)}
    >
      <button
        type="button"
        aria-label="Previous page"
        disabled={!state.canPrev}
        onClick={() => go(page - 1)}
        className={buttonClass(!state.canPrev)}
      >
        <ChevronLeft className="size-4 stroke-[2.4]" aria-hidden="true" />
      </button>
      <span
        aria-current="page"
        className="min-w-9 h-9 px-2 inline-flex items-center justify-center rounded-full bg-theme-btn text-white text-[13px] font-bold fazer-num shadow-2xs"
      >
        {page}
      </span>
      <button
        type="button"
        aria-label="Next page"
        disabled={!state.canNext}
        onClick={() => go(page + 1)}
        className={buttonClass(!state.canNext)}
      >
        <ChevronRight className="size-4 stroke-[2.4]" aria-hidden="true" />
      </button>
    </nav>
  );
}
