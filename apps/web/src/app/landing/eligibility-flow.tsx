"use client";

import { motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Check, Info, X } from "lucide-react";
import { DrawerPortal } from "@/components/drawer-shell";
import {
  dismissEligibilityNotice,
  evaluateEligibilityFlow,
  hasCompletedEligibilityAttestation,
  isEligibilityNoticeDismissed,
  writeEligibilityAttestation,
  type EligibilityStep,
  type JurisdictionChoice,
} from "@/lib/eligibility-attestation";
import { useIsMounted } from "@/lib/use-is-mounted";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";
import { cn } from "@/lib/utils";

const ELIGIBILITY_OPEN_EVENT = "fazer:open-eligibility-wizard";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * Intercepts a landing CTA click to open the one-time 2-step eligibility wizard unless the
 * visitor has already completed attestation (in which case normal /sign-in navigation proceeds).
 */
export function handleLandingStartClick(event: React.MouseEvent<HTMLAnchorElement>): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  if (hasCompletedEligibilityAttestation()) return;
  event.preventDefault();
  window.dispatchEvent(new CustomEvent(ELIGIBILITY_OPEN_EVENT));
}

export function LandingCompliancePill({ hidden = false }: { hidden?: boolean } = {}) {
  const mounted = useIsMounted();
  const [dismissedLocally, setDismissedLocally] = useState(false);

  if (!mounted || hidden || dismissedLocally || isEligibilityNoticeDismissed()) return null;

  const handleDismiss = () => {
    dismissEligibilityNotice();
    setDismissedLocally(true);
  };

  return (
    <div
      role="region"
      aria-label="Regional eligibility notice"
      className="pointer-events-none fixed inset-x-3 bottom-4 z-40 flex justify-center sm:inset-x-6 sm:bottom-5"
    >
      <div className="pointer-events-auto flex w-full max-w-3xl flex-col gap-2.5 rounded-[22px] border border-border/80 bg-white/95 px-4 py-3 text-foreground shadow-[0_12px_36px_-10px_rgba(13,16,23,0.16)] backdrop-blur-xl dark:bg-card/95 dark:shadow-[0_16px_44px_-10px_rgba(0,0,0,0.6)] sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:rounded-full sm:py-2.5 sm:pl-4 sm:pr-2.5">
        <div className="flex min-w-0 items-start gap-2.5 sm:items-center">
          <Info className="mt-0.5 size-4 shrink-0 text-[#0052FF] dark:text-[#60a5fa] sm:mt-0" aria-hidden="true" />
          <p className="text-[12.5px] leading-[1.45] text-foreground/85 sm:text-[13px]">
            Fazer and Base tokenized stocks are currently unavailable to U.S. users. By continuing, you agree to our Terms &amp; Privacy Policy.
          </p>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-3 pl-6 sm:pl-0">
          <Link
            href="/docs"
            prefetch={false}
            className={cn("whitespace-nowrap text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground", FOCUS, "rounded")}
          >
            Docs &amp; Terms
          </Link>
          <Link
            href="/privacy"
            prefetch={false}
            className={cn("whitespace-nowrap text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground", FOCUS, "rounded")}
          >
            Privacy
          </Link>
          <button
            type="button"
            onClick={handleDismiss}
            className={cn(
              "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-theme-btn px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-95 active:scale-95",
              FOCUS,
            )}
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}

export function EligibilityWizard({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const router = useRouter();
  const mounted = useIsMounted();
  const [step, setStep] = useState<EligibilityStep>(1);
  const [jurisdiction, setJurisdiction] = useState<JurisdictionChoice | null>(null);
  const [agreed, setAgreed] = useState(false);

  useLockBodyScroll(isOpen);

  const resetAndClose = () => {
    setStep(1);
    setJurisdiction(null);
    setAgreed(false);
    onClose();
  };

  const flow = evaluateEligibilityFlow({ jurisdiction, step, agreed });

  const handleContinue = () => {
    if (!flow.canContinueStep1) return;
    setStep(2);
  };

  const handleAgreeAndContinue = () => {
    if (!flow.canSubmitStep2) return;
    writeEligibilityAttestation();
    resetAndClose();
    router.push("/sign-in");
  };

  if (!mounted) return null;

  return (
    <DrawerPortal isOpen={isOpen} onClose={resetAndClose} zIndex="z-50">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="eligibility-wizard-title"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 flex w-full max-w-lg flex-col overflow-hidden rounded-t-[36px] border-t border-border bg-card text-foreground shadow-2xl select-none"
      >
        <div className="mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-slate-300 dark:bg-slate-700" aria-hidden="true" />

        <div className="px-6 pt-4 pb-6 sm:px-7 sm:pb-7">
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#0052FF] dark:text-[#60a5fa]">
              Step {step} of 2
            </span>
            <button
              type="button"
              onClick={resetAndClose}
              aria-label="Close"
              className={cn(
                "grid size-8 cursor-pointer place-items-center rounded-full bg-muted/70 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                FOCUS,
              )}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div
              className="h-full rounded-full bg-[#0052FF] transition-all duration-300"
              style={{ width: step === 1 ? "50%" : "100%" }}
            />
          </div>

          {step === 1 ? (
            <div className="mt-5">
              <h2 id="eligibility-wizard-title" className="text-[22px] font-semibold tracking-[-0.03em] text-foreground">
                Are you a U.S. user?
              </h2>
              <p className="mt-1.5 text-[14px] text-muted-foreground">
                Please confirm your region before getting started.
              </p>

              <div role="radiogroup" aria-label="Region selection" className="mt-5 space-y-2.5">
                <button
                  type="button"
                  role="radio"
                  aria-checked={jurisdiction === "non-us"}
                  onClick={() => setJurisdiction("non-us")}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-3 rounded-[20px] border p-4 text-left transition-colors",
                    jurisdiction === "non-us"
                      ? "border-[#0052FF] bg-[#0052FF]/[0.05] dark:border-[#60a5fa] dark:bg-[#60a5fa]/10"
                      : "border-border bg-background/60 hover:border-foreground/25",
                    FOCUS,
                  )}
                >
                  <div className="min-w-0">
                    <p className="text-[14.5px] font-semibold text-foreground">Non-U.S. User</p>
                    <p className="mt-0.5 text-[13px] text-muted-foreground">I am located outside the United States.</p>
                  </div>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "grid size-5 shrink-0 place-items-center rounded-full border transition-colors",
                      jurisdiction === "non-us"
                        ? "border-[#0052FF] bg-[#0052FF] text-white"
                        : "border-border bg-card",
                    )}
                  >
                    {jurisdiction === "non-us" ? <Check className="size-3 stroke-[3]" /> : null}
                  </span>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={jurisdiction === "us"}
                  onClick={() => setJurisdiction("us")}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-3 rounded-[20px] border p-4 text-left transition-colors",
                    jurisdiction === "us"
                      ? "border-foreground/40 bg-muted/60"
                      : "border-border bg-background/60 hover:border-foreground/25",
                    FOCUS,
                  )}
                >
                  <div className="min-w-0">
                    <p className="text-[14.5px] font-semibold text-foreground">U.S. User</p>
                    <p className="mt-0.5 text-[13px] text-muted-foreground">I am located in or a resident of the United States.</p>
                  </div>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "grid size-5 shrink-0 place-items-center rounded-full border transition-colors",
                      jurisdiction === "us"
                        ? "border-foreground bg-foreground text-background"
                        : "border-border bg-card",
                    )}
                  >
                    {jurisdiction === "us" ? <Check className="size-3 stroke-[3]" /> : null}
                  </span>
                </button>
              </div>

              {flow.isUsBlocked ? (
                <div className="mt-4 rounded-[18px] border border-border bg-muted/50 p-4">
                  <p className="text-[13.5px] leading-[1.6] text-foreground/90">
                    Currently, Fazer and tokenized stocks on Base are not available for U.S. users. Thank you for your
                    interest - you can still explore our technical documentation.
                  </p>
                  <div className="mt-4 flex flex-wrap items-center gap-2.5">
                    <Link
                      href="/docs"
                      prefetch={false}
                      onClick={resetAndClose}
                      className={cn(
                        "inline-flex h-10 items-center justify-center rounded-full bg-theme-btn px-5 text-[13.5px] font-semibold text-white transition-opacity hover:opacity-95",
                        FOCUS,
                      )}
                    >
                      Read Docs
                    </Link>
                    <button
                      type="button"
                      onClick={resetAndClose}
                      className={cn(
                        "inline-flex h-10 cursor-pointer items-center justify-center rounded-full border border-border bg-card px-5 text-[13.5px] font-semibold text-foreground transition-colors hover:bg-muted/60",
                        FOCUS,
                      )}
                    >
                      Close
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-6">
                  <button
                    type="button"
                    disabled={!flow.canContinueStep1}
                    onClick={handleContinue}
                    className={cn(
                      "flex h-12 w-full cursor-pointer items-center justify-center rounded-full bg-theme-btn text-[14.5px] font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45",
                      FOCUS,
                    )}
                  >
                    Continue
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="mt-5">
              <h2 id="eligibility-wizard-title" className="text-[22px] font-semibold tracking-[-0.03em] text-foreground">
                Review &amp; Agree
              </h2>
              <p className="mt-1.5 text-[14px] text-muted-foreground">
                Before continuing to sign in, please review the disclosures in our{" "}
                <Link href="/docs" prefetch={false} onClick={resetAndClose} className="font-medium text-[#0052FF] underline-offset-4 hover:underline dark:text-[#60a5fa]">
                  Docs &amp; Terms
                </Link>{" "}
                and{" "}
                <Link href="/privacy" prefetch={false} onClick={resetAndClose} className="font-medium text-[#0052FF] underline-offset-4 hover:underline dark:text-[#60a5fa]">
                  Privacy Policy
                </Link>
                .
              </p>

              <ul className="mt-4 space-y-2.5 rounded-[20px] border border-border/80 bg-muted/40 p-4 text-[13.5px] leading-[1.55] text-foreground/85">
                <li className="flex gap-2.5">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[#0052FF] dark:bg-[#60a5fa]" aria-hidden="true" />
                  <span>Non-custodial software interface on Base (not a bank or broker-dealer).</span>
                </li>
                <li className="flex gap-2.5">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[#0052FF] dark:bg-[#60a5fa]" aria-hidden="true" />
                  <span>Digital assets and tokenized stocks carry market and smart-contract risks.</span>
                </li>
                <li className="flex gap-2.5">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[#0052FF] dark:bg-[#60a5fa]" aria-hidden="true" />
                  <span>Confirmation of non-U.S. status and acceptance of Terms &amp; Privacy Policy.</span>
                </li>
              </ul>

              <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-[16px] border border-border/80 bg-background/60 p-3.5 text-[13px] leading-[1.5] text-foreground">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[#0052FF]"
                />
                <span>
                  I confirm I am not a U.S. user and agree to Fazer&apos;s Terms, Risk Disclosures, and Privacy Policy.
                </span>
              </label>

              <div className="mt-5 flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className={cn(
                    "flex h-12 cursor-pointer items-center justify-center rounded-full border border-border bg-card px-5 text-[14px] font-semibold text-foreground transition-colors hover:bg-muted/60",
                    FOCUS,
                  )}
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={!flow.canSubmitStep2}
                  onClick={handleAgreeAndContinue}
                  className={cn(
                    "flex h-12 flex-1 cursor-pointer items-center justify-center rounded-full bg-theme-btn text-[14.5px] font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45",
                    FOCUS,
                  )}
                >
                  Agree &amp; Continue
                </button>
              </div>
            </div>
          )}
        </div>
      </motion.div>
    </DrawerPortal>
  );
}

export function LandingEligibilityShell() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(ELIGIBILITY_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(ELIGIBILITY_OPEN_EVENT, onOpen);
  }, []);

  return (
    <>
      <LandingCompliancePill hidden={open} />
      {open ? <EligibilityWizard isOpen onClose={() => setOpen(false)} /> : null}
    </>
  );
}
