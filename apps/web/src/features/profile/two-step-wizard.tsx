"use client";

import { Check, Copy, Eye, EyeOff, Loader2, Send } from "lucide-react";
import { useCallback, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { QrCode } from "@/components/qr-code";
import { copyTextReliable } from "@/components/receive-drawer";
import { ApprovalPrompt } from "@/components/approval-prompt";
import { ApiError } from "@/lib/api/client";
import { fetchWithMfaStepUp } from "@/lib/mfa-step-up-bus";
import { ApprovalStopped, useApproval } from "@/lib/use-approval";
import { requestSessionRefresh } from "@/lib/session-state";
import { ProfileWizardSheet } from "./profile-wizard-sheet";

type View =
  | "overview"
  | "setup-password"
  | "telegram-link"
  | "backup-code"
  | "change-password"
  | "relink-password"
  | "regenerate-password"
  | "disable";

/**
 * The Two-Step Verification setup & manage sheet. Setup is three single-task steps - password, connect
 * Telegram (deep-link button everywhere, QR on desktop, OTP right below), then the one-time backup
 * recovery code - and manage covers change password/hint, re-link Telegram, regenerate the backup code,
 * and disable (current password + a fresh Telegram OTP), matching Telegram's own cloud-password model.
 */
export function TwoStepWizard({
  isOpen,
  onClose,
  enabled,
  onStatusChanged,
}: {
  isOpen: boolean;
  onClose: () => void;
  enabled: boolean;
  onStatusChanged: () => void;
}) {
  const approver = useApproval();
  const [view, setView] = useState<View>("overview");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Setup step 1
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [hint, setHint] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // Telegram link step (setup + relink)
  const [deepLink, setDeepLink] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [linkPurpose, setLinkPurpose] = useState<"setup" | "relink">("setup");
  const [resending, setResending] = useState(false);
  const [qrPulseKey, setQrPulseKey] = useState(0);

  // Backup code step
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savedChecked, setSavedChecked] = useState(false);
  const [backupOrigin, setBackupOrigin] = useState<"setup" | "regenerate">("setup");

  // Manage inputs
  const [currentPassword, setCurrentPassword] = useState("");
  const [disableOtp, setDisableOtp] = useState("");
  const [disableOtpSent, setDisableOtpSent] = useState(false);

  const reset = useCallback(() => {
    setView(enabled ? "overview" : "setup-password");
    setBusy(false);
    setError(null);
    setPassword("");
    setPasswordConfirm("");
    setHint("");
    setShowPassword(false);
    setDeepLink(null);
    setQrPulseKey(0);
    setOtp("");
    setLinkPurpose("setup");
    setRecoveryCode(null);
    setCopied(false);
    setSavedChecked(false);
    setCurrentPassword("");
    setDisableOtp("");
    setDisableOtpSent(false);
  }, [enabled]);

  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) reset();
  }

  async function post(url: string, payload: Record<string, unknown>, opts: { stepUpScope?: "security" } = {}): Promise<Record<string, unknown>> {
    const init: RequestInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    };
    const res = opts.stepUpScope
      ? await fetchWithMfaStepUp(url, init, opts.stepUpScope, "Confirm Login Protection Change")
      : await fetch(url, init);
    const body = (await res.json().catch(() => null)) as
      | (Record<string, unknown> & { error?: { code?: string; message?: string } })
      | null;
    if (!res.ok) {
      const code = typeof body?.error?.code === "string" ? body.error.code : "INTERNAL";
      throw new ApiError(res.status, code as ConstructorParameters<typeof ApiError>[1], body?.error?.message ?? "Something went wrong. Try again.");
    }
    return body ?? {};
  }

  /** Step 1 → start setup: validates locally, then mints the deep-link token server-side. */
  const startSetup = async () => {
    if (password.length < 8) {
      setError("Use at least 8 characters.");
      return;
    }
    if (password !== passwordConfirm) {
      setError("The passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = await approver.run({ type: "two_step_setup" }, (approval) =>
        post(
          "/api/auth/2sv/setup/start",
          { password, ...(hint.trim() ? { hint: hint.trim() } : {}), ...(approval ? { approval } : {}) },
          { stepUpScope: "security" },
        ),
      );
      if (typeof body.deepLink !== "string") throw new Error("Unexpected response from Fazer.");
      setDeepLink(body.deepLink);
      setLinkPurpose("setup");
      setView("telegram-link");
    } catch (err) {
      if (!(err instanceof ApprovalStopped && err.reason === "cancelled")) {
        setError(err instanceof Error ? err.message : "Couldn't start setup. Try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  /** Re-link start: verify the current password, then mint the deep-link token. */
  const startRelink = async () => {
    if (!currentPassword) return;
    setBusy(true);
    setError(null);
    try {
      const loginPassword = currentPassword;
      const body = await approver.run({ type: "two_step_setup" }, (approval) =>
        post("/api/auth/2sv/relink/start", {
          password: loginPassword,
          ...(approval ? { approval } : {}),
        }),
      );
      if (typeof body.deepLink !== "string") throw new Error("Unexpected response from Fazer.");
      setDeepLink(body.deepLink);
      setLinkPurpose("relink");
      setCurrentPassword("");
      setView("telegram-link");
    } catch (err) {
      if (!(err instanceof ApprovalStopped && err.reason === "cancelled")) {
        setError(err instanceof Error ? err.message : "Couldn't start re-linking. Try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  const resendOtp = async () => {
    if (resending) return;
    setResending(true);
    setError(null);
    try {
      await post("/api/auth/2sv/setup/resend", {});
      toast.success("A new code was sent to your Telegram.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't resend the code.");
    } finally {
      setResending(false);
    }
  };

  /** Telegram step → complete: verify the OTP, finish setup/re-link atomically. */
  const completeLink = async () => {
    if (otp.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const body = await post("/api/auth/2sv/setup/complete", { otp });
      if (linkPurpose === "setup") {
        if (typeof body.recoveryCode !== "string") throw new Error("Unexpected response from Fazer.");
        setRecoveryCode(body.recoveryCode);
        setBackupOrigin("setup");
        setView("backup-code");
      } else {
        toast.success("Telegram re-linked.");
        onStatusChanged();
        requestSessionRefresh();
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Incorrect code. Try again.");
      setOtp("");
    } finally {
      setBusy(false);
    }
  };

  const finishSetup = () => {
    toast.success("Two-Step Verification is on.");
    onStatusChanged();
    requestSessionRefresh();
    onClose();
  };

  const submitChangePassword = async () => {
    // The new password is optional in manage mode: leaving it empty changes only the hint.
    if (password.length > 0 && password.length < 8) {
      setError("Use at least 8 characters for the new password.");
      return;
    }
    if (password !== passwordConfirm) {
      setError("The passwords don't match.");
      return;
    }
    if (!password && !hint.trim()) {
      setError("Enter a new password, a new hint, or both.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/2sv/password", {
        currentPassword,
        ...(password ? { newPassword: password } : {}),
        hint: hint.trim(),
      });
      toast.success(password ? "Login password changed." : "Password hint updated.");
      onStatusChanged();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change the password.");
      setCurrentPassword("");
    } finally {
      setBusy(false);
    }
  };

  const submitRegenerate = async () => {
    if (!currentPassword) return;
    setBusy(true);
    setError(null);
    try {
      const body = await post("/api/auth/2sv/backup-code", { password: currentPassword });
      if (typeof body.recoveryCode !== "string") throw new Error("Unexpected response from Fazer.");
      setRecoveryCode(body.recoveryCode);
      setBackupOrigin("regenerate");
      setCurrentPassword("");
      setView("backup-code");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't regenerate the code.");
      setCurrentPassword("");
    } finally {
      setBusy(false);
    }
  };

  /** Disable phase one: verify the password, which also triggers the Telegram OTP. */
  const requestDisableOtp = async () => {
    if (!currentPassword) return;
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/2sv/disable", { password: currentPassword });
      setDisableOtpSent(true);
      toast.success("Confirmation code sent to your Telegram.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start disabling.");
      setCurrentPassword("");
    } finally {
      setBusy(false);
    }
  };

  const submitDisable = async () => {
    if (disableOtp.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/2sv/disable", { password: currentPassword, otp: disableOtp });
      toast.success("Two-Step Verification is off.");
      onStatusChanged();
      requestSessionRefresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Incorrect code. Try again.");
      setDisableOtp("");
    } finally {
      setBusy(false);
    }
  };

  const copyCode = async () => {
    if (!recoveryCode) return;
    try {
      await navigator.clipboard.writeText(recoveryCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard unavailable - the code stays visible for manual copying
    }
  };

  const passwordInput = (
    value: string,
    onChange: (v: string) => void,
    opts: { placeholder: string; label: string; visible: boolean; toggle: () => void; autoComplete?: string },
  ) => (
    <div className="relative">
      <input
        type={opts.visible ? "text" : "password"}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          if (error) setError(null);
        }}
        placeholder={opts.placeholder}
        autoComplete={opts.autoComplete ?? "off"}
        aria-label={opts.label}
        className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 pr-12 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
      />
      <button
        type="button"
        onClick={opts.toggle}
        aria-label={opts.visible ? "Hide password" : "Show password"}
        className="absolute inset-y-0 right-3.5 flex items-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
      >
        {opts.visible ? <EyeOff className="size-4.5" /> : <Eye className="size-4.5" />}
      </button>
    </div>
  );

  const errorText = error ? (
    <p role="alert" className="text-[13px] text-destructive text-center">
      {error}
    </p>
  ) : null;

  const primaryButton = (label: string, onClick: () => void, disabled: boolean) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      className="w-full h-12 rounded-full bg-theme-btn text-white text-[15px] font-semibold hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
    >
      {busy ? <Loader2 className="size-4.5 animate-spin" /> : null}
      {busy ? "Working…" : label}
    </button>
  );

  const title =
    view === "overview"
      ? "Two-Step Verification"
      : view === "setup-password"
        ? "Create a Login Password"
        : view === "telegram-link"
          ? "Connect Telegram"
          : view === "backup-code"
            ? "Backup Recovery Code"
            : view === "change-password"
              ? "Change Login Password"
              : view === "relink-password"
                ? "Re-Link Telegram"
                : view === "regenerate-password"
                  ? "Regenerate Backup Code"
                  : "Disable Two-Step Verification";

  const footerAction =
    view === "setup-password"
      ? primaryButton("Continue", () => void startSetup(), password.length < 8 || passwordConfirm.length === 0)
      : view === "telegram-link"
        ? primaryButton("Verify code", () => void completeLink(), otp.length !== 6)
        : view === "backup-code" && recoveryCode
          ? backupOrigin === "setup"
            ? primaryButton("Finish setup", finishSetup, !savedChecked)
            : primaryButton(
                "Done",
                () => {
                  onStatusChanged();
                  onClose();
                },
                !savedChecked,
              )
          : view === "change-password"
            ? primaryButton(password ? "Change password" : "Save hint", () => void submitChangePassword(), !currentPassword || (password.length > 0 && password.length < 8) || (!password && !hint.trim()))
            : view === "relink-password"
              ? primaryButton("Continue", () => void startRelink(), !currentPassword)
              : view === "regenerate-password"
                ? primaryButton("Regenerate code", () => void submitRegenerate(), !currentPassword)
                : view === "disable"
                  ? disableOtpSent
                    ? primaryButton("Disable Two-Step Verification", () => void submitDisable(), disableOtp.length !== 6)
                    : primaryButton("Send confirmation code", () => void requestDisableOtp(), !currentPassword)
                  : null;

  return (
    <ProfileWizardSheet
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      footer={footerAction ? <div className="w-full space-y-3">{errorText}{footerAction}</div> : null}
    >
      {view === "overview" ? (
        <div className="space-y-2.5">
          {(
            [
              ["Change password & hint", "change-password"],
              ["Re-link Telegram", "relink-password"],
              ["Regenerate backup code", "regenerate-password"],
              ["Disable Two-Step Verification", "disable"],
            ] as const
          ).map(([label, target]) => (
            <button
              key={target}
              type="button"
              onClick={() => {
                setError(null);
                setView(target);
              }}
              className={`w-full h-12 px-4 rounded-2xl border flex items-center justify-between text-[14.5px] font-semibold transition-all active:scale-[0.99] cursor-pointer ${
                target === "disable"
                  ? "border-destructive/30 text-destructive hover:bg-destructive/5"
                  : "border-border bg-card hover:bg-muted/50 text-foreground"
              }`}
            >
              {label}
              <span aria-hidden="true" className="text-muted-foreground">›</span>
            </button>
          ))}
        </div>
      ) : view === "setup-password" ? (
        <div className="space-y-3.5">
          {passwordInput(password, setPassword, {
            placeholder: "Login password (8+ characters)",
            label: "Login password",
            visible: showPassword,
            toggle: () => setShowPassword((v) => !v),
            autoComplete: "new-password",
          })}
          <input
            type={showPassword ? "text" : "password"}
            value={passwordConfirm}
            onChange={(e) => {
              setPasswordConfirm(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Confirm password"
            autoComplete="new-password"
            aria-label="Confirm password"
            className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <input
            type="text"
            value={hint}
            onChange={(e) => setHint(e.target.value.slice(0, 60))}
            placeholder="Password hint (optional)"
            autoComplete="off"
            aria-label="Password hint"
            className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
      ) : view === "telegram-link" ? (
        <div className="space-y-4">
          <ol className="text-[13.5px] text-muted-foreground leading-relaxed space-y-1.5 list-none">
            <li className="flex gap-2.5"><span className="font-semibold text-foreground shrink-0">1.</span>Open the Fazer Bot in Telegram - you&apos;ll get a 6-digit code.</li>
            <li className="flex gap-2.5"><span className="font-semibold text-foreground shrink-0">2.</span>Enter the code below to finish.</li>
          </ol>
          {deepLink ? (
            <>
              <a
                href={deepLink}
                target="_blank"
                rel="noopener"
                className="w-full h-12 rounded-full bg-[#2AABEE] text-white text-[15px] font-semibold hover:opacity-95 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
              >
                <Send className="size-4.5" />
                Open Fazer Bot
              </a>
              {/* Desktop recovery path: scan with the phone when Telegram Desktop isn't installed */}
              <div className="hidden sm:flex flex-col items-center gap-2 rounded-2xl border border-border/70 bg-muted/30 p-4">
                <button
                  type="button"
                  onClick={() => {
                    const copyPromise = copyTextReliable(deepLink);
                    setQrPulseKey((k) => k + 1);
                    void copyPromise;
                  }}
                  aria-label="Copy Telegram setup link"
                  title="Copy link"
                  className="rounded-xl cursor-pointer active:scale-[0.98] transition-transform"
                >
                  <QrCode value={deepLink} label="Telegram setup link QR code" className="size-40 rounded-xl" pulseKey={qrPulseKey} />
                </button>
                <p className="text-[12px] text-muted-foreground text-center leading-snug">
                  No Telegram on this device? Scan with your phone.
                </p>
              </div>
            </>
          ) : null}
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={otp}
            onChange={(e) => {
              setOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
              if (error) setError(null);
            }}
            placeholder="6-digit code"
            aria-label="6-digit Telegram code"
            className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center fazer-mono text-[20px] font-semibold tracking-[0.35em] text-foreground placeholder:text-muted-foreground/40 placeholder:text-[14px] placeholder:tracking-normal placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <p className="text-[12.5px] text-muted-foreground text-center">
            Didn&apos;t get a code? Open the bot link first, then{" "}
            <button
              type="button"
              onClick={() => void resendOtp()}
              disabled={resending}
              className="font-medium text-primary hover:underline cursor-pointer disabled:opacity-50"
            >
              {resending ? "Sending…" : "resend"}
            </button>
            .
          </p>
        </div>
      ) : view === "backup-code" && recoveryCode ? (
        <div className="space-y-4">
          <p className="text-[13.5px] text-muted-foreground leading-snug">
            {backupOrigin === "setup"
              ? "If you ever lose Telegram access, this one-time code is the only other way back in. It's shown exactly once - store it somewhere safe."
              : "Your new backup recovery code. Any previously saved code no longer works - it's shown exactly once."}
          </p>
          <div className="rounded-2xl border border-border bg-muted/40 p-4 text-center">
            <p className="fazer-mono text-[17px] font-semibold tracking-[0.12em] text-foreground select-all">{recoveryCode}</p>
          </div>
          <button
            type="button"
            onClick={() => void copyCode()}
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
            <span className="text-[13px] text-muted-foreground leading-snug">I saved this code somewhere safe.</span>
          </label>
        </div>
      ) : view === "change-password" ? (
        <div className="space-y-3.5">
          {passwordInput(currentPassword, setCurrentPassword, {
            placeholder: "Current login password",
            label: "Current login password",
            visible: showPassword,
            toggle: () => setShowPassword((v) => !v),
            autoComplete: "current-password",
          })}
          <input
            type={showPassword ? "text" : "password"}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError(null);
            }}
            placeholder="New login password (optional - 8+ characters)"
            autoComplete="new-password"
            aria-label="New login password"
            className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <input
            type={showPassword ? "text" : "password"}
            value={passwordConfirm}
            onChange={(e) => {
              setPasswordConfirm(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Confirm new password"
            autoComplete="new-password"
            aria-label="Confirm new password"
            className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <input
            type="text"
            value={hint}
            onChange={(e) => setHint(e.target.value.slice(0, 60))}
            placeholder="Password hint (optional - leave empty to clear)"
            autoComplete="off"
            aria-label="Password hint"
            className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14.5px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
      ) : view === "relink-password" ? (
        <div className="space-y-3.5">
          {passwordInput(currentPassword, setCurrentPassword, {
            placeholder: "Current login password",
            label: "Current login password",
            visible: showPassword,
            toggle: () => setShowPassword((v) => !v),
            autoComplete: "current-password",
          })}
        </div>
      ) : view === "regenerate-password" ? (
        <div className="space-y-3.5">
          {passwordInput(currentPassword, setCurrentPassword, {
            placeholder: "Current login password",
            label: "Current login password",
            visible: showPassword,
            toggle: () => setShowPassword((v) => !v),
            autoComplete: "current-password",
          })}
        </div>
      ) : view === "disable" ? (
        <div className="space-y-3.5">
          <p className="text-[13.5px] text-muted-foreground leading-snug">
            Disabling removes the login password from sign-in. Confirm with your current password and a code sent to your Telegram.
          </p>
          {passwordInput(currentPassword, setCurrentPassword, {
            placeholder: "Current login password",
            label: "Current login password",
            visible: showPassword,
            toggle: () => setShowPassword((v) => !v),
            autoComplete: "current-password",
          })}
          {disableOtpSent ? (
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={disableOtp}
              onChange={(e) => {
                setDisableOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
                if (error) setError(null);
              }}
              placeholder="6-digit Telegram code"
              aria-label="6-digit Telegram code"
              className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center fazer-mono text-[20px] font-semibold tracking-[0.35em] text-foreground placeholder:text-muted-foreground/40 placeholder:text-[14px] placeholder:tracking-normal placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          ) : null}
        </div>
      ) : null}
      <ApprovalPrompt approver={approver} />
    </ProfileWizardSheet>
  );
}
