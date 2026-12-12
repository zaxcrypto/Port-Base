"use client";

import { useEffect, useState } from "react";

/**
 * "On this page" anchor list. A single IntersectionObserver (event-driven, no
 * polling) tracks which section heading is in view and marks the matching link.
 */
export function LegalToc({ items }: { items: readonly { id: string; label: string }[] }) {
  const [activeId, setActiveId] = useState<string | null>(items[0]?.id ?? null);

  useEffect(() => {
    const headings = items
      .map((item) => document.getElementById(item.id))
      .filter((el): el is HTMLElement => el !== null);
    if (headings.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActiveId(entry.target.id);
        }
      },
      // A heading counts as "current" once it enters the top band of the viewport.
      { rootMargin: "0px 0px -70% 0px", threshold: 0 },
    );
    for (const heading of headings) observer.observe(heading);
    return () => observer.disconnect();
  }, [items]);

  return (
    <nav aria-label="On this page" className="text-[13.5px]">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">On this page</p>
      <ul className="mt-3 space-y-2 border-l border-border">
        {items.map((item) => {
          const active = item.id === activeId;
          return (
            <li key={item.id}>
              <a
                href={`#${item.id}`}
                aria-current={active ? "location" : undefined}
                className={`-ml-px block border-l py-0.5 pl-4 transition-colors ${
                  active
                    ? "border-foreground font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {item.label}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
