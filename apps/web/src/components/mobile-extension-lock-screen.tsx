"use client";

import { Fingerprint, Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import { FazerMark } from "@/components/wordmark";
import { FazerLockOrb } from "@/components/fazer-lock-mascot";
import type { AppLockMethods, AppLockView } from "@/lib/app-lock-state";
import type { ColorPalette } from "@/lib/personalization";
import type { ExtensionSurface } from "@/lib/extension-surface";

type MobileLockView = "choose" | "create-pin" | "migrate-pin" | AppLockView;

function NativeCodeInput({ value, onChange, onComplete, disabled, password, label }: {
  value: string;
  onChange: (value: string) => void;
  onComplete: (value: string) => void;
  disabled: boolean;
  password: boolean;
  label: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="relative mx-auto w-fit" onClick={() => ref.current?.focus()}>
      <input
        ref={ref}
        type={password ? "password" : "text"}
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={6}
        autoComplete="one-time-code"
        autoFocus
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value.replace(/\D/g, "").slice(0, 6);
          onChange(next);
          if (next.length === 6) onComplete(next);
        }}
        className="absolute inset-0 z-10 h-full w-full cursor-text opacity-0"
      />
      <div className="flex items-center justify-center gap-2.5">
        {Array.from({ length: 6 }, (_, index) => {
          const isActive = !disabled && index === value.length;
          const isFilled = Boolean(value[index]);
          return (
            <div
              key={index}
              className={`flex size-8 sm:size-9 items-center justify-center rounded-full border text-[15px] font-semibold transition-all ${
                isActive
                  ? "border-[#315cff] ring-2 ring-[#315cff]/25 bg-card"
                  : isFilled
                    ? "border-[#315cff]/50 bg-card"
                    : "border-muted-foreground/30 bg-card"
              }`}
            >
              {isFilled ? (password ? <span className="size-2 rounded-full bg-foreground" /> : value[index]) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function MobileExtensionFullScreenLock({
  methods,
  effectiveView,
  createPinStep,
  pin,
  totp,
  busy,
  signingOut,
  error,
  shakeKey,
  passkeyAttempted,
  webAuthnOk,
  setView,
  setPin,
  setTotp,
  setError,
  verifyPasskey,
  verifyPin,
  verifyTotp,
  handleCreatePin,
  resetCreatePin,
  onForgotPin,
  onPasskeyRecovery,
  passkeyRecoveryActive,
  onSignOut,
  palette,
  extensionSurface,
  migratePassword,
  setMigratePassword,
  migratePasswordDone,
  submitMigratePassword,
}: {
  methods: AppLockMethods;
  effectiveView: MobileLockView;
  createPinStep: "enter" | "confirm";
  pin: string;
  totp: string;
  busy: boolean;
  signingOut: boolean;
  error: string | null;
  shakeKey: number;
  passkeyAttempted: boolean;
  webAuthnOk: boolean;
  palette: ColorPalette;
  extensionSurface: ExtensionSurface | null;
  setView: (view: MobileLockView) => void;
  setPin: (value: string) => void;
  setTotp: (value: string) => void;
  setError: (value: string | null) => void;
  verifyPasskey: () => void;
  verifyPin: (code: string) => void;
  verifyTotp: (codeOverride?: string) => void;
  handleCreatePin: (code: string) => void;
  resetCreatePin: () => void;
  onForgotPin?: () => void;
  onPasskeyRecovery?: () => void;
  passkeyRecoveryActive?: boolean;
  onSignOut: () => void;
  migratePassword: string;
  setMigratePassword: (value: string) => void;
  migratePasswordDone: boolean;
  submitMigratePassword: () => void;
}) {
  const [secondaryOpen, setSecondaryOpen] = useState(false);
  const creatingPin = effectiveView === "create-pin" || (effectiveView === "migrate-pin" && migratePasswordDone);
  const pinLikeView = effectiveView === "pin" || creatingPin || effectiveView === "totp";
  const codeValue = effectiveView === "totp" ? totp : pin;
  const subtitle = busy
    ? "Verifying..."
    : creatingPin
      ? createPinStep === "confirm"
        ? "Confirm 6-digit PIN"
        : "Create 6-digit PIN"
      : effectiveView === "totp"
        ? "Enter 6-digit authenticator code"
        : "Enter 6-digit PIN";

  const completeCode = (next: string) => {
    if (effectiveView === "totp") verifyTotp(next);
    else if (creatingPin) handleCreatePin(next);
    else verifyPin(next);
  };

  const secondaryPin = () => {
    setError(null);
    setView("pin");
  };
  const secondaryTotp = () => {
    setError(null);
    setView("totp");
  };

  return (
    <div className="fixed inset-0 z-[200] flex flex-col overflow-y-auto bg-background text-foreground">
      {/* Zone 1: top-left inline brand only - no header links, no close icon, no mascot. */}
      <div className="shrink-0 px-5 pt-[max(1.5rem,env(safe-area-inset-top))] sm:px-6">
        <div className="flex items-center gap-1.5">
          <span className="text-[#315cff]">
            <FazerMark className="h-[22px] w-auto" />
          </span>
          <span className="text-[18px] font-semibold leading-none tracking-[-0.025em] text-foreground">Fazer</span>
        </div>
      </div>

      {/* Zone 2: vertically and horizontally centered unlock block. */}
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-8">
        <div className="flex w-full max-w-[320px] flex-col items-center">
          <div className="mb-5">
            <FazerLockOrb
              activePalette={palette}
              reaction={effectiveView !== "passkey" && codeValue.length > 0 ? "typing" : "idle"}
              shakeKey={shakeKey}
            />
          </div>
          <h1 className="mb-7 text-center text-[24px] font-bold leading-tight tracking-[-0.02em] text-foreground">
            {effectiveView === "create-pin" ? "Create your PIN" : effectiveView === "migrate-pin" ? "Upgrade to a PIN" : "Welcome back"}
          </h1>
          {effectiveView === "passkey" ? (
            <div className="flex w-full flex-col items-center">
              <button
                type="button"
                onClick={verifyPasskey}
                disabled={busy}
                className="flex h-11 w-full max-w-[224px] cursor-pointer items-center justify-center gap-2 rounded-full bg-theme-btn px-5 text-[14px] font-semibold tracking-[-0.01em] text-white transition-transform active:scale-[0.98] disabled:opacity-45"
              >
                {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <Fingerprint className="size-4 shrink-0" />}
                {busy ? "Verifying..." : passkeyAttempted ? "Try Passkey again" : "Verify with Passkey"}
              </button>
              {error ? <p role="alert" className="mt-3 text-center text-[12px] font-medium text-destructive">{error}</p> : null}
              {methods.pin || methods.totp || (methods.legacyPassword === true && !methods.pin) || onPasskeyRecovery ? (
                <div className="mt-4 flex flex-col items-center gap-2 text-[12px] font-medium text-muted-foreground">
                  {methods.legacyPassword === true && !methods.pin ? <button type="button" onClick={() => { setError(null); setView("migrate-pin"); }} className="cursor-pointer hover:text-foreground">Use Security Password</button> : null}
                  {methods.pin && !methods.totp ? <button type="button" onClick={secondaryPin} className="cursor-pointer hover:text-foreground">Use 6-Digit PIN</button> : null}
                  {!methods.pin && methods.totp ? <button type="button" onClick={secondaryTotp} className="cursor-pointer hover:text-foreground">Use Authenticator App</button> : null}
                  {methods.pin && methods.totp ? <button type="button" onClick={() => setSecondaryOpen((open) => !open)} className="cursor-pointer hover:text-foreground">Use another way</button> : null}
                  {secondaryOpen && methods.pin && methods.totp ? (
                    <div className="flex items-center gap-4">
                      <button type="button" onClick={secondaryPin} className="cursor-pointer hover:text-foreground">6-Digit PIN</button>
                      <button type="button" onClick={secondaryTotp} className="cursor-pointer hover:text-foreground">Authenticator App</button>
                    </div>
                  ) : null}
                  {onPasskeyRecovery ? (
                    <button type="button" onClick={onPasskeyRecovery} className="cursor-pointer hover:text-foreground">
                      {passkeyRecoveryActive ? "Passkey recovery active" : "Lost passkey?"}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : effectiveView === "migrate-pin" && !migratePasswordDone ? (
            <form
              key={shakeKey}
              onSubmit={(event) => {
                event.preventDefault();
                submitMigratePassword();
              }}
              className="flex w-full flex-col items-center"
            >
              <input
                type="password"
                autoComplete="current-password"
                aria-label="Security Password"
                placeholder="Security Password"
                value={migratePassword}
                disabled={busy}
                autoFocus
                onChange={(event) => {
                  setMigratePassword(event.target.value);
                  if (event.target.value) setError(null);
                }}
                className="h-11 w-full max-w-[260px] rounded-full border border-muted-foreground/30 bg-card px-5 text-center text-[15px] text-foreground outline-none focus:border-[#315cff] focus:ring-2 focus:ring-[#315cff]/25 disabled:opacity-60"
              />
              {error ? <p role="alert" className="mt-3 max-w-[260px] text-center text-[12px] font-medium text-destructive">{error}</p> : null}
              <button
                type="submit"
                disabled={busy || migratePassword.length === 0}
                className="mt-4 flex h-11 w-full max-w-[224px] cursor-pointer items-center justify-center rounded-full bg-theme-btn px-5 text-[14px] font-semibold tracking-[-0.01em] text-white transition-transform active:scale-[0.98] disabled:opacity-45"
              >
                Continue
              </button>
              {methods.passkey && webAuthnOk ? (
                <button type="button" onClick={() => setView("passkey")} className="mt-4 cursor-pointer text-[11.5px] font-medium text-muted-foreground hover:text-foreground">Back to Passkey</button>
              ) : null}
            </form>
          ) : pinLikeView ? (
            <div key={shakeKey} className="flex flex-col items-center">
              <p className="mb-4 text-[13px] font-medium text-muted-foreground">{subtitle}</p>
              <NativeCodeInput
                value={codeValue}
                onChange={(next) => {
                  if (effectiveView === "totp") setTotp(next);
                  else setPin(next);
                  if (next) setError(null);
                }}
                onComplete={completeCode}
                disabled={busy}
                password={effectiveView !== "totp"}
                label={effectiveView === "totp" ? "6-digit authenticator code" : "6-digit PIN"}
              />
              {error ? <p role="alert" className="mt-3 max-w-[260px] text-center text-[12px] font-medium text-destructive">{error}</p> : null}
              {(creatingPin && createPinStep === "confirm") ||
              onPasskeyRecovery || (effectiveView === "pin" && onForgotPin) ||
              (methods.passkey && webAuthnOk) ||
              (methods.pin && effectiveView === "totp") ||
              (methods.totp && effectiveView === "pin") ? (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11.5px] font-medium text-muted-foreground">
                  {creatingPin && createPinStep === "confirm" ? <button type="button" onClick={resetCreatePin} className="cursor-pointer hover:text-foreground">Start over</button> : null}
                  {onPasskeyRecovery ? <button type="button" onClick={onPasskeyRecovery} className="cursor-pointer hover:text-foreground">{passkeyRecoveryActive ? "Passkey recovery active" : "Lost passkey?"}</button> : null}
                  {effectiveView === "pin" && onForgotPin ? <button type="button" onClick={onForgotPin} className="cursor-pointer hover:text-foreground">Forgot PIN?</button> : null}
                  {methods.passkey && webAuthnOk ? <button type="button" onClick={() => setView("passkey")} className="cursor-pointer hover:text-foreground">Back to Passkey</button> : null}
                  {methods.pin && effectiveView === "totp" ? <button type="button" onClick={secondaryPin} className="cursor-pointer hover:text-foreground">Use 6-Digit PIN</button> : null}
                  {methods.totp && effectiveView === "pin" ? <button type="button" onClick={secondaryTotp} className="cursor-pointer hover:text-foreground">Use Authenticator App</button> : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* Zone 3: bottom-anchored footer actions with safe-area clearance. */}
      <div className="flex shrink-0 items-center justify-center px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4 text-[11.5px] font-medium">
        {extensionSurface ? (
          // Inside the extension the frame IS fazer.pro, but a destructive sign-out here can
          // desync extension and web session state - so sign-out routes to the canonical web
          // app account flow in a real browser tab instead.
          <a
            href="/settings"
            target="_blank"
            rel="noopener"
            className="text-muted-foreground transition-colors hover:text-foreground"
          >
            Sign out
          </a>
        ) : (
          <button
            type="button"
            onClick={onSignOut}
            disabled={signingOut}
            className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
          >
            {signingOut ? "Signing out..." : "Sign out"}
          </button>
        )}
      </div>
    </div>
  );
}
