"use client";

import { ChevronDown, Globe, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState, type FormEvent } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { FazerOrbIcon } from "@/components/fazer-orb-icon";
import { Switch } from "@/components/ui/switch";
import { useOrbWebsites } from "@/lib/use-floating-button";
import { cn } from "@/lib/utils";
import { Row, RowIcon } from "./rows";

const BUILT_IN_SITES = [
  "X",
  "YouTube",
  "Twitch",
  "Kick",
  "Discord",
  "GitHub",
  "Farcaster",
  "Warpcast",
  "Gmail",
] as const;

/**
 * Canonical Fazer_Wizard bottom sheet for managing where the floating orb appears.
 * Runs directly inside the Side Panel Settings view instead of opening an external options tab.
 */
export function OrbWebsitesDrawer({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const { prefs, error, busy, addDomain, removeDomain, setAllSites, clearError } = useOrbWebsites(isOpen);
  const [domainInput, setDomainInput] = useState("");
  const [builtInOpen, setBuiltInOpen] = useState(false);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = domainInput.trim();
    if (!trimmed || busy) return;
    addDomain(trimmed);
    setDomainInput("");
  }

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[110]">
      <motion.div
        layout
        role="dialog"
        aria-modal="true"
        aria-label="Orb Websites"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
          layout: { duration: 0.28, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 flex max-h-[85dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[36px] border-t border-border bg-card shadow-2xl transform-gpu sm:max-h-[90dvh]"
      >
        <div className="mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-slate-300 dark:bg-slate-700" aria-hidden="true" />

        <div className="relative flex shrink-0 items-center justify-between border-b border-border/40 px-5 pt-3.5 pb-3 sm:px-6">
          <div className="size-8 shrink-0" aria-hidden="true" />
          <h2 className="text-center text-[17px] font-bold tracking-tight text-foreground sm:text-[18px]">
            Orb Websites
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-muted/60 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar px-5 pt-4 pb-6 space-y-5">
          <ul className="surface overflow-hidden rounded-[24px]">
            <Row
              icon={<FazerOrbIcon size="sm" />}
              plainIcon
              label="Orb on All Websites"
              end={
                <Switch
                  checked={prefs.allSites}
                  onCheckedChange={setAllSites}
                  disabled={busy}
                  aria-label="Orb on All Websites"
                />
              }
            />
          </ul>

          <section aria-labelledby="orb-custom-sites-title">
            <h3 id="orb-custom-sites-title" className="px-2 pb-2 text-[13px] font-medium text-muted-foreground">
              Custom Websites
            </h3>
            <div className="surface overflow-hidden rounded-[24px]">
              <form onSubmit={handleSubmit} className="flex items-center gap-2 p-3.5">
                <input
                  type="text"
                  value={domainInput}
                  onChange={(event) => {
                    setDomainInput(event.target.value);
                    if (error) clearError();
                  }}
                  placeholder="tradingview.com"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Website domain"
                  className="h-10 min-w-0 flex-1 rounded-full border border-border/80 bg-muted/60 px-4 text-[14px] text-foreground placeholder:text-muted-foreground/70 transition-colors hover:bg-muted/80 focus:bg-background focus:outline-none focus:ring-2 focus:ring-ring"
                />
                <button
                  type="submit"
                  disabled={busy || domainInput.trim().length === 0}
                  className="h-10 shrink-0 cursor-pointer rounded-full border border-black/10 bg-white px-5 text-[13.5px] font-semibold text-neutral-900 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] transition-all hover:bg-neutral-50 active:scale-95 disabled:cursor-not-allowed disabled:opacity-45 dark:border-white/15 dark:bg-[#12151c] dark:text-white dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27]"
                >
                  Add
                </button>
              </form>

              {error ? (
                <p role="alert" className="px-4 pb-3 text-[12.5px] font-medium text-destructive">
                  {error}
                </p>
              ) : null}

              {prefs.customDomains.length > 0 ? (
                <ul className="border-t fazer-hairline fazer-divide">
                  {prefs.customDomains.map((domain) => (
                    <li key={domain} className="flex items-center justify-between gap-3 px-4 py-3">
                      <span className="min-w-0 truncate text-[14px] font-medium text-foreground">{domain}</span>
                      <button
                        type="button"
                        onClick={() => removeDomain(domain)}
                        disabled={busy}
                        aria-label={`Remove ${domain}`}
                        className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-muted/60 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </section>

          <section aria-label="Built-in Websites">
            <div className="surface overflow-hidden rounded-[24px]">
              <button
                type="button"
                onClick={() => setBuiltInOpen((prev) => !prev)}
                aria-expanded={builtInOpen}
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 select-none"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <RowIcon icon={Globe} />
                  <span className="truncate text-[15px] font-medium text-foreground">Built-in Websites</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-[13px] font-medium text-muted-foreground">
                  <span>{BUILT_IN_SITES.length} sites</span>
                  <ChevronDown
                    className={cn(
                      "size-4 text-muted-foreground/70 transition-transform duration-200",
                      builtInOpen && "rotate-180",
                    )}
                    aria-hidden="true"
                  />
                </span>
              </button>

              <AnimatePresence initial={false}>
                {builtInOpen ? (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    className="overflow-hidden border-t fazer-hairline"
                  >
                    <ul className="flex flex-wrap gap-2 px-4 py-3.5">
                      {BUILT_IN_SITES.map((site) => (
                        <li
                          key={site}
                          className="rounded-full border border-border/70 bg-muted/40 px-3 py-1 text-[12.5px] font-medium text-foreground/85"
                        >
                          {site}
                        </li>
                      ))}
                    </ul>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          </section>
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
