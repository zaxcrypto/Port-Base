"use client";

import { useCallback, useEffect, useState } from "react";
import { invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { isAuthLatched } from "@/lib/auth-latch";
import { requestSessionRefresh, type MfaGateMethods } from "@/lib/session-state";

export interface TwoFactorStatusData {
  enabled: boolean;
  totpConfigured: boolean;
  hasPasskey: boolean;
  passkeyCount: number;
  hasPin?: boolean;
  hasSecurityPassword: boolean;
  preferredMethod: "passkey" | "totp" | "password";
  requireInternal2fa: boolean;
  recoveryCodesRemaining: number;
  lockedUntil?: string | null;
}

export type ActiveMfaMethod = "passkey" | "totp" | "pin" | "password";



/**
 * Pure helper: computes the exact list of usable enrolled 2FA methods for the current device
 * in strict smart-default priority order: Passkey > Google Authenticator (TOTP) > 6-Digit PIN
 * (or legacy Security Password only when the user has not migrated to a PIN yet).
 */
export function resolveEnrolledMfaMethods(
  methods: MfaGateMethods,
  platformPasskeySupported: boolean,
): ActiveMfaMethod[] {
  const list: ActiveMfaMethod[] = [];
  if (methods.passkey && platformPasskeySupported) list.push("passkey");
  if (methods.totp) list.push("totp");
  if (methods.pin) list.push("pin");
  else if (methods.password) list.push("password");
  return list;
}

/**
 * Verification policy filter for step-up modals. Google Authenticator (`totp`) is never offered for
 * ANY step-up scope: it is a synchronized-secret login factor, so on its own it must not mint the
 * proof that moves funds (Tier 2 payment scopes) or rewrites the account's own security posture
 * (`settings`, `security`, `2fa_manage`). Since every 2FA enrollment requires a passkey or security
 * password beside TOTP, and every onboarded account holds a Payment PIN, a non-TOTP method always
 * exists. TOTP still unlocks logins and confirms 2FA disablement inline - just never a step-up.
 * The scope parameter stays for callers and future scope-specific rules, but does not re-admit TOTP.
 */
export function resolveStepUpMethodsForScope(
  methods: MfaGateMethods,
  platformPasskeySupported: boolean,
  actionScope: string,
): ActiveMfaMethod[] {
  void actionScope;
  return resolveEnrolledMfaMethods(methods, platformPasskeySupported).filter((m) => m !== "totp");
}

/**
 * Smart default view for MFA verification surfaces: opens the highest-priority enrolled method
 * directly instead of the chooser (resolver order is passkey > totp > password). `"loading"`
 * means the method list is not hydrated yet; `"empty"` means no enrolled method can verify on
 * this device - callers map that to their chooser/recovery fallback view.
 */
export function initialMfaMethodView(
  list: ActiveMfaMethod[] | null,
): ActiveMfaMethod | "loading" | "empty" {
  if (list === null) return "loading";
  return list[0] ?? "empty";
}

let cachedPlatformPasskey: boolean | null = null;
let platformCheckInflight: Promise<boolean> | null = null;

/** Probes platform WebAuthn availability once and caches it synchronously for frame-1 modal opens. */
export function probePlatformPasskeySupport(): Promise<boolean> {
  if (cachedPlatformPasskey !== null) return Promise.resolve(cachedPlatformPasskey);
  if (platformCheckInflight) return platformCheckInflight;
  platformCheckInflight = (async () => {
    try {
      const ok =
        typeof window !== "undefined" &&
        typeof PublicKeyCredential !== "undefined" &&
        typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function" &&
        (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
      cachedPlatformPasskey = Boolean(ok);
      return cachedPlatformPasskey;
    } catch {
      cachedPlatformPasskey = false;
      return false;
    } finally {
      platformCheckInflight = null;
    }
  })();
  return platformCheckInflight;
}

export function getCachedPlatformPasskeySupport(): boolean | null {
  return cachedPlatformPasskey;
}

// Pre-warm platform authenticator support once on client module load so the first 2FA modal
// or lock gate open never waits on isUserVerifyingPlatformAuthenticatorAvailable().
if (typeof window !== "undefined") {
  void probePlatformPasskeySupport();
}

/**
 * Returns whether the current user must complete 2FA step-up for an action.
 * External outbound transfers always require 2FA when 2FA is enabled; internal Fazer activities
 * only require 2FA when `requireInternal2fa` is enabled.
 */
export async function requiresMfaStepUpNow(opts: { isInternal: boolean }): Promise<boolean> {
  const current = cachedStatus ?? (await refreshTwoFactorStatus());
  if (!current?.enabled) return false;
  if (opts.isInternal) return current.requireInternal2fa === true;
  return true;
}

type Listener = (status: TwoFactorStatusData | null) => void;

let cachedStatus: TwoFactorStatusData | null = null;
let inflight: Promise<TwoFactorStatusData | null> | null = null;
const listeners = new Set<Listener>();

function emit(next: TwoFactorStatusData | null) {
  cachedStatus = next;
  for (const listener of listeners) {
    listener(next);
  }
}

/**
 * Fetches `/api/auth/2fa/status` once (deduped in-flight) and broadcasts the result to every
 * mounted entry point (Profile -> Privacy and Settings -> Limits & Approvals).
 */
export async function refreshTwoFactorStatus(): Promise<TwoFactorStatusData | null> {
  if (isAuthLatched()) return null;
  if (inflight) return inflight;
  inflight = fetch("/api/auth/2fa/status", { cache: "no-store" })
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json()) as TwoFactorStatusData;
      emit(data);
      return data;
    })
    .catch(() => null)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Updates cached 2FA state immediately across all screens and invalidates `/api/me`. */
export function notifyTwoFactorStatusChanged(patch?: Partial<TwoFactorStatusData>) {
  invalidateSharedFetch("/api/me");
  if (patch && cachedStatus) {
    emit({ ...cachedStatus, ...patch });
  }
  // Security state changed (PIN migrate/change/reset, 2FA enroll/disable, passkey add/remove):
  // the canonical session must re-read `/api/me` so every mounted component agrees.
  requestSessionRefresh();
  void refreshTwoFactorStatus();
}

export function getCachedTwoFactorStatus(): TwoFactorStatusData | null {
  return cachedStatus;
}

/**
 * Hydrates the shared 2FA status store synchronously from `/api/me` session security data so
 * `MfaStepUpModal` has enrolled methods on frame 1 (0ms delay, zero flicker).
 */
export function hydrateTwoFactorFromSession(sec: {
  twoFactorEnabled?: boolean;
  requireInternal2fa?: boolean;
  mfaMethods?: MfaGateMethods;
}) {
  if (sec.twoFactorEnabled === undefined && !sec.mfaMethods) return;
  const methods = sec.mfaMethods;
  const next: TwoFactorStatusData = {
    enabled: sec.twoFactorEnabled === true,
    totpConfigured: methods?.totp ?? cachedStatus?.totpConfigured ?? false,
    hasPasskey: methods?.passkey ?? cachedStatus?.hasPasskey ?? false,
    passkeyCount: cachedStatus?.passkeyCount ?? (methods?.passkey ? 1 : 0),
    hasPin: methods?.pin ?? cachedStatus?.hasPin ?? false,
    hasSecurityPassword: methods?.password ?? cachedStatus?.hasSecurityPassword ?? false,
    preferredMethod: cachedStatus?.preferredMethod ?? (methods?.passkey ? "passkey" : methods?.totp ? "totp" : "password"),
    requireInternal2fa: sec.requireInternal2fa ?? cachedStatus?.requireInternal2fa ?? false,
    recoveryCodesRemaining: cachedStatus?.recoveryCodesRemaining ?? 0,
    lockedUntil: cachedStatus?.lockedUntil ?? null,
  };
  emit(next);
  void probePlatformPasskeySupport();
}

/** Test helper to reset module cache between unit tests. */
export function resetTwoFactorStatusCache() {
  cachedStatus = null;
  inflight = null;
  cachedPlatformPasskey = null;
  platformCheckInflight = null;
}

/**
 * Single source of truth hook for 2FA status across Profile -> Privacy and Settings -> Limits & Approvals.
 */
export function useTwoFactorStatus(active = true) {
  const [status, setStatus] = useState<TwoFactorStatusData | null>(cachedStatus);
  const [loading, setLoading] = useState<boolean>(cachedStatus === null);

  useEffect(() => {
    const onUpdate: Listener = (next) => {
      setStatus(next);
      setLoading(false);
    };
    listeners.add(onUpdate);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const refresh = useCallback(async () => {
    const next = await refreshTwoFactorStatus();
    setLoading(false);
    return next;
  }, []);

  useEffect(() => {
    if (!active) return;
    let mounted = true;
    void refreshTwoFactorStatus().finally(() => {
      if (mounted) setLoading(false);
    });
    return () => {
      mounted = false;
    };
  }, [active]);

  return { status, loading, refresh };
}
