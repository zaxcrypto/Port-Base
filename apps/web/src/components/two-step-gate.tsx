"use client";

import { Check, Copy, Eye, EyeOff, Loader2, LogOut } from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BlurredHomeSkeleton } from "@/components/mfa-lock-gate";

type GateView = "password" | "forgot" | "reset" | "done";

/**
 * The Two-Step Verification login gate: a Telegram-inspired single-task sheet shown after email/Google
 * sign-in when the account's login password hasn't passed yet. Password first, the public hint under it,
 * and "Forgot password?" recovery through the bound Telegram account (a fresh 6-digit OTP) or the
 * one-time backup recovery code - never email. A wrong guess never locks the input; the sheet shakes,
 * clears the field, and stays ready. Logging out is always one tap away.
 */
export function TwoStepGate({
  hint,
  telegramUsername,
  onUnlocked,
  onLogout,
}: {
  hint: string | null;
  telegramUsername: string | null;
  onUnlocked: () => Promise<void> | void;
  onLogout: () => Promise<void> | void;
}) {
  const [view, setView] = useState<GateView>("password");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shakeKey, setShakeKey] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Recovery state
  const [recoveryMode, setRecoveryMode] = useState<"telegram" | "backup">("telegram");
  const [otp, setOtp] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpSending, setOtpSending] = useState(false);
  const [backupCode, setBackupCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPasswordConfirm, setNewPasswordConfirm] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newRecoveryCode, setNewRecoveryCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savedChecked, setSavedChecked] = useState(false);

  const fail = useCallback((message: string) => {
    setError(message);
    setPassword("");
    setShakeKey((k) => k + 1);
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, [view]);

  const submitPassword = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (busy || password.length === 0) return;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/auth/2sv/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password }),
        });
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        if (!res.ok) {
          fail(body?.error?.message ?? "Incorrect password. Try again.");
          return;
        }
        await onUnlocked();
      } catch {
        fail("Connection error. Please try again.");
      } finally {
        setBusy(false);
      }
    },
    [busy, password, fail, onUnlocked],
  );

  const sendRecoveryOtp = useCallback(async () => {
    if (otpSending) return;
    setOtpSending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/2sv/forgot", { method: "POST" });
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? "Couldn't send the Telegram code. Try again.");
        return;
      }
      setOtpSent(true);
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setOtpSending(false);
    }
  }, [otpSending]);

  const openForgot = useCallback(() => {
    setError(null);
    setView("forgot");
    setRecoveryMode(telegramUsername ? "telegram" : "backup");
    if (telegramUsername && !otpSent) void sendRecoveryOtp();
  }, [telegramUsername, otpSent, sendRecoveryOtp]);

  // Step 1 of recovery: confirm the Telegram OTP or backup code is right before asking for a new
  // password. The check consumes nothing - the reset re-verifies and consumes at the end.
  const verifyRecovery = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (busy) return;
      const payload: Record<string, string> = {};
      if (recoveryMode === "telegram") payload.otp = otp.trim();
      else payload.recoveryCode = backupCode.trim();
      if ((recoveryMode === "telegram" && payload.otp.length !== 6) || (recoveryMode === "backup" && payload.recoveryCode.length < 6)) {
        setError(recoveryMode === "telegram" ? "Enter the 6-digit code from Telegram." : "Enter your backup recovery code.");
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/auth/2sv/reset/check", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        if (!res.ok) {
          setError(body?.error?.message ?? "That code didn't work. Try again.");
          if (recoveryMode === "telegram") setOtp("");
          else setBackupCode("");
          return;
        }
        setError(null);
        setView("reset");
      } catch {
        setError("Connection error. Please try again.");
      } finally {
        setBusy(false);
      }
    },
    [busy, recoveryMode, otp, backupCode],
  );

  const submitReset = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (busy) return;
      if (newPassword.length < 8) {
        setError("Use at least 8 characters for the new password.");
        return;
      }
      if (newPassword !== newPasswordConfirm) {
        setError("The passwords don't match.");
        return;
      }
      const payload: Record<string, string> = { password: newPassword };
      if (recoveryMode === "telegram") payload.otp = otp.trim();
      else payload.recoveryCode = backupCode.trim();
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/auth/2sv/reset", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => null)) as
          | { error?: { message?: string }; recoveryCode?: string }
          | null;
        if (!res.ok) {
          setError(body?.error?.message ?? "Reset failed. Try again.");
          if (recoveryMode === "telegram") setOtp("");
          else setBackupCode("");
          // Server-side failures here are about the code (expired, consumed, locked) - the password
          // rules already passed locally - so step back to the code entry.
          setView("forgot");
          return;
        }
        if (typeof body?.recoveryCode === "string") {
          setNewRecoveryCode(body.recoveryCode);
          setView("done");
          return;
        }
        await onUnlocked();
      } catch {
        setError("Connection error. Please try again.");
      } finally {
        setBusy(false);
      }
    },
    [busy, newPassword, newPasswordConfirm, recoveryMode, otp, backupCode, onUnlocked],
  );

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  const copyRecoveryCode = async () => {
    if (!newRecoveryCode) return;
    try {
      await navigator.clipboard.writeText(newRecoveryCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard unavailable - the code stays visible for manual copying
    }
  };

  const subtitle =
    view === "password"
      ? "Enter your login password to continue."
      : view === "forgot"
        ? "Reset your login password."
        : view === "reset"
          ? "Choose a new login password."
          : "Your password was reset. Save your new backup recovery code - it's shown once.";

  return (
    <div data-testid="two-step-gate" className="fixed inset-0 z-[200] flex flex-col justify-end items-center">
      <BlurredHomeSkeleton />

      {/* Top-right Log out pill - always reachable, even while locked out */}
      <div className="fixed top-4 right-4 sm:top-6 sm:right-6 z-20">
        <button
          type="button"
          onClick={() => void handleLogout()}
          disabled={loggingOut}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] text-[13px] font-semibold transition-all active:scale-95 cursor-pointer disabled:opacity-50"
        >
          <LogOut className="size-3.5" />
          <span>{loggingOut ? "Logging out…" : "Log out"}</span>
        </button>
      </div>

      <div className="relative z-10 mx-auto flex w-full max-w-[1380px] justify-center px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12">
        <div className="hidden w-[76px] xl:w-[252px] shrink-0 md:block" aria-hidden="true" />
        <div className="min-w-0 flex-1 flex justify-center">
          {/* CSS-keyframe entrance (`.fazer-sheet-enter`): wall-clock timeline driven, so the
              sheet is never stranded off-screen when rAF is throttled in a backgrounded tab. */}
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Two-Step Verification"
            className="fazer-sheet-enter relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
          >
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            <div className="relative flex flex-col items-center px-6 pt-6 pb-2 text-center">
              <h1 className="text-[19px] font-semibold tracking-tight text-foreground">Two-Step Verification</h1>
              <p className="text-[13px] text-muted-foreground mt-0.5">{subtitle}</p>
            </div>

            <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] overflow-y-auto">
              <div key={view} className="fazer-fade-in">
              {view === "password" ? (
                <form onSubmit={submitPassword} className="space-y-3.5">
                  <motion.div
                    key={shakeKey}
                    initial={shakeKey > 0 ? { x: 0 } : false}
                    animate={shakeKey > 0 ? { x: [0, -8, 8, -5, 5, 0] } : undefined}
                    transition={{ duration: 0.32 }}
                    className="relative"
                  >
                    <input
                      ref={inputRef}
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (error) setError(null);
                      }}
                      placeholder="Login password"
                      autoComplete="current-password"
                      disabled={busy}
                      aria-label="Login password"
                      className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 pr-12 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute inset-y-0 right-3.5 flex items-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="size-4.5" /> : <Eye className="size-4.5" />}
                    </button>
                  </motion.div>
                  {hint ? (
                    <p className="text-[12.5px] text-muted-foreground/90 text-center">
                      Hint: <span className="font-medium">{hint}</span>
                    </p>
                  ) : null}
                  {error ? (
                    <p role="alert" className="text-[13px] text-destructive text-center">
                      {error}
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    disabled={busy || password.length === 0}
                    className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {busy ? <Loader2 className="size-4.5 animate-spin" /> : null}
                    {busy ? "Checking…" : "Continue"}
                  </button>
                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={openForgot}
                      disabled={busy}
                      className="text-[13.5px] font-medium text-primary hover:underline cursor-pointer disabled:opacity-50"
                    >
                      Forgot password?
                    </button>
                  </div>
                </form>
              ) : view === "done" && newRecoveryCode ? (
                <div className="space-y-4">
                  <div className="rounded-2xl border border-border bg-muted/40 p-4 text-center">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground mb-2">
                      Backup recovery code
                    </p>
                    <p className="fazer-mono text-[17px] font-semibold tracking-[0.12em] text-foreground select-all">
                      {newRecoveryCode}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyRecoveryCode()}
                    className="w-full h-11 rounded-full bg-muted hover:bg-muted/70 text-foreground text-[14px] font-semibold transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
                  >
                    {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
                    {copied ? "Copied" : "Copy code"}
                  </button>
                  <label className="flex items-start gap-2.5 cursor-pointer select-none px-1">
                    <input
                      type="checkbox"
                      checked={savedChecked}
                      onChange={(e) => setSavedChecked(e.target.checked)}
                      className="mt-0.5 size-4 rounded accent-[#33b7dd]"
                    />
                    <span className="text-[13px] text-muted-foreground leading-snug">
                      I saved this code somewhere safe. It&apos;s the only way back in if I lose Telegram.
                    </span>
                  </label>
                  <button
                    type="button"
                    disabled={!savedChecked}
                    onClick={() => void onUnlocked()}
                    className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Continue
                  </button>
                </div>
              ) : view === "forgot" ? (
                <form onSubmit={verifyRecovery} className="space-y-3.5">
                  {/* Recovery method switcher - Telegram OTP primary, backup code fallback */}
                  <div className="grid grid-cols-2 gap-1.5 rounded-full bg-muted/60 p-1">
                    <button
                      type="button"
                      onClick={() => {
                        setRecoveryMode("telegram");
                        setError(null);
                        if (!otpSent) void sendRecoveryOtp();
                      }}
                      className={`h-9 rounded-full text-[13px] font-semibold transition-all cursor-pointer ${
                        recoveryMode === "telegram" ? "bg-card shadow-xs text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      Telegram code
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRecoveryMode("backup");
                        setError(null);
                      }}
                      className={`h-9 rounded-full text-[13px] font-semibold transition-all cursor-pointer ${
                        recoveryMode === "backup" ? "bg-card shadow-xs text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      Backup code
                    </button>
                  </div>

                  {recoveryMode === "telegram" ? (
                    <div className="space-y-2">
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={otp}
                        onChange={(e) => {
                          setOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
                          if (error) setError(null);
                        }}
                        placeholder="6-digit Telegram code"
                        aria-label="6-digit Telegram code"
                        className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center fazer-mono text-[20px] font-semibold tracking-[0.35em] text-foreground placeholder:text-muted-foreground/40 placeholder:text-[14px] placeholder:tracking-normal placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                      <p className="text-[12.5px] text-muted-foreground text-center">
                        {otpSent
                          ? `Code sent to your Telegram${telegramUsername ? ` (@${telegramUsername})` : ""}.`
                          : otpSending
                            ? "Sending the code to your Telegram…"
                            : "Couldn't send the code yet."}{" "}
                        <button
                          type="button"
                          onClick={() => void sendRecoveryOtp()}
                          disabled={otpSending}
                          className="font-medium text-primary hover:underline cursor-pointer disabled:opacity-50"
                        >
                          Resend
                        </button>
                      </p>
                    </div>
                  ) : (
                    <input
                      type="text"
                      autoComplete="off"
                      value={backupCode}
                      onChange={(e) => {
                        setBackupCode(e.target.value.toUpperCase());
                        if (error) setError(null);
                      }}
                      placeholder="XXXX-XXXX-XXXX-XXXX"
                      aria-label="Backup recovery code"
                      className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center fazer-mono text-[16px] font-semibold tracking-[0.18em] text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                  )}

                  {error ? (
                    <p role="alert" className="text-[13px] text-destructive text-center">
                      {error}
                    </p>
                  ) : null}

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {busy ? <Loader2 className="size-4.5 animate-spin" /> : null}
                    {busy ? "Verifying…" : "Verify"}
                  </button>
                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setView("password");
                        setError(null);
                      }}
                      disabled={busy}
                      className="text-[13.5px] font-medium text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-50"
                    >
                      Back to sign-in
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={submitReset} className="space-y-3.5">
                  <div className="relative">
                    <input
                      type={showNewPassword ? "text" : "password"}
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (error) setError(null);
                      }}
                      placeholder="New login password (8+ characters)"
                      autoComplete="new-password"
                      aria-label="New login password"
                      className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 pr-12 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((v) => !v)}
                      aria-label={showNewPassword ? "Hide new password" : "Show new password"}
                      className="absolute inset-y-0 right-3.5 flex items-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    >
                      {showNewPassword ? <EyeOff className="size-4.5" /> : <Eye className="size-4.5" />}
                    </button>
                  </div>
                  <input
                    type={showNewPassword ? "text" : "password"}
                    value={newPasswordConfirm}
                    onChange={(e) => {
                      setNewPasswordConfirm(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Confirm new password"
                    autoComplete="new-password"
                    aria-label="Confirm new password"
                    className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />

                  {error ? (
                    <p role="alert" className="text-[13px] text-destructive text-center">
                      {error}
                    </p>
                  ) : null}

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {busy ? <Loader2 className="size-4.5 animate-spin" /> : null}
                    {busy ? "Resetting…" : "Reset password"}
                  </button>
                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setView("password");
                        setError(null);
                      }}
                      disabled={busy}
                      className="text-[13.5px] font-medium text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-50"
                    >
                      Back to sign-in
                    </button>
                  </div>
                </form>
              )}
              </div>
            </div>
          </div>
        </div>
        <div className="hidden w-[310px] xl:w-[340px] shrink-0 lg:block" aria-hidden="true" />
      </div>
    </div>
  );
}
