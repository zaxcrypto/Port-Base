"use client";

import { ArrowLeft, Fingerprint, KeyRound, Loader2, Mail, ShieldCheck, X } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { toast } from "@/components/dynamic-island-toast";
import { PinPad } from "@/components/pin-pad";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/api/client";
import { approvalsResponse, type ApprovalsResponse } from "@/lib/api/contract";
import { errorMessage } from "@/lib/api/messages";
import { writeApiCache } from "@/lib/api/use-api";
import { approveWithPasskey, PasskeyError } from "@/lib/passkey";
import { pinProblem } from "@/lib/pin-rules";
import { notifyTwoFactorStatusChanged } from "@/lib/use-two-factor-status";
import { extensionFetch } from "@/lib/extension-bridge";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { useInPlainView } from "@/lib/use-in-plain-view";

export type PinFlowMode = "setup" | "migrate" | "change" | "reset";

type Step =
  | "verify-password"
  | "current-pin"
  | "reset-method"
  | "reset-otp"
  | "new-pin"
  | "confirm-pin";

function initialStepFor(mode: PinFlowMode): Step {
  if (mode === "migrate") return "verify-password";
  if (mode === "change") return "current-pin";
  if (mode === "reset") return "reset-method";
  return "new-pin";
}

function sheetTitle(mode: PinFlowMode): string {
  if (mode === "migrate") return "Migrate to PIN";
  if (mode === "change") return "Change PIN";
  if (mode === "reset") return "Reset PIN";
  return "Set Payment PIN";
}

/**
 * Step-by-step floating sheet for Payment PIN management (1 task per screen, Back button,
 * zero visual divider clutter, custom 6-digit numpad + desktop keyboard support).
 */
export function PinManagementSheet({
  isOpen,
  mode,
  hasPasskey,
  userEmail,
  onClose,
  onComplete,
}: {
  isOpen: boolean;
  mode: PinFlowMode;
  hasPasskey: boolean;
  userEmail?: string;
  onClose: () => void;
  onComplete: (approvals: ApprovalsResponse) => void;
}) {
  const [wasOpen, setWasOpen] = useState(false);
  const [step, setStep] = useState<Step>(() => initialStepFor(mode));
  const [currentPassword, setCurrentPassword] = useState("");
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [resetOtp, setResetOtp] = useState("");
  const [passkeyAssertion, setPasskeyAssertion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onAnotherSite = useOnAnotherSite();
  const [confirmEl, setConfirmEl] = useState<HTMLDivElement | null>(null);
  const { plain: confirmPlain } = useInPlainView(confirmEl, onAnotherSite);
  const confirmBlocked = onAnotherSite && !confirmPlain;

  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setStep(initialStepFor(mode));
      setCurrentPassword("");
      setCurrentPin("");
      setNewPin("");
      setConfirmPin("");
      setResetOtp("");
      setPasskeyAssertion(null);
      setBusy(false);
      setError(null);
    }
  }

  const canGoBack =
    step !== initialStepFor(mode) &&
    !(mode === "reset" && step === "reset-method");

  const handleBack = () => {
    if (busy) return;
    setError(null);
    if (step === "confirm-pin") {
      setConfirmPin("");
      setNewPin("");
      setStep("new-pin");
      return;
    }
    if (step === "new-pin") {
      setNewPin("");
      if (mode === "migrate") setStep("verify-password");
      else if (mode === "change") {
        setCurrentPin("");
        setStep("current-pin");
      } else if (mode === "reset") {
        setStep(passkeyAssertion ? "reset-method" : "reset-otp");
      }
      return;
    }
    if (step === "reset-otp") {
      setResetOtp("");
      setStep("reset-method");
    }
  };

  // --- Step handlers ---

  const handleCurrentPinComplete = async (entered: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await extensionFetch("/api/pin/verify", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin: entered }),
      });
      const body = (await res.json().catch(() => null)) as {
        verified?: boolean;
        error?: { message?: string };
      } | null;
      if (!res.ok || !body?.verified) {
        if (res.status === 401) {
          setError("Your session expired. Sign in again to continue.");
          setCurrentPin("");
          return;
        }
        setError(body?.error?.message ?? "Incorrect PIN. Try again.");
        setCurrentPin("");
        return;
      }
      setCurrentPin(entered);
      setNewPin("");
      setStep("new-pin");
    } catch {
      setError("Connection error. Try again.");
      setCurrentPin("");
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyPasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword.trim() || busy) return;
    setError(null);
    setNewPin("");
    setStep("new-pin");
  };

  const handleSendResetOtp = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/pin/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "send-otp" }),
      });
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? "Couldn't send reset code. Try again.");
        return;
      }
      toast.success("Verification code sent to your email.");
      setPasskeyAssertion(null);
      setResetOtp("");
      setStep("reset-otp");
    } catch {
      setError("Connection error. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleResetWithPasskey = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const assertion = await approveWithPasskey({ type: "password" });
      setPasskeyAssertion(assertion);
      setResetOtp("");
      setNewPin("");
      setStep("new-pin");
    } catch (err) {
      setError(err instanceof PasskeyError ? err.message : "Passkey verification didn't finish.");
    } finally {
      setBusy(false);
    }
  };

  const handleResetOtpContinue = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = resetOtp.replace(/\D/g, "");
    if (clean.length !== 6) {
      setError("Enter the 6-digit code from your email.");
      return;
    }
    setError(null);
    setNewPin("");
    setStep("new-pin");
  };

  const handleNewPinComplete = (entered: string) => {
    const problem = pinProblem(entered);
    if (problem) {
      setError(problem);
      setNewPin("");
      return;
    }
    if (mode === "change" && entered === currentPin) {
      setError("New PIN must be different from your current PIN.");
      setNewPin("");
      return;
    }
    setError(null);
    setConfirmPin("");
    setStep("confirm-pin");
  };

  const handleConfirmPinComplete = async (entered: string) => {
    if (busy || confirmBlocked) return;
    if (entered !== newPin) {
      setError("PINs don't match. Try again.");
      setConfirmPin("");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      let approvals: ApprovalsResponse;
      if (mode === "migrate") {
        approvals = await apiRequest("/api/pin/migrate", approvalsResponse, {
          method: "POST",
          body: JSON.stringify({ currentPassword, newPin: entered }),
        });
        toast.success("Migrated to 6-digit Payment PIN.");
      } else if (mode === "change") {
        approvals = await apiRequest("/api/pin", approvalsResponse, {
          method: "PUT",
          body: JSON.stringify({ currentPin, newPin: entered }),
        });
        toast.success("Payment PIN changed.");
      } else if (mode === "reset") {
        approvals = await apiRequest("/api/pin/reset", approvalsResponse, {
          method: "POST",
          body: JSON.stringify({
            action: "complete",
            newPin: entered,
            ...(passkeyAssertion ? { passkeyAssertion } : { otp: resetOtp.replace(/\D/g, "") }),
          }),
        });
        toast.success("Payment PIN reset.");
      } else {
        approvals = await apiRequest("/api/pin", approvalsResponse, {
          method: "POST",
          body: JSON.stringify({ pin: entered }),
        });
        toast.success("Payment PIN set.");
      }

      writeApiCache("/api/approvals", approvals);
      notifyTwoFactorStatusChanged({ hasPin: true, hasSecurityPassword: false });
      onComplete(approvals);
    } catch (err) {
      const msg = errorMessage(err, "Couldn't update your PIN. Try again.");
      if (mode === "migrate" && msg.toLowerCase().includes("password")) {
        setStep("verify-password");
        setCurrentPassword("");
      } else if (mode === "reset" && !passkeyAssertion && msg.toLowerCase().includes("code")) {
        setStep("reset-otp");
        setResetOtp("");
      }
      setError(msg);
      setConfirmPin("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={() => !busy && onClose()} zIndex="z-[150]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={sheetTitle(mode)}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card shadow-2xl rounded-t-[28px] overflow-hidden flex flex-col transform-gpu"
      >
        <div className="mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25" aria-hidden="true" />

        {/* Clean header without horizontal border divider clutter */}
        <div className="flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-1">
          {canGoBack ? (
            <button
              type="button"
              onClick={handleBack}
              disabled={busy}
              aria-label="Back"
              className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="size-4 stroke-[2.2]" />
            </button>
          ) : (
            <div className="size-8 shrink-0" />
          )}
          <span className="text-[14px] font-medium text-muted-foreground">{sheetTitle(mode)}</span>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="px-5 sm:px-6 pt-3 pb-[max(28px,env(safe-area-inset-bottom))]">
          {step === "verify-password" ? (
            <form onSubmit={handleVerifyPasswordSubmit} className="space-y-5">
              <div className="text-center space-y-1.5">
                <div className="mx-auto grid size-11 place-items-center rounded-2xl bg-muted/60 text-foreground mb-2">
                  <KeyRound className="size-5" />
                </div>
                <h2 className="text-[20px] font-semibold tracking-tight text-foreground">
                  Verify Security Password
                </h2>
              </div>

              <Input
                type="password"
                autoComplete="current-password"
                autoFocus
                placeholder="Current Security Password"
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  setError(null);
                }}
                disabled={busy}
                className="h-12 rounded-2xl text-[15px]"
              />

              {error ? (
                <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                  {error}
                </p>
              ) : null}

              <Button
                type="submit"
                disabled={!currentPassword.trim() || busy}
                className="w-full h-11 rounded-full bg-theme-btn text-white text-[14.5px] font-semibold cursor-pointer"
              >
                Continue
              </Button>
            </form>
          ) : step === "current-pin" ? (
            <div className="space-y-3">
              <div className="text-center space-y-1">
                <h2 className="text-[20px] font-semibold tracking-tight text-foreground">Current PIN</h2>
                <p className="text-[13.5px] text-muted-foreground">
                  {busy ? "Verifying your PIN…" : "Enter your current 6-digit Payment PIN."}
                </p>
              </div>
              <PinPad
                value={currentPin}
                onChange={(val) => {
                  setCurrentPin(val);
                  if (val.length > 0) setError(null);
                }}
                onComplete={(pin) => void handleCurrentPinComplete(pin)}
                onEscape={() => !busy && onClose()}
                error={error}
                disabled={busy}
                compact
              />
            </div>
          ) : step === "reset-method" ? (
            <div className="space-y-5">
              <div className="text-center space-y-1.5">
                <div className="mx-auto grid size-11 place-items-center rounded-2xl bg-muted/60 text-foreground mb-2">
                  <ShieldCheck className="size-5" />
                </div>
                <h2 className="text-[20px] font-semibold tracking-tight text-foreground">
                  Verify it&apos;s you
                </h2>
              </div>

              {error ? (
                <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                  {error}
                </p>
              ) : null}

              <div className="space-y-2.5">
                {hasPasskey ? (
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResetWithPasskey()}
                    className="w-full h-12 rounded-full bg-theme-btn text-white text-[14.5px] font-semibold cursor-pointer"
                  >
                    {busy ? (
                      <Loader2 className="size-4 animate-spin mr-1.5" />
                    ) : (
                      <Fingerprint className="size-4 mr-1.5" />
                    )}
                    Verify with Passkey
                  </Button>
                ) : null}
                {!hasPasskey ? (
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSendResetOtp()}
                    className="w-full h-12 rounded-full bg-theme-btn text-white text-[14.5px] font-semibold cursor-pointer"
                  >
                    {busy ? <Loader2 className="size-4 animate-spin mr-1.5" /> : <Mail className="size-4 mr-1.5" />}
                    {userEmail ? `Email code to ${userEmail}` : "Send Email verification code"}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : step === "reset-otp" ? (
            <form onSubmit={handleResetOtpContinue} className="space-y-5">
              <div className="text-center space-y-1.5">
                <h2 className="text-[20px] font-semibold tracking-tight text-foreground">
                  Enter Email Code
                </h2>
                <p className="text-[13.5px] text-muted-foreground text-pretty">
                  Enter the 6-digit code sent to {userEmail ?? "your email"}.
                </p>
              </div>

              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={6}
                placeholder="000000"
                value={resetOtp}
                onChange={(e) => {
                  setResetOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
                  setError(null);
                }}
                aria-label="6-digit email verification code"
                className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center fazer-mono text-[22px] font-semibold tracking-[0.35em] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />

              {error ? (
                <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                  {error}
                </p>
              ) : null}

              <Button
                type="submit"
                disabled={resetOtp.replace(/\D/g, "").length !== 6 || busy}
                className="w-full h-11 rounded-full bg-theme-btn text-white text-[14.5px] font-semibold cursor-pointer"
              >
                Continue
              </Button>
            </form>
          ) : step === "new-pin" ? (
            <div className="space-y-3">
              <div className="text-center space-y-1">
                <h2 className="text-[20px] font-semibold tracking-tight text-foreground">New PIN</h2>
                <p className="text-[13.5px] text-muted-foreground">
                  Choose a 6-digit PIN to authorize transfers.
                </p>
              </div>
              <PinPad
                value={newPin}
                onChange={(val) => {
                  setNewPin(val);
                  if (val.length > 0) setError(null);
                }}
                onComplete={handleNewPinComplete}
                onEscape={() => !busy && onClose()}
                error={error}
                disabled={busy}
                compact
              />
            </div>
          ) : (
            <div ref={setConfirmEl} className="space-y-3">
              <div className="text-center space-y-1">
                <h2 className="text-[20px] font-semibold tracking-tight text-foreground">Re-enter Again</h2>
                <p className="text-[13.5px] text-muted-foreground">
                  {busy ? "Saving your Payment PIN…" : "Enter your new 6-digit PIN again to confirm."}
                </p>
              </div>
              <PinPad
                value={confirmPin}
                onChange={(val) => {
                  setConfirmPin(val);
                  if (val.length > 0) setError(null);
                }}
                onComplete={(pin) => void handleConfirmPinComplete(pin)}
                onEscape={() => !busy && onClose()}
                error={error}
                disabled={busy || confirmBlocked}
                compact
              />
            </div>
          )}
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
