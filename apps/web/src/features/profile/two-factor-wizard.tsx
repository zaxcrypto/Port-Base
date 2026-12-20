"use client";

import { Check, Copy, Fingerprint, KeyRound, Loader2, RefreshCw, ShieldCheck, ShieldOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { z } from "zod";
import { ApprovalPrompt } from "@/components/approval-prompt";
import { toast } from "@/components/dynamic-island-toast";
import { QrCode } from "@/components/qr-code";
import { copyTextReliable } from "@/components/receive-drawer";
import { Switch } from "@/components/ui/switch";
import { ApiError, apiRequest } from "@/lib/api/client";
import { fetchWithMfaStepUp } from "@/lib/mfa-step-up-bus";
import { addPasskey, PasskeyError } from "@/lib/passkey";
import { ApprovalStopped, useApproval, type Approval } from "@/lib/use-approval";
import { grantPasskeyChange } from "@/app/(app)/settings/passkeys";
import {
  notifyTwoFactorStatusChanged,
  refreshTwoFactorStatus,
  type TwoFactorStatusData,
} from "@/lib/use-two-factor-status";
import { ProfileWizardSheet } from "./profile-wizard-sheet";

type MfaStatusData = TwoFactorStatusData;

type EnrollStep = "totp" | "second" | "recovery";

const enrollCompleteResponse = z.object({ enabled: z.boolean(), recoveryCodes: z.array(z.string()) });

/**
 * Finishing 2FA enrollment, carrying the existing-credential approval the server demands: the PIN /
 * approval password or a passkey assertion, never the authenticator being enrolled. Throws ApiError
 * so useApproval can answer APPROVAL_REQUIRED / PASSWORD_INVALID and retry with the proof attached.
 */
function completeEnrollmentRequest(
  approval: Approval | null,
  payload: { securityPassword?: string; preferredMethod: "passkey" | "password" },
) {
  return apiRequest("/api/auth/2fa/enroll/complete", enrollCompleteResponse, {
    method: "POST",
    body: JSON.stringify({
      ...payload,
      ...(approval && "passkeyAssertion" in approval ? { passkeyAssertion: approval.passkeyAssertion } : {}),
      ...(approval && "password" in approval ? { approvalPassword: approval.password } : {}),
    }),
  });
}

export function TwoFactorWizard({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<MfaStatusData | null>(null);
  const [step, setStep] = useState<EnrollStep>("totp");
  const [platformAuthAvailable, setPlatformAuthAvailable] = useState(false);

  // Step 1: TOTP
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [otpauthUri, setOtpauthUri] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [secretPulseKey, setSecretPulseKey] = useState(0);

  // Step 2: Fast unlock (Passkey or Security Password)
  const [secondMode, setSecondMode] = useState<"passkey" | "password">("passkey");
  const [secPassword, setSecPassword] = useState("");
  const [secPasswordConfirm, setSecPasswordConfirm] = useState("");

  // Step 3: Recovery codes
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [savedChecked, setSavedChecked] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);

  // Manage mode sub-views
  const [manageMode, setManageMode] = useState<"overview" | "set-password" | "disable" | "codes">("overview");
  const [disableTotpCode, setDisableTotpCode] = useState("");

  const [busy, setBusy] = useState(false);
  const approver = useApproval();
  const [error, setError] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setLoading(true);
      setOtpauthUri(null);
      setSecretPulseKey(0);
      setCopiedSecret(false);
      setTotpCode("");
      setSecPassword("");
      setSecPasswordConfirm("");
      setRecoveryCodes([]);
      setSavedChecked(false);
      setManageMode("overview");
      setDisableTotpCode("");
      setError(null);
    }
  }

  const loadStatus = useCallback(async () => {
    try {
      const data = await refreshTwoFactorStatus();
      if (!data) return;
      setStatus(data);
      if (!data.enabled) {
        setStep("totp");
        const startRes = await fetch("/api/auth/2fa/enroll/totp/start", { method: "POST" });
        if (startRes.ok) {
          const started = (await startRes.json()) as { secret: string; otpauthUri?: string; qrSvg: string };
          setSecret(started.secret);
          setOtpauthUri(started.otpauthUri ?? null);
          setQrSvg(started.qrSvg);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    void loadStatus();

    const checkWebAuthn = async () => {
      try {
        const ok =
          typeof window !== "undefined" &&
          typeof PublicKeyCredential !== "undefined" &&
          typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function" &&
          (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
        setPlatformAuthAvailable(Boolean(ok));
        setSecondMode(ok ? "passkey" : "password");
      } catch {
        setPlatformAuthAvailable(false);
        setSecondMode("password");
      }
    };
    void checkWebAuthn();
  }, [isOpen, loadStatus]);

  const handleVerifyTotpStep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/2fa/enroll/totp/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? "Invalid 6-digit code.");
        return;
      }
      setStep("second");
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteWithPasskey = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!status?.hasPasskey) {
        try {
          await approver.run({ type: "passkeys" }, grantPasskeyChange);
          await addPasskey();
        } catch (err) {
          if (err instanceof ApprovalStopped && err.reason === "cancelled") return;
          setError(err instanceof PasskeyError || err instanceof ApprovalStopped ? err.message : "Could not add passkey. Try security password instead.");
          return;
        }
      }
      const body = await approver.run({ type: "two_factor_setup" }, (approval) =>
        completeEnrollmentRequest(approval, { preferredMethod: "passkey" }),
      );
      setRecoveryCodes(body.recoveryCodes);
      setStep("recovery");
      notifyTwoFactorStatusChanged({ enabled: true });
      toast.success("Two-Factor Authentication enabled");
    } catch (err) {
      if (err instanceof ApprovalStopped && err.reason === "cancelled") return;
      setError(err instanceof ApprovalStopped || err instanceof ApiError ? err.message : "Could not finish 2FA setup.");
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteWithPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (secPassword.length < 8) {
      setError("Security password must be at least 8 characters.");
      return;
    }
    if (secPassword !== secPasswordConfirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = await approver.run({ type: "two_factor_setup" }, (approval) =>
        completeEnrollmentRequest(approval, { securityPassword: secPassword, preferredMethod: "password" }),
      );
      setRecoveryCodes(body.recoveryCodes);
      setStep("recovery");
      notifyTwoFactorStatusChanged({ enabled: true });
      toast.success("Two-Factor Authentication enabled");
    } catch (err) {
      if (err instanceof ApprovalStopped && err.reason === "cancelled") return;
      setError(err instanceof ApprovalStopped || err instanceof ApiError ? err.message : "Could not finish 2FA setup.");
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateSecurityPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (secPassword.length < 8) {
      setError("Security password must be at least 8 characters.");
      return;
    }
    if (secPassword !== secPasswordConfirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetchWithMfaStepUp(
        "/api/auth/2fa/security-password",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password: secPassword }),
        },
        "2fa_manage",
        "Confirm Security Password Change",
      );
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? "Could not update security password.");
        return;
      }
      setSecPassword("");
      setSecPasswordConfirm("");
      setManageMode("overview");
      toast.success("2FA security password updated");
      await loadStatus();
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerateCodes = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetchWithMfaStepUp(
        "/api/auth/2fa/recovery-codes/regenerate",
        { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
        "2fa_manage",
        "Regenerate Recovery Codes",
      );
      const body = (await res.json().catch(() => null)) as {
        recoveryCodes?: string[];
        error?: { message?: string };
      } | null;
      if (!res.ok || !body?.recoveryCodes) {
        setError(body?.error?.message ?? "Could not regenerate recovery codes.");
        return;
      }
      setRecoveryCodes(body.recoveryCodes);
      setSavedChecked(false);
      setManageMode("codes");
      toast.success("Recovery codes regenerated");
    } finally {
      setBusy(false);
    }
  };

  const handleDisable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetchWithMfaStepUp(
        "/api/auth/2fa/disable",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ totpCode: disableTotpCode.trim() }),
        },
        "2fa_manage",
        "Confirm Disable 2FA",
      );
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? "Could not disable 2FA.");
        return;
      }
      notifyTwoFactorStatusChanged({ enabled: false });
      toast.success("Two-Factor Authentication disabled");
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleInternal2fa = async (next: boolean) => {
    if (busy || !status) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetchWithMfaStepUp(
        "/api/auth/2fa/internal-policy",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requireInternal2fa: next }),
        },
        "2fa_manage",
        "Confirm 2FA Policy Change",
      );
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? "Could not update 2FA policy.");
        return;
      }
      setStatus({ ...status, requireInternal2fa: next });
      notifyTwoFactorStatusChanged({ requireInternal2fa: next });
      toast.success(next ? "2FA enabled for internal activities" : "2FA set to external transfers only");
    } finally {
      setBusy(false);
    }
  };

  const copyAllCodes = async () => {
    await navigator.clipboard.writeText(recoveryCodes.join("\n")).catch(() => {});
    setCopiedCodes(true);
    toast.success("Recovery codes copied");
    setTimeout(() => setCopiedCodes(false), 2000);
  };

  const renderRecoveryGrid = (onDone: () => void) => (
    <div className="space-y-4">
      <p className="text-[13.5px] text-muted-foreground">
        Save these 8 single-use recovery codes somewhere safe. They are shown once.
      </p>
      <div className="grid grid-cols-2 gap-2 rounded-2xl border border-border bg-muted/40 p-3 fazer-mono text-[13px] font-semibold text-foreground">
        {recoveryCodes.map((c) => (
          <div key={c} className="rounded-xl bg-card px-3 py-2 text-center border border-border/60">
            {c}
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => void copyAllCodes()}
        className="h-10 w-full rounded-full bg-white text-neutral-900 border border-black/10 dark:bg-[#12151c] dark:text-white dark:border-white/15 text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer"
      >
        {copiedCodes ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
        <span>{copiedCodes ? "Copied" : "Copy all"}</span>
      </button>
      <label className="flex items-center gap-2.5 text-[13px] text-foreground cursor-pointer select-none">
        <input
          type="checkbox"
          checked={savedChecked}
          onChange={(e) => setSavedChecked(e.target.checked)}
          className="size-4 rounded accent-[#33b7dd]"
        />
        <span>I saved my recovery codes</span>
      </label>
      <button
        type="button"
        disabled={!savedChecked}
        onClick={onDone}
        className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
      >
        Done
      </button>
    </div>
  );

  return (
    <ProfileWizardSheet isOpen={isOpen} onClose={onClose} title="Two-Factor Auth" zIndex="z-[130]">
      {loading ? (
        <div className="py-10 flex items-center justify-center">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : status?.enabled && step !== "recovery" ? (
        manageMode === "codes" ? (
          renderRecoveryGrid(() => {
            setManageMode("overview");
            void loadStatus();
          })
        ) : manageMode === "set-password" ? (
          <form onSubmit={(e) => void handleUpdateSecurityPassword(e)} className="space-y-3">
            <p className="text-[13.5px] text-muted-foreground">
              {status.hasSecurityPassword ? "Update your 2FA security password." : "Set a fallback 2FA security password."}
            </p>
            <input
              type="password"
              placeholder="New security password (8+ chars)"
              value={secPassword}
              onChange={(e) => setSecPassword(e.target.value)}
              className="h-11 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <input
              type="password"
              placeholder="Confirm security password"
              value={secPasswordConfirm}
              onChange={(e) => setSecPasswordConfirm(e.target.value)}
              className="h-11 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            {error ? <p className="text-[13px] font-medium text-destructive">{error}</p> : null}
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setManageMode("overview")}
                className="h-10 rounded-full bg-white text-neutral-900 border border-black/10 dark:bg-[#12151c] dark:text-white dark:border-white/15 text-[13.5px] font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="h-10 rounded-full bg-theme-btn text-white text-[13.5px] font-semibold cursor-pointer disabled:opacity-50"
              >
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        ) : manageMode === "disable" ? (
          <form onSubmit={(e) => void handleDisable2fa(e)} className="space-y-3">
            <p className="text-[13.5px] text-muted-foreground">
              Enter a fresh 6-digit code from Google Authenticator. Disabling 2FA signs out all other devices.
            </p>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              placeholder="000000"
              value={disableTotpCode}
              onChange={(e) => setDisableTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center fazer-mono text-[20px] font-semibold tracking-[0.35em] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            {error ? <p className="text-[13px] font-medium text-destructive">{error}</p> : null}
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setManageMode("overview")}
                className="h-10 rounded-full bg-white text-neutral-900 border border-black/10 dark:bg-[#12151c] dark:text-white dark:border-white/15 text-[13.5px] font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || disableTotpCode.length !== 6}
                className="h-10 rounded-full bg-destructive hover:bg-destructive-hover text-white text-[13.5px] font-semibold cursor-pointer disabled:opacity-50"
              >
                {busy ? "Disabling…" : "Disable 2FA"}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-2xl border border-border bg-muted/30 px-4 py-3">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="size-5 text-success shrink-0" />
                <span className="text-[14px] font-semibold text-foreground">2FA Protection</span>
              </div>
              <span className="text-[12px] font-semibold text-success">Active</span>
            </div>

            <div className="rounded-2xl border border-border fazer-divide text-[13.5px]">
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-foreground font-medium">Google Authenticator</span>
                <span className="text-muted-foreground">Connected</span>
              </div>
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-foreground font-medium">Passkeys</span>
                <span className="text-muted-foreground">
                  {status.passkeyCount > 0 ? `${status.passkeyCount} active` : "Not added"}
                </span>
              </div>
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-foreground font-medium">Security Password</span>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setManageMode("set-password");
                  }}
                  className="text-primary font-semibold cursor-pointer"
                >
                  {status.hasSecurityPassword ? "Update" : "Set"}
                </button>
              </div>
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-foreground font-medium">Recovery Codes</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRegenerateCodes()}
                  className="inline-flex items-center gap-1 text-primary font-semibold cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className="size-3.5" />
                  <span>{status.recoveryCodesRemaining} left</span>
                </button>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-foreground font-medium">Require 2FA for internal activities</p>
                  <p className="text-[12px] text-muted-foreground">
                    Also verify with 2FA for Fazer transfers, Gateway, and own-wallet bridges
                  </p>
                </div>
                <Switch
                  aria-label="Require 2FA for internal activities"
                  checked={status.requireInternal2fa}
                  disabled={busy}
                  onCheckedChange={(checked) => void handleToggleInternal2fa(checked)}
                />
              </div>
            </div>

            {error ? <p className="text-[13px] font-medium text-destructive">{error}</p> : null}

            <button
              type="button"
              onClick={() => {
                setError(null);
                setManageMode("disable");
              }}
              className="h-10 w-full rounded-full border border-border text-destructive text-[13.5px] font-semibold flex items-center justify-center gap-1.5 hover:bg-muted/40 transition-colors cursor-pointer"
            >
              <ShieldOff className="size-4" />
              <span>Disable 2FA</span>
            </button>
          </div>
        )
      ) : step === "totp" ? (
        <form onSubmit={(e) => void handleVerifyTotpStep(e)} className="space-y-4">
          <div className="flex items-center justify-between text-[12px] font-semibold text-muted-foreground">
            <span>Step 1 of 3</span>
            <span>Google Authenticator</span>
          </div>

          {otpauthUri || qrSvg ? (
            <div className="mx-auto w-44 h-44 rounded-2xl bg-white p-2.5 shadow-sm border border-black/10 flex items-center justify-center">
              {otpauthUri ? (
                <QrCode
                  value={otpauthUri}
                  label="Authenticator QR code"
                  className="size-full rounded-xl"
                  active={copiedSecret}
                  pulseKey={secretPulseKey}
                />
              ) : (
                <div className="w-full h-full [&>svg]:w-full [&>svg]:h-full" dangerouslySetInnerHTML={{ __html: qrSvg ?? "" }} />
              )}
            </div>
          ) : null}

          {secret ? (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-border bg-muted/40 px-3.5 py-2.5">
              <code className="text-[12px] fazer-mono text-foreground truncate">{secret}</code>
              <button
                type="button"
                onClick={() => {
                  const copyPromise = copyTextReliable(secret);
                  setCopiedSecret(true);
                  setSecretPulseKey((k) => k + 1);
                  setTimeout(() => setCopiedSecret(false), 1800);
                  void copyPromise;
                }}
                className="shrink-0 inline-flex items-center gap-1 text-[12px] font-semibold text-primary cursor-pointer"
              >
                {copiedSecret ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                <span>{copiedSecret ? "Copied" : "Copy"}</span>
              </button>
            </div>
          ) : null}

          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="000000"
            value={totpCode}
            onChange={(e) => {
              setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6));
              setError(null);
            }}
            aria-label="6-digit authenticator code"
            className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center fazer-mono text-[20px] font-semibold tracking-[0.35em] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
          />

          {error ? <p className="text-[13px] font-medium text-destructive text-center">{error}</p> : null}

          <button
            type="submit"
            disabled={busy || totpCode.length !== 6}
            className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            <span>{busy ? "Verifying…" : "Verify & Continue"}</span>
          </button>
        </form>
      ) : step === "second" ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between text-[12px] font-semibold text-muted-foreground">
            <span>Step 2 of 3</span>
            <span>Fast Unlock Method</span>
          </div>

          <div className="grid grid-cols-2 gap-2 p-1 rounded-full bg-muted/60">
            <button
              type="button"
              onClick={() => {
                setSecondMode("passkey");
                setError(null);
              }}
              className={`h-9 rounded-full text-[13px] font-semibold transition-all cursor-pointer ${
                secondMode === "passkey"
                  ? "bg-white text-neutral-900 dark:bg-[#12151c] dark:text-white shadow-sm"
                  : "text-muted-foreground"
              }`}
            >
              Passkey
            </button>
            <button
              type="button"
              onClick={() => {
                setSecondMode("password");
                setError(null);
              }}
              className={`h-9 rounded-full text-[13px] font-semibold transition-all cursor-pointer ${
                secondMode === "password"
                  ? "bg-white text-neutral-900 dark:bg-[#12151c] dark:text-white shadow-sm"
                  : "text-muted-foreground"
              }`}
            >
              Security Password
            </button>
          </div>

          {secondMode === "passkey" ? (
            <div className="space-y-3">
              <p className="text-[13.5px] text-muted-foreground text-center">
                {status?.hasPasskey
                  ? "Use your existing passkey for instant Face ID / Touch ID unlock."
                  : platformAuthAvailable
                    ? "Add a Face ID / Touch ID passkey bound to fazer.pro."
                    : "Passkey support may be limited on this device. You can also use a 2FA Security Password."}
              </p>
              {error ? <p className="text-[13px] font-medium text-destructive text-center">{error}</p> : null}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCompleteWithPasskey()}
                className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold cursor-pointer disabled:opacity-45 flex items-center justify-center gap-2"
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Fingerprint className="size-4" />}
                <span>{status?.hasPasskey ? "Continue with Passkey" : "Add Passkey (Face ID / Touch ID)"}</span>
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleCompleteWithPassword(e)} className="space-y-3">
              <input
                type="password"
                placeholder="Set 2FA security password (8+ chars)"
                value={secPassword}
                onChange={(e) => {
                  setSecPassword(e.target.value);
                  setError(null);
                }}
                aria-label="Set 2FA security password"
                className="h-11 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <input
                type="password"
                placeholder="Confirm 2FA security password"
                value={secPasswordConfirm}
                onChange={(e) => {
                  setSecPasswordConfirm(e.target.value);
                  setError(null);
                }}
                aria-label="Confirm 2FA security password"
                className="h-11 w-full rounded-2xl border border-input bg-muted/40 px-4 text-[14px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              {error ? <p className="text-[13px] font-medium text-destructive text-center">{error}</p> : null}
              <button
                type="submit"
                disabled={busy || secPassword.length < 8 || secPassword !== secPasswordConfirm}
                className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold cursor-pointer disabled:opacity-45 flex items-center justify-center gap-2"
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
                <span>Set 2FA Security Password</span>
              </button>
            </form>
          )}
        </div>
      ) : (
        renderRecoveryGrid(() => {
          onClose();
        })
      )}
      <ApprovalPrompt approver={approver} className="mt-4" />
    </ProfileWizardSheet>
  );
}
