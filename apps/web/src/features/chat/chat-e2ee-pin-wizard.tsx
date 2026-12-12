"use client";

import { useCallback, useEffect, useState } from "react";
import { motion } from "motion/react";
import { ArrowLeft, Check, Eye, EyeOff, Loader2, Lock, ShieldAlert, X } from "lucide-react";
import { DrawerPortal } from "@/components/drawer-shell";
import { WizardFooter } from "@/components/wizard-footer";
import { useChat } from "./chat-context";
import { cn } from "@/lib/utils";

export type E2eeWizardMode = "setup" | "unlock" | "reset" | "change";

export interface ChatE2eePinWizardProps {
  isOpen: boolean;
  mode: E2eeWizardMode;
  onClose?: () => void;
  onDone?: () => void;
}

export function ChatE2eePinWizard({
  isOpen,
  mode: initialMode,
  onClose,
  onDone,
}: ChatE2eePinWizardProps) {
  const { setupE2eePin, unlockE2eePin, changeE2eePin, resetE2eePin } = useChat();
  const [overrideMode, setOverrideMode] = useState<"reset" | null>(null);
  const [step, setStep] = useState<"entry" | "confirm_save">("entry");
  const [hasSavedPin, setHasSavedPin] = useState(false);
  const [showPinPreview, setShowPinPreview] = useState(false);
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeMode: E2eeWizardMode = initialMode === "change" ? "change" : (overrideMode ?? initialMode);
  const needsConfirm = activeMode === "setup" || activeMode === "reset" || activeMode === "change";

  const title =
    activeMode === "setup"
      ? "Set Chat PIN"
      : activeMode === "unlock"
        ? "Unlock Encrypted Chat"
        : activeMode === "change"
          ? "Change Chat PIN"
          : "Reset Chat Keys";

  const headerTitle = step === "confirm_save" ? "Save Your Chat PIN" : title;

  const handleClose = useCallback(() => {
    if (busy) return;
    setPin("");
    setConfirmPin("");
    setError(null);
    setOverrideMode(null);
    setStep("entry");
    setHasSavedPin(false);
    setShowPinPreview(false);
    onClose?.();
  }, [busy, onClose]);

  useEffect(() => {
    if (!isOpen || !onClose) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose, handleClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!/^\d{6}$/.test(pin)) {
      setError("Enter a 6-digit numeric PIN.");
      return;
    }
    if (needsConfirm && pin !== confirmPin) {
      setError("PINs do not match.");
      return;
    }
    if (needsConfirm && step === "entry") {
      setHasSavedPin(false);
      setShowPinPreview(false);
      setStep("confirm_save");
      return;
    }
    if (needsConfirm && step === "confirm_save" && !hasSavedPin) {
      setError("Confirm that you saved your Chat PIN first.");
      return;
    }

    setBusy(true);
    try {
      const res =
        activeMode === "setup"
          ? await setupE2eePin(pin)
          : activeMode === "unlock"
            ? await unlockE2eePin(pin)
            : activeMode === "change"
              ? await changeE2eePin(pin)
              : await resetE2eePin(pin);

      if (!res.ok) {
        setError(res.error ?? "Operation failed.");
        return;
      }

      setPin("");
      setConfirmPin("");
      setError(null);
      setOverrideMode(null);
      setStep("entry");
      setHasSavedPin(false);
      setShowPinPreview(false);
      if (onDone) {
        onDone();
      } else {
        onClose?.();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={handleClose} zIndex="z-[110]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={headerTitle}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
          {step === "confirm_save" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setStep("entry");
                setHasSavedPin(false);
                setShowPinPreview(false);
                setError(null);
              }}
              className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0 disabled:opacity-40"
              aria-label="Back"
            >
              <ArrowLeft className="size-4 stroke-[2.2]" />
            </button>
          ) : activeMode === "reset" && initialMode === "unlock" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setOverrideMode(null);
                setStep("entry");
                setHasSavedPin(false);
                setShowPinPreview(false);
                setPin("");
                setConfirmPin("");
                setError(null);
              }}
              className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0 disabled:opacity-40"
              aria-label="Back"
            >
              <ArrowLeft className="size-4 stroke-[2.2]" />
            </button>
          ) : (
            <div className="size-8 shrink-0" />
          )}

          <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center flex items-center gap-1.5">
            {step === "confirm_save" ? (
              <ShieldAlert className="size-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Lock className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {headerTitle}
          </h2>

          {onClose ? (
            <button
              type="button"
              onClick={handleClose}
              disabled={busy}
              className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0 disabled:opacity-40"
              aria-label="Close"
            >
              <X className="size-4" />
            </button>
          ) : (
            <div className="size-8 shrink-0" />
          )}
        </div>

        <form id="chat-e2ee-pin-form" onSubmit={handleSubmit} className="flex-1 min-h-0 overflow-y-auto thin-scrollbar p-5 sm:p-6 space-y-4">
          {step === "confirm_save" ? (
            <>
              <div className="rounded-2xl bg-muted/40 border border-border p-4 space-y-3">
                <p className="text-[14px] font-semibold text-foreground">
                  Write down your Chat PIN
                </p>
                <p className="text-[13px] text-muted-foreground leading-relaxed">
                  Save this PIN somewhere safe. Fazer cannot recover it. If you forget it and reset later, all previous encrypted chats will be permanently deleted. Activity payments stay safe.
                </p>
                <div className="rounded-xl bg-card border border-border/70 px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-[12px] text-muted-foreground shrink-0">Your PIN</span>
                    <span className="fazer-mono text-[16px] font-semibold tracking-[0.25em] text-foreground">
                      {showPinPreview ? pin : "••••••"}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowPinPreview((v) => !v)}
                    className="size-8 rounded-full hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                    aria-label={showPinPreview ? "Hide PIN" : "Show PIN"}
                  >
                    {showPinPreview ? (
                      <EyeOff className="size-4" />
                    ) : (
                      <Eye className="size-4" />
                    )}
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-3 px-1 py-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={hasSavedPin}
                  onChange={(e) => {
                    setHasSavedPin(e.target.checked);
                    setError(null);
                  }}
                  disabled={busy}
                  className="sr-only"
                />
                <span
                  className={cn(
                    "size-5 rounded-md border flex items-center justify-center shrink-0 transition-colors",
                    hasSavedPin
                      ? "bg-theme-btn border-transparent text-white"
                      : "bg-card border-border text-transparent",
                  )}
                >
                  <Check className="size-3.5 stroke-[3]" />
                </span>
                <span className="text-[13.5px] font-medium text-foreground">
                  Yes, I saved my Chat PIN
                </span>
              </label>

              {error ? (
                <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                  {error}
                </p>
              ) : null}

            </>
          ) : (
            <>
              <p className="text-[13.5px] text-muted-foreground leading-relaxed">
                {activeMode === "setup"
                  ? "Secures your encrypted chat backup across devices."
                  : activeMode === "unlock"
                    ? "Enter your 6-digit PIN to decrypt messages on this device."
                    : activeMode === "change"
                      ? "Re-encrypts your key backup with a new PIN. Chat history stays intact."
                      : "Creates a new key and permanently deletes old encrypted chats. Activity payments stay safe."}
              </p>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label className="text-[12.5px] font-medium text-muted-foreground">
                    {activeMode === "unlock" ? "6-digit Chat PIN" : "New 6-digit Chat PIN"}
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={6}
                    value={pin}
                    onChange={(e) => {
                      setPin(e.target.value.replace(/\D/g, "").slice(0, 6));
                      setError(null);
                    }}
                    placeholder="••••••"
                    disabled={busy}
                    className="w-full h-12 px-4 rounded-2xl bg-muted/40 border border-border text-center text-[20px] fazer-mono tracking-[0.45em] text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:border-foreground/40 transition-colors"
                  />
                </div>

                {needsConfirm ? (
                  <div className="space-y-1.5">
                    <label className="text-[12.5px] font-medium text-muted-foreground">Confirm 6-digit PIN</label>
                    <input
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={6}
                      value={confirmPin}
                      onChange={(e) => {
                        setConfirmPin(e.target.value.replace(/\D/g, "").slice(0, 6));
                        setError(null);
                      }}
                      placeholder="••••••"
                      disabled={busy}
                      className="w-full h-12 px-4 rounded-2xl bg-muted/40 border border-border text-center text-[20px] fazer-mono tracking-[0.45em] text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:border-foreground/40 transition-colors"
                    />
                  </div>
                ) : null}
              </div>

              {error ? (
                <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                  {error}
                </p>
              ) : null}

            </>
          )}

        </form>

        <WizardFooter className="w-full">
          <button
            type="submit"
            form="chat-e2ee-pin-form"
            disabled={step === "confirm_save" ? (busy || !hasSavedPin) : (busy || pin.length !== 6 || (needsConfirm && confirmPin.length !== 6))}
            className={cn(
              "w-full h-12 rounded-full font-semibold text-[15px] flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer shadow-none! [box-shadow:none]!",
              step === "confirm_save" && activeMode === "reset"
                ? "bg-destructive text-white hover:opacity-90 disabled:opacity-40"
                : "bg-theme-btn text-white hover:opacity-95 disabled:opacity-40",
            )}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {step === "confirm_save"
              ? (activeMode === "setup"
                  ? "Enable Encrypted Chat"
                  : activeMode === "change"
                    ? "Update Chat PIN"
                    : "Reset & Clear Old Chats")
              : (activeMode === "unlock" ? "Unlock Chat" : "Continue")}
          </button>

          {step !== "confirm_save" && activeMode === "unlock" ? (
            <button
              type="button"
              onClick={() => {
                setOverrideMode("reset");
                setStep("entry");
                setHasSavedPin(false);
                setShowPinPreview(false);
                setPin("");
                setConfirmPin("");
                setError(null);
              }}
              className="mt-2 text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            >
              Forgot PIN? Reset Chat
            </button>
          ) : null}

          {onClose ? (
            <button
              type="button"
              onClick={handleClose}
              disabled={busy}
              className="mt-1 w-full h-10 text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-40"
            >
              Cancel
            </button>
          ) : null}
        </WizardFooter>
      </motion.div>
    </DrawerPortal>
  );
}
