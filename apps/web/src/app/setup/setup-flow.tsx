"use client";

import { AlertCircle, ArrowLeft, Check, Fingerprint, KeyRound, Loader2, RotateCw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { AnimatedSuccessBadge } from "@/components/animated-success-badge";
import { toast } from "@/components/dynamic-island-toast";
import { PinPad } from "@/components/pin-pad";
import { useSession } from "@/components/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, apiRequest } from "@/lib/api/client";
import {
  approvalsResponse,
  walletProvisionResponse,
  type ApprovalsResponse,
  type WalletProvisionRail,
  type WalletProvisionResponse,
} from "@/lib/api/contract";
import { errorMessage } from "@/lib/api/messages";
import { addPasskey, PasskeyError } from "@/lib/passkey";
import { pinProblem } from "@/lib/pin-rules";
import { safeNext } from "@/lib/session-state";
import { writeSharedAppLockState } from "@/lib/app-lock-state";
import { cn } from "@/lib/utils";
import { grantPasskeyChange } from "../(app)/settings/passkeys";

type SetupStep = "wallet" | "pin-new" | "pin-confirm" | "passkey" | "fazer-id";

type ProvisionState =
  | { status: "provisioning"; previous: WalletProvisionResponse | null }
  | { status: "ready"; data: WalletProvisionResponse }
  | { status: "failed"; data: WalletProvisionResponse | null; error: string };

type RailState = "ready" | "failed" | "pending";

function provisionData(provision: ProvisionState): WalletProvisionResponse | null {
  return provision.status === "provisioning" ? provision.previous : provision.data;
}

function railState(provision: ProvisionState, rail: WalletProvisionRail | null): RailState {
  if (rail?.status === "ready") return "ready";
  if (provision.status === "failed") return "failed";
  return "pending";
}

/**
 * A mainnet rail locked behind the private beta is hidden in onboarding rather than shown as
 * failed or eternally pending: it is not broken, and testnet covers everything the new user can
 * do. The user meets mainnet later at the Settings toggle, where the invite-code wizard lives.
 */
function railLocked(rail: WalletProvisionRail | null): boolean {
  return rail?.status === "locked";
}

function RailStatusRow({ logo, name, state }: { logo: string; name: string; state: RailState }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <Image src={logo} alt="" width={22} height={22} className="size-[22px]" aria-hidden="true" />
      <span className="flex-1 text-[14.5px] font-medium text-foreground">{name}</span>
      {state === "ready" ? (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-success">
          <Check className="size-4 stroke-[2.5]" aria-hidden="true" />
          Ready
        </span>
      ) : state === "failed" ? (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-destructive">
          <AlertCircle className="size-4" aria-hidden="true" />
          Failed
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          Setting up
        </span>
      )}
    </div>
  );
}

function stepNumber(step: SetupStep): 1 | 2 | 3 {
  if (step === "wallet") return 1;
  if (step === "pin-new" || step === "pin-confirm") return 2;
  return 3;
}

/** Clean 3-step onboarding indicator (no heavy boxes or divider clutter). */
function OnboardingProgress({ current }: { current: 1 | 2 | 3 }) {
  const labels = ["Wallet", "PIN", "Passkey"] as const;
  return (
    <div className="flex items-center justify-center gap-2 mb-6 select-none" aria-label={`Step ${current} of 3`}>
      {labels.map((label, idx) => {
        const n = (idx + 1) as 1 | 2 | 3;
        const done = n < current;
        const active = n === current;
        return (
          <div key={label} className="flex items-center gap-2">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 text-[12.5px] font-semibold tracking-tight transition-colors",
                done ? "text-success" : active ? "text-foreground" : "text-muted-foreground/45",
              )}
            >
              <span
                className={cn(
                  "grid size-5 place-items-center rounded-full text-[11px] font-bold fazer-num",
                  done
                    ? "bg-success text-white"
                    : active
                      ? "bg-theme-btn text-white"
                      : "bg-muted text-muted-foreground",
                )}
              >
                {done ? <Check className="size-3 stroke-[3]" /> : n}
              </span>
              <span>{label}</span>
            </span>
            {idx < labels.length - 1 ? (
              <span className={cn("h-0.5 w-6 rounded-full", done ? "bg-success" : "bg-muted")} />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

const CLAIM_PLACEHOLDERS = [
  "Claim your Id @steve",
  "Claim your Id @foxy",
  "Claim your Id @edward",
  "Claim your Id @elon",
];

function useTypewriter(words: string[], typingSpeed = 90, deletingSpeed = 50, pauseMs = 1600) {
  const [text, setText] = useState("");
  const [wordIndex, setWordIndex] = useState(0);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    const currentWord = words[wordIndex % words.length];
    let timer: ReturnType<typeof setTimeout>;

    if (!isDeleting) {
      if (text.length < currentWord.length) {
        timer = setTimeout(() => {
          setText(currentWord.slice(0, text.length + 1));
        }, typingSpeed);
      } else {
        timer = setTimeout(() => {
          setIsDeleting(true);
        }, pauseMs);
      }
    } else {
      if (text.length > 0) {
        timer = setTimeout(() => {
          setText(currentWord.slice(0, text.length - 1));
        }, deletingSpeed);
      } else {
        timer = setTimeout(() => {
          setIsDeleting(false);
          setWordIndex((prev) => prev + 1);
        }, 0);
      }
    }

    return () => clearTimeout(timer);
  }, [text, isDeleting, wordIndex, words, typingSpeed, deletingSpeed, pauseMs]);

  return text;
}

function validateFazerId(id: string): { valid: boolean; error: string | null } {
  if (!id) return { valid: false, error: null };
  if (id.length < 3) return { valid: false, error: "Must be at least 3 characters." };
  if (id.length > 20) return { valid: false, error: "Maximum 20 characters allowed." };
  if (!/^[a-z0-9_.]+$/.test(id)) {
    return { valid: false, error: "Only lowercase letters, numbers, _ and . are allowed." };
  }
  if (!/^[a-z0-9]/.test(id) || !/[a-z0-9]$/.test(id)) {
    return { valid: false, error: "Must start and end with a letter or number." };
  }
  if (/(\.\.|__|\._|_\.)/.test(id)) {
    return { valid: false, error: "Cannot contain consecutive punctuation." };
  }
  const letterCount = (id.match(/[a-z]/g) || []).length;
  if (letterCount < 3) {
    return { valid: false, error: "Must contain at least 3 letters." };
  }
  return { valid: true, error: null };
}

function FazerIdStep({ onComplete }: { onComplete: (fazerId: string) => void | Promise<void> }) {
  const [fazerId, setFazerId] = useState("");
  const [touched, setTouched] = useState(false);
  const [availability, setAvailability] = useState<
    { status: "idle" | "checking" | "available" | "taken" | "error"; message?: string }
  >({ status: "idle" });
  const [claiming, setClaiming] = useState(false);
  const typewriterText = useTypewriter(CLAIM_PLACEHOLDERS);
  const validation = validateFazerId(fazerId);

  useEffect(() => {
    if (!validation.valid) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setAvailability({ status: "checking" });
      try {
        const res = await fetch(`/api/profile?name=${encodeURIComponent(fazerId)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const data = (await res.json().catch(() => null)) as {
          valid?: boolean;
          available?: boolean;
          reason?: string;
        } | null;
        if (!res.ok) {
          setAvailability({ status: "error", message: data?.reason ?? "Could not check availability." });
          return;
        }
        if (data?.valid && data?.available) {
          setAvailability({ status: "available" });
        } else {
          setAvailability({
            status: "taken",
            message: data?.reason ?? `@${fazerId} is already taken`,
          });
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== "AbortError") {
          setAvailability({ status: "error", message: "Could not check availability." });
        }
      }
    }, 280);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [fazerId, validation.valid]);

  async function handleClaim() {
    if (!validation.valid || availability.status !== "available" || claiming) return;
    setClaiming(true);
    try {
      const res = await fetch("/api/profile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: fazerId }),
      });
      const body = (await res.json().catch(() => null)) as {
        username?: string;
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        const msg = body?.error?.message ?? "Couldn't claim this Fazer ID.";
        setAvailability({ status: "taken", message: msg });
        toast.error(msg);
        return;
      }
      await onComplete(body?.username ?? fazerId);
    } catch {
      toast.error("Network error while claiming Fazer ID.");
    } finally {
      setClaiming(false);
    }
  }

  const isTakenOrInvalid =
    (touched && !validation.valid && Boolean(fazerId)) ||
    availability.status === "taken" ||
    availability.status === "error";
  const isAvailable = validation.valid && availability.status === "available";

  return (
    <div className="space-y-5 max-sm:flex max-sm:h-full max-sm:flex-col max-sm:pb-[max(1.25rem,env(safe-area-inset-bottom))]">
      <div className="space-y-1.5 text-center max-sm:pt-2">
        <h2 className="text-[22px] font-semibold tracking-[-0.02em] text-foreground">Claim your Fazer ID</h2>
      </div>

      <div className="space-y-2">
        <label htmlFor="fazer-id" className="text-sm font-medium">
          Fazer ID
        </label>
        <div className="relative flex items-center">
          {fazerId ? (
            <span className="pointer-events-none absolute left-3.5 text-muted-foreground font-semibold select-none text-[15px]">
              @
            </span>
          ) : null}
          <Input
            id="fazer-id"
            type="text"
            autoComplete="off"
            spellCheck={false}
            disabled={claiming}
            value={fazerId}
            onChange={(e) => {
              const clean = e.target.value.replace(/^@/, "").toLowerCase().replace(/[^a-z0-9_.]/g, "");
              setFazerId(clean);
              setTouched(true);
            }}
            className={cn(
              "h-12 rounded-2xl text-[15px] transition-all",
              fazerId && "pl-8",
              isTakenOrInvalid && "border-destructive/80 focus-visible:ring-destructive",
              isAvailable && "border-success/80 focus-visible:ring-success",
            )}
          />
          {!fazerId && (
            <div className="pointer-events-none absolute inset-y-0 left-4 right-4 flex items-center overflow-hidden">
              <span className="text-muted-foreground/60 text-[15px] font-medium select-none truncate">
                {typewriterText}
                <span className="animate-pulse ml-0.5 text-muted-foreground/80">|</span>
              </span>
            </div>
          )}
        </div>

        {touched && !validation.valid && fazerId ? (
          <p className="text-xs text-destructive font-medium">{validation.error}</p>
        ) : availability.status === "checking" ? (
          <p className="text-xs text-muted-foreground font-medium">Checking @{fazerId}…</p>
        ) : availability.status === "taken" || availability.status === "error" ? (
          <p className="text-xs text-destructive font-medium">{availability.message}</p>
        ) : isAvailable ? (
          <p className="text-xs text-success font-medium">✓ @{fazerId} is available</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            At least 3 letters. Only lowercase letters, numbers, _ and . allowed.
          </p>
        )}
      </div>

      <Button
        onClick={handleClaim}
        disabled={!isAvailable || claiming}
        className="w-full bg-theme-btn text-white hover:opacity-90 rounded-full h-12 text-[15px] font-semibold cursor-pointer shadow-sm transition-all select-none disabled:opacity-40 disabled:cursor-not-allowed max-sm:mt-auto"
      >
        {claiming ? (
          <>
            <RotateCw className="size-4 animate-spin mr-1.5" aria-hidden="true" />
            Claiming…
          </>
        ) : (
          "Complete Setup"
        )}
      </Button>
    </div>
  );
}

export function SetupSkeleton() {
  return (
    <div aria-busy="true" className="mt-8 space-y-4">
      <Skeleton className="h-6 w-48 mx-auto rounded-full" />
      <Skeleton className="h-44 rounded-[24px]" />
      <Skeleton className="h-12 rounded-full" />
    </div>
  );
}

/**
 * 3-step sequential onboarding flow for new Fazer accounts:
 *   Step 1: Create Wallet
 *   Step 2: Set 6-Digit Payment PIN (2a: New PIN -> 2b: Re-enter Again)
 *   Step 3: Add Passkey (optional, with Skip for now)
 * Followed by Claim Fazer ID if the user hasn't claimed their `@username` yet.
 */
export function SetupFlow() {
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const router = useRouter();
  const { session, refresh, signOut } = useSession();

  const [step, setStep] = useState<SetupStep>("wallet");
  const [provision, setProvision] = useState<ProvisionState>({ status: "provisioning", previous: null });
  const [provisionAttempt, setProvisionAttempt] = useState(0);
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [savingPin, setSavingPin] = useState(false);
  const [savedPin, setSavedPin] = useState<{ approvals: ApprovalsResponse; pin: string } | null>(null);
  const [addingPasskey, setAddingPasskey] = useState(false);

  const needsFazerId = session.status === "signed-in" && session.security.password && session.profile === null;
  const activeStep: SetupStep = needsFazerId && !savedPin ? "fazer-id" : step;
  const alreadySetUp =
    session.status === "signed-in" &&
    session.security.password &&
    !needsFazerId &&
    !savedPin &&
    step === "wallet";

  useEffect(() => {
    if (session.status === "signed-out") router.replace(`/sign-in?next=${encodeURIComponent(next)}`);
    else if (alreadySetUp) router.replace(next);
  }, [session.status, alreadySetUp, next, router]);

  // Step 1 provisions both rails (Arc Testnet + Base) in one idempotent call. Retries re-run the
  // effect via `provisionAttempt`; the Try again handler moves the last known rail statuses into
  // `previous` first, so a rail that already succeeded stays "Ready" while the retry is in flight.
  useEffect(() => {
    if (session.status !== "signed-in" || alreadySetUp || needsFazerId) return;
    let cancelled = false;
    apiRequest("/api/wallet/provision", walletProvisionResponse, { method: "POST" })
      .then((data) => {
        if (cancelled) return;
        if (data.ready) {
          setProvision({ status: "ready", data });
        } else {
          setProvision({
            status: "failed",
            data,
            error:
              data.rails.testnet.error ??
              data.rails.mainnet.error ??
              "Couldn't set up your wallet. Try again.",
          });
        }
      })
      .catch((error) => {
        if (cancelled) return;
        setProvision((prev) => ({
          status: "failed",
          data: prev.status === "provisioning" ? prev.previous : prev.data,
          error: errorMessage(error, "Couldn't set up your wallet. Try again."),
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [session.status, alreadySetUp, needsFazerId, provisionAttempt]);

  // Smart resume latch, consumed during render below once the wallet proves ready.
  const [autoAdvancedToPin, setAutoAdvancedToPin] = useState(false);

  if (session.status === "unavailable") {
    return (
      <div className="mt-8 surface rounded-[24px] p-5 text-center space-y-3" role="alert">
        <p className="text-sm text-pretty text-muted-foreground">
          Couldn&apos;t load your account. Check your connection and try again.
        </p>
        <Button variant="secondary" className="rounded-full" onClick={() => void refresh()}>
          <RotateCw aria-hidden="true" />
          Try again
        </Button>
      </div>
    );
  }
  if (session.status !== "signed-in" || alreadySetUp) return <SetupSkeleton />;

  const bothExistedBefore =
    provision.status === "ready" &&
    [provision.data.rails.testnet, provision.data.rails.mainnet]
      .filter((rail) => !railLocked(rail))
      .every((rail) => rail.alreadyExisted === true);

  // Smart resume: a reload lands here with both wallet rails already provisioned but no Payment PIN
  // set. Skip the wallet celebration and go straight to the PIN step. Adjusting state during render
  // is React's sanctioned pattern for derived state: it re-renders before anything paints, so the
  // wallet step never flashes. The latch fires once per mount, so the PIN step's Back button still
  // works instead of bouncing forward again.
  if (
    !autoAdvancedToPin &&
    step === "wallet" &&
    savedPin === null &&
    session.status === "signed-in" &&
    !session.security.password &&
    bothExistedBefore
  ) {
    setAutoAdvancedToPin(true);
    setStep("pin-new");
  }

  const handleNewPinComplete = (entered: string) => {
    const problem = pinProblem(entered);
    if (problem) {
      setPinError(problem);
      setNewPin("");
      return;
    }
    setPinError(null);
    setConfirmPin("");
    setStep("pin-confirm");
  };

  const handleConfirmPinComplete = async (entered: string) => {
    if (savingPin) return;
    if (entered !== newPin) {
      setPinError("PINs don't match. Try again.");
      setConfirmPin("");
      return;
    }
    setSavingPin(true);
    setPinError(null);
    try {
      const approvals = await apiRequest("/api/pin", approvalsResponse, {
        method: "POST",
        body: JSON.stringify({ pin: entered }),
      });
      writeSharedAppLockState({ locked: false, lastActiveAt: Date.now(), updatedAt: Date.now() });
      setSavedPin({ approvals, pin: entered });
      void refresh();
      setStep("passkey");
    } catch (error) {
      if (error instanceof ApiError && error.code === "FRESH_SIGN_IN_REQUIRED") {
        toast.error("Please sign in again to set your Payment PIN.");
        await signOut();
        router.replace(`/sign-in?next=${encodeURIComponent(next)}`);
        return;
      }
      setPinError(errorMessage(error, "Couldn't save your PIN. Try again."));
      setConfirmPin("");
    } finally {
      setSavingPin(false);
    }
  };

  const finishPasskeyStep = () => {
    if (session.profile === null) {
      setStep("fazer-id");
    } else {
      router.replace(next);
    }
  };

  async function handleAddPasskey() {
    if (!savedPin || addingPasskey) return;
    setAddingPasskey(true);
    try {
      await grantPasskeyChange({ password: savedPin.pin });
      await addPasskey();
      toast.success("Passkey enabled.");
      finishPasskeyStep();
    } catch (error) {
      toast.error(
        error instanceof PasskeyError
          ? error.message
          : errorMessage(error, "Couldn't enable passkey. Try again, or skip for now."),
      );
    } finally {
      setAddingPasskey(false);
    }
  }

  return (
    <div className="space-y-4 max-sm:flex max-sm:h-full max-sm:flex-col">
      {activeStep !== "fazer-id" ? <OnboardingProgress current={stepNumber(activeStep)} /> : null}

      {activeStep === "wallet" ? (
        <AnimatePresence mode="wait" initial={false}>
          {provision.status === "ready" ? (
            <motion.div
              key="ready"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="max-sm:flex max-sm:flex-1 max-sm:flex-col"
            >
              <div className="rounded-[24px] border border-border/80 bg-card dark:bg-white/[0.04] dark:border-white/10 p-6 shadow-xs space-y-5 text-center">
                <AnimatedSuccessBadge size="sm" className="mx-auto" />
                <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-foreground">
                  Wallet created
                </h1>
                <div className="rounded-2xl border border-border/60 bg-muted/40 dark:bg-white/[0.03] dark:border-white/10 fazer-divide text-left">
                  {railLocked(provision.data.rails.mainnet) ? null : (
                    <RailStatusRow logo="/brand/base.svg" name="Base" state="ready" />
                  )}
                  <RailStatusRow logo="/brand/arc.svg" name="Arc Testnet" state="ready" />
                </div>
                <Button
                  type="button"
                  onClick={() => {
                    setNewPin("");
                    setConfirmPin("");
                    setPinError(null);
                    setStep("pin-new");
                  }}
                  className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold shadow-sm hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer max-sm:mt-auto"
                >
                  Continue
                </Button>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="pending"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-6 text-center max-sm:flex max-sm:flex-1 max-sm:flex-col max-sm:pb-14"
            >
              <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-muted/70 dark:bg-white/[0.06] text-foreground">
                {provision.status === "failed" ? (
                  <AlertCircle className="size-6 text-destructive" aria-hidden="true" />
                ) : (
                  <Loader2 className="size-6 animate-spin text-foreground/80" aria-hidden="true" />
                )}
              </div>

              <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-foreground">
                {provision.status === "failed" ? "Wallet setup incomplete" : "Creating your wallet"}
              </h1>

              <div className="rounded-2xl border border-border/60 bg-muted/40 dark:bg-white/[0.03] dark:border-white/10 fazer-divide text-left">
                {railLocked(provisionData(provision)?.rails.mainnet ?? null) ? null : (
                  <RailStatusRow
                    logo="/brand/base.svg"
                    name="Base"
                    state={railState(provision, provisionData(provision)?.rails.mainnet ?? null)}
                  />
                )}
                <RailStatusRow
                  logo="/brand/arc.svg"
                  name="Arc Testnet"
                  state={railState(provision, provisionData(provision)?.rails.testnet ?? null)}
                />
              </div>

              {provision.status === "failed" ? (
                <>
                  <p role="alert" className="text-[13.5px] font-medium text-destructive text-pretty">
                    {provision.error}
                  </p>
                  <Button
                    type="button"
                    onClick={() => {
                      setProvision((prev) => ({ status: "provisioning", previous: provisionData(prev) }));
                      setProvisionAttempt((n) => n + 1);
                    }}
                    className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold shadow-sm hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer max-sm:mt-auto"
                  >
                    Try again
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  disabled
                  className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold shadow-sm hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-40 max-sm:mt-auto"
                >
                  Continue
                </Button>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      ) : activeStep === "pin-new" ? (
        <div className="space-y-4 max-sm:flex max-sm:flex-1 max-sm:flex-col max-sm:pb-2">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                setPinError(null);
                setStep("wallet");
              }}
              aria-label="Back to Wallet"
              className="size-9 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            >
              <ArrowLeft className="size-4 stroke-[2.2]" />
            </button>
            <div className="grid size-10 place-items-center rounded-2xl bg-theme-btn/12 text-primary">
              <KeyRound className="size-5" />
            </div>
            <div className="size-9" aria-hidden="true" />
          </div>

          <div className="text-center space-y-1">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-foreground">New PIN</h1>
            <p className="text-[14px] text-muted-foreground">
              Choose a 6-digit PIN to authorize payments.
            </p>
          </div>

          <PinPad
            split
            className="max-sm:flex-1 max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))]"
            value={newPin}
            onChange={(val) => {
              setNewPin(val);
              if (val.length > 0) setPinError(null);
            }}
            onComplete={handleNewPinComplete}
            error={pinError}
          />
        </div>
      ) : activeStep === "pin-confirm" ? (
        <div className="space-y-4 max-sm:flex max-sm:flex-1 max-sm:flex-col max-sm:pb-2">
          <div className="flex items-center justify-between">
            <button
              type="button"
              disabled={savingPin}
              onClick={() => {
                setNewPin("");
                setConfirmPin("");
                setPinError(null);
                setStep("pin-new");
              }}
              aria-label="Back to New PIN"
              className="size-9 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-40"
            >
              <ArrowLeft className="size-4 stroke-[2.2]" />
            </button>
            <div className="grid size-10 place-items-center rounded-2xl bg-theme-btn/12 text-primary">
              {savingPin ? <Loader2 className="size-5 animate-spin" /> : <KeyRound className="size-5" />}
            </div>
            <div className="size-9" aria-hidden="true" />
          </div>

          <div className="text-center space-y-1">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-foreground">Re-enter Again</h1>
            <p className="text-[14px] text-muted-foreground">
              {savingPin ? "Saving your Payment PIN…" : "Enter your 6-digit PIN again to confirm."}
            </p>
          </div>

          <PinPad
            split
            className="max-sm:flex-1 max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))]"
            value={confirmPin}
            onChange={(val) => {
              setConfirmPin(val);
              if (val.length > 0) setPinError(null);
            }}
            onComplete={(pin) => void handleConfirmPinComplete(pin)}
            error={pinError}
            disabled={savingPin}
          />
        </div>
      ) : activeStep === "passkey" ? (
        <div className="space-y-6 text-center max-sm:flex max-sm:flex-1 max-sm:flex-col max-sm:pb-14">
          <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-theme-btn/12 text-primary">
            <Fingerprint className="size-7" />
          </div>

          <div className="space-y-2">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-foreground">Add Passkey</h1>
            <p className="text-[14px] text-muted-foreground text-pretty">
              {savedPin && savedPin.approvals.passkeys > 0
                ? "Your passkey is already active alongside your 6-digit PIN."
                : "Confirm transfers instantly with Face ID, Touch ID, or screen lock."}
            </p>
          </div>

          <div className="space-y-2.5 max-sm:mt-auto">
            {savedPin && savedPin.approvals.passkeys > 0 ? (
              <Button
                type="button"
                onClick={finishPasskeyStep}
                className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold shadow-sm hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer"
              >
                Continue
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  onClick={() => void handleAddPasskey()}
                  disabled={addingPasskey}
                  className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold shadow-sm hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer"
                >
                  {addingPasskey ? (
                    <>
                      <Loader2 className="size-4 animate-spin mr-1.5" aria-hidden="true" />
                      Enabling Passkey…
                    </>
                  ) : (
                    <>
                      <Fingerprint className="size-4 mr-1.5" aria-hidden="true" />
                      Enable Passkey
                    </>
                  )}
                </Button>
                <button
                  type="button"
                  disabled={addingPasskey}
                  onClick={finishPasskeyStep}
                  className="w-full py-2 text-[13.5px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-40"
                >
                  Skip for now
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <FazerIdStep
          onComplete={async (claimedId) => {
            await refresh();
            toast.success(`Fazer ID @${claimedId} claimed! Welcome to Fazer.`);
            router.replace(next);
          }}
        />
      )}
    </div>
  );
}
