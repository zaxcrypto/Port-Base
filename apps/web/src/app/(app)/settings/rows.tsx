"use client";

import { ChevronDown, type LucideIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { cn } from "@/lib/utils";

/** A titled group of rows, like an iOS settings section. */
export function Group({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="px-6 pb-2 text-[13px] font-medium text-muted-foreground">
        {title}
      </h2>
      <ul className="surface fazer-divide overflow-hidden rounded-[24px]">{children}</ul>
    </section>
  );
}

/** One setting: an icon, a label and hint, an optional control at the end, and room below for more. */
export function Row({
  icon,
  label,
  hint,
  id,
  end,
  stackEnd = false,
  plainIcon = false,
  expandable = false,
  expanded: controlledExpanded,
  defaultExpanded = false,
  onExpandChange,
  children,
}: {
  icon?: React.ReactNode;
  label: React.ReactNode;
  hint?: React.ReactNode;
  /** Names the row, for a control at its end to point at. */
  id?: string;
  end?: React.ReactNode;
  /** On phones, put the end control under the text instead of beside it (for fields that need room). */
  stackEnd?: boolean;
  /** When true, renders icon directly without the bg-muted container */
  plainIcon?: boolean;
  /** When true, hint and extra content are collapsed by default and expand on click */
  expandable?: boolean;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandChange?: (expanded: boolean) => void;
  children?: React.ReactNode;
}) {
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const isExpanded = controlledExpanded !== undefined ? controlledExpanded : internalExpanded;

  function toggleExpand() {
    if (!expandable) return;
    const next = !isExpanded;
    if (controlledExpanded === undefined) {
      setInternalExpanded(next);
    }
    onExpandChange?.(next);
  }

  return (
    <li className="px-4 py-3.5 sm:px-6 transition-colors">
      <div
        className={cn(
          "flex items-center gap-3 sm:gap-4",
          expandable && "cursor-pointer select-none group",
          stackEnd && !expandable && "flex-wrap gap-x-4 gap-y-3",
        )}
        onClick={expandable ? toggleExpand : undefined}
      >
        {icon ? (
          plainIcon ? (
            <span aria-hidden="true" className="size-9 shrink-0 flex items-center justify-center">
              {icon}
            </span>
          ) : (
            <span
              aria-hidden="true"
              className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-muted text-foreground transition-colors group-hover:bg-muted/80"
            >
              {icon}
            </span>
          )
        ) : null}
        <div className="min-w-0 flex-1">
          <p id={id} className="scroll-mt-24 text-[14.5px] sm:text-[15.5px] font-semibold tracking-[-0.01em] leading-snug">
            <span>{label}</span>
            {expandable ? (
              <ChevronDown
                className={cn(
                  "inline-block size-3.5 ml-1 align-middle text-muted-foreground transition-transform duration-200",
                  isExpanded && "rotate-180 text-foreground",
                )}
                aria-hidden="true"
              />
            ) : null}
          </p>
          {!expandable && hint ? (
            <p className="mt-0.5 text-sm text-pretty break-words text-muted-foreground">{hint}</p>
          ) : null}
        </div>
        {end ? (
          <div
            className={stackEnd && !expandable ? "w-full shrink-0 pl-13 sm:w-auto sm:pl-0" : "shrink-0"}
            onClick={(e) => {
              // Interactive controls in end handle their own clicks
              e.stopPropagation();
            }}
          >
            {end}
          </div>
        ) : null}
      </div>

      {expandable ? (
        <AnimatePresence initial={false}>
          {isExpanded ? (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="overflow-hidden"
            >
              {hint ? (
                <div className="mt-2.5 text-sm leading-relaxed text-muted-foreground pl-12 sm:pl-13">
                  {hint}
                </div>
              ) : null}
              {children}
            </motion.div>
          ) : null}
        </AnimatePresence>
      ) : (
        children
      )}
    </li>
  );
}

export function Value({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full bg-muted px-3 py-1.5 text-sm font-semibold fazer-num">{children}</span>;
}

export function RowIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className="size-[18px]" strokeWidth={2} />;
}
