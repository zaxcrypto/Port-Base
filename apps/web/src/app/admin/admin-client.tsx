"use client";

import { ArrowLeftRight, History, KeyRound, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { AdminAccessClient } from "./admin-access-client";
import { AdminBridgeClient } from "./admin-bridge-client";
import { AdminHistoryClient } from "./admin-history-client";

type AdminTabId = "access" | "bridge" | "history";

const ADMIN_TABS: { id: AdminTabId; label: string; icon: LucideIcon }[] = [
  { id: "access", label: "Access & Network", icon: KeyRound },
  { id: "bridge", label: "Bridge & Chains", icon: ArrowLeftRight },
  { id: "history", label: "History", icon: History },
];

/**
 * The /admin shell: a left sidebar on desktop, top pill tabs on phones. Each tab's data loads
 * only when the tab is first opened - the components mount on first visit and stay mounted
 * (hidden) afterwards, so draft inputs survive tab switches and no tab ever refetches unless
 * its own Refresh asks it to. Opening /admin therefore fires exactly one query: Access & Network.
 */
export function AdminClient() {
  const [activeTab, setActiveTab] = useState<AdminTabId>("access");
  const [visited, setVisited] = useState<ReadonlySet<AdminTabId>>(() => new Set(["access"]));

  function selectTab(id: AdminTabId) {
    setActiveTab(id);
    setVisited((prev) => (prev.has(id) ? prev : new Set([...prev, id])));
  }

  return (
    <div className="xl:flex xl:items-start xl:gap-6">
      {/* Desktop left sidebar: the same quiet card-active idiom as the main navigation rail. */}
      <nav aria-label="Admin sections" className="hidden xl:block w-[212px] shrink-0 sticky top-4">
        <ul className="space-y-1">
          {ADMIN_TABS.map(({ id, label, icon: Icon }) => {
            const current = activeTab === id;
            return (
              <li key={id}>
                <button
                  type="button"
                  onClick={() => selectTab(id)}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "relative flex w-full items-center gap-3 rounded-full px-4 py-3 text-[15px] text-muted-foreground transition-colors duration-200 hover:text-foreground cursor-pointer select-none",
                    current && "bg-card font-semibold text-foreground shadow-[0_0_0_1px_var(--border),var(--shadow-soft)]",
                  )}
                >
                  <Icon className="size-5 shrink-0" strokeWidth={current ? 2.2 : 1.8} aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Mobile top pill tabs: horizontally scrollable, pure white active pill on porcelain. */}
      <nav aria-label="Admin sections" className="xl:hidden mb-5 -mx-1 px-1 overflow-x-auto no-scrollbar">
        <ul className="flex items-center gap-2 min-w-max">
          {ADMIN_TABS.map(({ id, label, icon: Icon }) => {
            const current = activeTab === id;
            return (
              <li key={id}>
                <button
                  type="button"
                  onClick={() => selectTab(id)}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold transition-all cursor-pointer select-none whitespace-nowrap",
                    current
                      ? "bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)]"
                      : "text-muted-foreground border border-transparent hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" strokeWidth={current ? 2.2 : 1.8} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="flex-1 min-w-0">
        {visited.has("access") ? (
          <div className={cn(activeTab !== "access" && "hidden")}>
            <AdminAccessClient />
          </div>
        ) : null}
        {visited.has("bridge") ? (
          <div className={cn(activeTab !== "bridge" && "hidden")}>
            <AdminBridgeClient />
          </div>
        ) : null}
        {visited.has("history") ? (
          <div className={cn(activeTab !== "history" && "hidden")}>
            <AdminHistoryClient />
          </div>
        ) : null}
      </div>
    </div>
  );
}
