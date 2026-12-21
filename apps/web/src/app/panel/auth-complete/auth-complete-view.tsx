"use client";

import {
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  PanelRight,
  Pin,
  Puzzle,
  Send,
  ShieldCheck,
  Star,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { useSession } from "@/components/session";
import { ThemeToggle } from "@/components/theme-toggle";
import { FazerMark3D, Wordmark } from "@/components/wordmark";
import { cn } from "@/lib/utils";

export const EXT_AUTH_COMPLETE_STORAGE_KEY = "fazer:ext_auth_complete";
export const EXT_AUTH_COMPLETE_CHANNEL = "fazer:auth_complete";
export const EXT_AUTH_COMPLETE_MESSAGE_TYPE = "fazer/auth-complete";
export const OPEN_SIDE_PANEL_PAGE_EVENT = "fazer:open-side-panel";

const INSTALL_RETURN_PATH = "/panel/auth-complete?source=install";
const INSTALL_SIGN_IN_PATH = `/sign-in?next=${encodeURIComponent(INSTALL_RETURN_PATH)}`;
const INSTALL_SETUP_PATH = `/setup?next=${encodeURIComponent(INSTALL_RETURN_PATH)}`;

type OnboardingStep = "pin" | "sidebar" | "explore";

const DEMO_CARDS = [
  {
    id: "pay",
    title: "Pay anyone on social",
    description: "Send USDC or stocks by handle straight from the Side Panel.",
    cta: "Try Send",
    href: "/send",
    icon: Send,
  },
  {
    id: "swap",
    title: "Swap tokenized stocks",
    description: "Trade USDC and stocks on Base with live pricing.",
    cta: "Open Wallet",
    href: "/wallet",
    icon: ArrowLeftRight,
  },
  {
    id: "vaults",
    title: "Earn in curated vaults",
    description: "Deposit idle USDC into non-custodial yield vaults.",
    cta: "View Vaults",
    href: "/vaults",
    icon: ShieldCheck,
  },
] as const;

function ChromeToolbarPreview({ focus }: { focus: "pin" | "sidebar" }) {
  return (
    <div className="mx-auto w-full max-w-[440px] select-none overflow-hidden rounded-[22px] border border-border/80 bg-[#f1f3f5] p-4 shadow-[0_8px_30px_-12px_rgba(13,16,23,0.12)] dark:border-white/10 dark:bg-[#141720] dark:shadow-[0_12px_36px_-12px_rgba(0,0,0,0.6)]">
      {/* Mini Chrome toolbar */}
      <div className="flex items-center gap-2 rounded-full border border-black/[0.06] bg-white px-3 py-2 shadow-2xs dark:border-white/10 dark:bg-[#0d0f15]">
        <div className="flex flex-1 items-center gap-2 pl-1">
          <span className="h-2 w-24 rounded-full bg-black/[0.08] dark:bg-white/15 sm:w-36" />
          <Star className="ml-auto size-3.5 text-muted-foreground/60" aria-hidden="true" />
        </div>
        <div className="h-4 w-px bg-border/80" aria-hidden="true" />
        <div className="flex items-center gap-1.5">
          {/* Pinned Fazer icon */}
          <span
            className={cn(
              "inline-flex size-7 items-center justify-center rounded-full transition-all",
              focus === "sidebar"
                ? "ring-2 ring-primary ring-offset-2 ring-offset-white dark:ring-offset-[#0d0f15]"
                : "opacity-90",
            )}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
            <img
              src="/brand/fazer-icon-3d.svg?v=2"
              alt="Fazer"
              className="size-5 rounded-[6px]"
            />
          </span>
          {/* Side panel toggle icon */}
          <span
            className={cn(
              "inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-all",
              focus === "sidebar"
                ? "bg-muted text-foreground"
                : "text-muted-foreground/80",
            )}
          >
            <PanelRight className="size-4" aria-hidden="true" />
          </span>
          {/* Extensions puzzle icon */}
          <span
            className={cn(
              "inline-flex size-7 items-center justify-center rounded-full transition-all",
              focus === "pin"
                ? "bg-muted text-foreground ring-2 ring-primary/50"
                : "text-muted-foreground/80",
            )}
          >
            <Puzzle className="size-4" aria-hidden="true" />
          </span>
        </div>
      </div>

      {/* Extensions dropdown card */}
      <div className="mt-3 ml-auto w-[220px] rounded-[18px] border border-border/80 bg-white p-3.5 text-left shadow-[0_12px_28px_-10px_rgba(13,16,23,0.16)] dark:border-white/10 dark:bg-[#0d0f15] dark:shadow-[0_14px_32px_-10px_rgba(0,0,0,0.7)]">
        <p className="text-[11px] font-semibold text-muted-foreground">Extensions</p>
        <div className="mt-2.5 flex items-center gap-2.5 rounded-xl bg-muted/60 px-2.5 py-2 dark:bg-white/[0.06]">
          {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
          <img
            src="/brand/fazer-icon-3d.svg?v=2"
            alt="Fazer"
            className="size-5 shrink-0 rounded-[6px]"
          />
          <span className="text-[12.5px] font-semibold text-foreground">Fazer</span>
          <span
            className={cn(
              "ml-auto inline-flex size-6 items-center justify-center rounded-full transition-colors",
              focus === "pin"
                ? "bg-theme-btn text-white shadow-2xs"
                : "text-foreground/70",
            )}
          >
            <Pin className="size-3.5" aria-hidden="true" />
          </span>
        </div>
        <div className="mt-2.5 space-y-2 px-1">
          <div className="h-2.5 w-3/4 rounded-full bg-black/[0.06] dark:bg-white/[0.08]" />
          <div className="h-2.5 w-1/2 rounded-full bg-black/[0.06] dark:bg-white/[0.08]" />
        </div>
      </div>
    </div>
  );
}

export function AuthCompleteView() {
  const params = useSearchParams();
  const router = useRouter();
  const fromInstall = params.get("source") === "install";
  const { session } = useSession();
  const [closeBlocked, setCloseBlocked] = useState(false);

  const [pinnedDone, setPinnedDone] = useState(false);
  const [sidebarOpened, setSidebarOpened] = useState(false);
  const [activeStep, setActiveStep] = useState<OnboardingStep>("sidebar");

  const handleClose = useCallback(() => {
    try {
      window.close();
    } catch {
      // Browsers can refuse script-closed tabs.
    }
    window.setTimeout(() => {
      if (!window.closed) setCloseBlocked(true);
    }, 120);
  }, []);

  const handleOpenSidePanel = useCallback(() => {
    try {
      window.dispatchEvent(new CustomEvent(OPEN_SIDE_PANEL_PAGE_EVENT));
    } catch {
      // Event dispatch is best-effort outside the extension environment.
    }
    setSidebarOpened(true);
    setActiveStep("explore");
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(EXT_AUTH_COMPLETE_STORAGE_KEY, String(Date.now()));
    } catch {
      // The completion signal is best-effort.
    }
    try {
      window.dispatchEvent(new CustomEvent("fazer:session-signed-in"));
    } catch {
      // Sync trigger is best-effort.
    }
    try {
      const channel = new BroadcastChannel(EXT_AUTH_COMPLETE_CHANNEL);
      channel.postMessage({ type: EXT_AUTH_COMPLETE_MESSAGE_TYPE, at: Date.now() });
      channel.close();
    } catch {
      // BroadcastChannel is unavailable in some embedded contexts.
    }
    if (window.opener && window.opener !== window) {
      try {
        window.opener.postMessage({ type: EXT_AUTH_COMPLETE_MESSAGE_TYPE }, window.location.origin);
      } catch {
        // The opener may already be gone.
      }
    }
    if (!fromInstall && window.opener !== null) {
      const timer = window.setTimeout(() => {
        try {
          window.close();
        } catch {
          // Keep the manual close action visible.
        }
      }, 180);
      return () => window.clearTimeout(timer);
    }
  }, [fromInstall]);

  // Redirect genuinely signed-out (or half-set-up) fresh installs only AFTER session hydration
  // settles, so signed-in users never see a Sign-In flash.
  useEffect(() => {
    if (!fromInstall) return;
    if (
      session.status === "signed-out" ||
      session.status === "mfa-required" ||
      session.status === "2sv-required"
    ) {
      router.replace(INSTALL_SIGN_IN_PATH);
      return;
    }
    if (session.status === "signed-in") {
      try {
        window.dispatchEvent(new CustomEvent("fazer:session-signed-in"));
      } catch {
        // Sync trigger is best-effort.
      }
      const fullySetUp = session.security.password && session.profile !== null;
      if (!fullySetUp) {
        router.replace(INSTALL_SETUP_PATH);
      }
    }
  }, [fromInstall, router, session]);

  if (fromInstall) {
    if (
      session.status !== "signed-in" ||
      !session.security.password ||
      session.profile === null
    ) {
      return <FazerBootScreen />;
    }

    const identityLine = session.profile?.username
      ? `@${session.profile.username}`
      : session.user.email;

    const completedCount = (pinnedDone ? 1 : 0) + (sidebarOpened ? 1 : 0);
    const progressPct = Math.round(((completedCount + 0.35) / 3) * 100);

    const steps: Array<{ id: OnboardingStep; label: string; done: boolean; hint?: string }> = [
      { id: "sidebar", label: "Open the extension in the sidebar", done: sidebarOpened },
      { id: "pin", label: "Pin the extension", done: pinnedDone },
      {
        id: "explore",
        label: "Explore Fazer features",
        done: false,
        hint: "Choose a surface to try right now",
      },
    ];

    return (
      <main className="min-h-dvh bg-background text-foreground px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto w-full max-w-[1160px]">
          {/* Header */}
          <header>
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <Link
                  href="/wallet"
                  className="shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                >
                  <Wordmark />
                </Link>
                {identityLine ? (
                  <span className="inline-flex max-w-[160px] items-center truncate rounded-full border border-border/80 bg-card px-3 py-1 text-[12px] font-medium text-muted-foreground shadow-2xs sm:max-w-[200px]">
                    {identityLine}
                  </span>
                ) : null}
              </div>
              <ThemeToggle />
            </div>
            <h1 className="mt-4 text-[28px] leading-[1.08] font-semibold tracking-[-0.035em] text-foreground sm:text-[36px]">
              Welcome to Fazer for Chrome
            </h1>
          </header>

          {/* Two-column onboarding layout */}
          <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-[290px_1fr] lg:items-start">
            {/* Left checklist card */}
            <aside className="surface rounded-[24px] p-5">
              <p className="text-[14px] font-semibold tracking-tight text-foreground">
                Set up your Fazer Extension
              </p>
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-theme-btn transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.max(12, progressPct))}%` }}
                />
              </div>

              <ul className="mt-5 space-y-1.5">
                {steps.map((step) => {
                  const isActive = activeStep === step.id;
                  return (
                    <li key={step.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveStep(step.id);
                          if (step.id === "pin") setPinnedDone(true);
                        }}
                        className={cn(
                          "flex w-full items-start gap-2.5 rounded-2xl px-2.5 py-2 text-left transition-colors cursor-pointer",
                          isActive ? "bg-muted/70 dark:bg-white/[0.06]" : "hover:bg-muted/40 dark:hover:bg-white/[0.03]",
                        )}
                      >
                        <span
                          className={cn(
                            "mt-0.5 inline-flex size-[18px] shrink-0 items-center justify-center rounded-full border transition-colors",
                            step.done
                              ? "border-success bg-success text-white"
                              : isActive
                                ? "border-foreground/50 bg-transparent"
                                : "border-border bg-transparent",
                          )}
                        >
                          {step.done ? <Check className="size-3" strokeWidth={2.8} aria-hidden="true" /> : null}
                        </span>
                        <span className="min-w-0">
                          <span
                            className={cn(
                              "block text-[13.5px] leading-snug font-medium",
                              step.done || isActive ? "text-foreground" : "text-muted-foreground",
                            )}
                          >
                            {step.label}
                          </span>
                          {step.hint && isActive ? (
                            <span className="mt-0.5 block text-[12px] text-muted-foreground">
                              {step.hint}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </aside>

            {/* Right primary panel */}
            {activeStep === "explore" ? (
              <section className="flex flex-col gap-4">
                {DEMO_CARDS.map((card) => {
                  const Icon = card.icon;
                  return (
                    <div
                      key={card.id}
                      className="surface flex flex-col gap-4 rounded-[28px] p-5 sm:flex-row sm:items-center sm:p-6"
                    >
                      <div className="flex size-16 shrink-0 items-center justify-center rounded-[20px] border border-border/80 bg-muted/50 dark:border-white/10 dark:bg-white/[0.05]">
                        <Icon className="size-7 text-foreground" aria-hidden="true" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-foreground">
                          {card.title}
                        </h2>
                        <p className="mt-1 text-[14px] text-muted-foreground">
                          {card.description}
                        </p>
                        <div className="mt-4">
                          <Link
                            href={card.href}
                            className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full border border-black/10 bg-white px-6 text-[13.5px] font-semibold tracking-tight text-neutral-900 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] transition-all hover:bg-neutral-50 active:scale-95 sm:w-auto dark:border-white/15 dark:bg-[#12151c] dark:text-white dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27]"
                          >
                            <span>{card.cta}</span>
                            <ArrowUpRight className="size-3.5" aria-hidden="true" />
                          </Link>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </section>
            ) : (
              <section className="surface flex flex-col items-center rounded-[28px] px-6 py-10 text-center sm:px-10 sm:py-14">
                <ChromeToolbarPreview focus={activeStep === "pin" ? "pin" : "sidebar"} />

                <h2 className="mt-8 text-[24px] leading-tight font-semibold tracking-[-0.03em] text-foreground sm:text-[28px]">
                  {activeStep === "pin" ? "Pin Fazer to your toolbar" : "Open the Fazer extension"}
                </h2>
                <p className="mt-2.5 max-w-md text-[14.5px] leading-relaxed text-muted-foreground">
                  {activeStep === "pin"
                    ? "Click the Extensions icon in Chrome and tap the pin beside Fazer for one-click access."
                    : "Click the Extensions icon in Chrome and select Fazer, or open the Side Panel below."}
                </p>

                <div className="mt-7 flex w-full max-w-sm flex-col gap-2.5 sm:flex-row sm:justify-center">
                  <button
                    type="button"
                    onClick={handleOpenSidePanel}
                    className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-theme-btn px-7 text-[14px] font-semibold tracking-tight text-white shadow-sm transition-all hover:opacity-95 active:scale-95 cursor-pointer"
                  >
                    <PanelRight className="size-4" aria-hidden="true" />
                    <span>Open Side Panel</span>
                  </button>
                  <Link
                    href="/wallet"
                    className="inline-flex h-11 items-center justify-center rounded-full border border-black/10 bg-white px-7 text-[14px] font-semibold tracking-tight text-neutral-900 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] transition-all hover:bg-neutral-50 active:scale-95 dark:border-white/15 dark:bg-[#12151c] dark:text-white dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27]"
                  >
                    <span>Open Wallet</span>
                  </Link>
                </div>
              </section>
            )}
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-dvh bg-background text-foreground grid place-items-center px-6 py-10">
      <section className="surface w-full max-w-sm rounded-[28px] p-8 text-center">
        <FazerMark3D className="mx-auto block w-16" />
        <h1 className="mt-5 text-[22px] leading-tight font-semibold tracking-[-0.03em] text-foreground">You&apos;re signed in to Fazer</h1>
        <p className="mt-2 text-[14px] text-pretty text-muted-foreground">You can close this tab and return to Fazer.</p>
        <button
          type="button"
          onClick={handleClose}
          className="mt-6 inline-flex h-11 min-w-[140px] items-center justify-center rounded-full bg-theme-btn px-8 text-[14px] font-semibold tracking-tight text-white shadow-sm transition-all hover:opacity-95 active:scale-95 cursor-pointer"
        >
          Close tab
        </button>
        {closeBlocked ? <p className="mt-3 text-[12.5px] text-muted-foreground">Press Ctrl+W (or Cmd+W) to close this tab and return to Fazer.</p> : null}
      </section>
    </main>
  );
}
