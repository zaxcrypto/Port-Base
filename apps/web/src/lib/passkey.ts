"use client";

import {
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import { toast } from "@/components/dynamic-island-toast";
import { apiRequest } from "./api/client";
import { stepUpResponse, type StepUpRequest } from "./api/contract";

/** Fixed toast id shared across all passkey/step-up preparing notifications so they never stack. */
export const PASSKEY_PREPARING_TOAST_ID = "step-up-preparing";

/** A passkey step that didn't finish. `cancelled` means the person closed the prompt or it timed out. */
export class PasskeyError extends Error {
  constructor(
    readonly reason: "cancelled" | "unsupported" | "failed",
    message: string,
  ) {
    super(message);
    this.name = "PasskeyError";
  }
}

/** Maps what the browser throws during a WebAuthn ceremony to something to tell people. */
export function toPasskeyError(error: unknown): PasskeyError {
  if (error instanceof PasskeyError) return error;
  const name = error instanceof Error ? error.name : "";
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  if (name === "NotAllowedError" || name === "AbortError" || code === "ERROR_CEREMONY_ABORTED") {
    return new PasskeyError("cancelled", "The passkey check was cancelled or timed out.");
  }
  if (name === "NotSupportedError" || code === "ERROR_INVALID_DOMAIN") {
    return new PasskeyError("unsupported", "This browser can't use a passkey here.");
  }
  if (code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" || name === "InvalidStateError") {
    return new PasskeyError("failed", "That passkey is already added.");
  }
  return new PasskeyError("failed", "The passkey check didn't work. Try again.");
}

// Module-level single-flight lock: guarantees no two WebAuthn ceremonies (get/create) can ever
// overlap from double-clicks, React StrictMode double-effects, or concurrent step-up retries.
let ceremonyInFlight = false;

export function isPasskeyCeremonyInFlight(): boolean {
  return ceremonyInFlight;
}

/** Cancels the browser's active WebAuthn prompt, if one is already open. */
export function cancelPasskeyCeremony(): void {
  WebAuthnAbortService.cancelCeremony();
}

export async function withPasskeySingleFlight<T>(fn: () => Promise<T>): Promise<T> {
  if (ceremonyInFlight) {
    throw new PasskeyError("cancelled", "A passkey check is already in progress.");
  }
  ceremonyInFlight = true;
  try {
    return await fn();
  } finally {
    ceremonyInFlight = false;
  }
}

/**
 * Unified WebAuthn authentication wrapper used by every passkey prompt across Fazer
 * (App Lock, Login 2FA, Step-Up 2FA, and payment/settings approvals):
 * - Enforces single-flight execution so the OS dialog never fires twice concurrently.
 * - Immediately displays Fazer's frosted-glass "Preparing passkey..." toast on trigger.
 * - Applies `hints: ["client-device"]` so Windows Security / Touch ID / Face ID opens fast
 *   instead of stalling on cross-device Bluetooth discovery.
 * - Dismisses the preparing toast right before invoking WebAuthn and on every exit path.
 */
export async function runPasskeyAuthentication(
  loadOptions: () => Promise<PublicKeyCredentialRequestOptionsJSON>,
  preparingLabel = "Preparing passkey...",
): Promise<AuthenticationResponseJSON> {
  return withPasskeySingleFlight(async () => {
    toast.loading(preparingLabel, { id: "step-up-preparing", duration: 20000 });
    try {
      const rawOptions = await loadOptions();
      const optionsJSON: PublicKeyCredentialRequestOptionsJSON = {
        ...rawOptions,
        hints: rawOptions.hints ?? ["client-device"],
      };
      // The preparing toast must already be gone when the OS passkey sheet slides in.
      toast.dismiss("step-up-preparing");
      try {
        return await startAuthentication({ optionsJSON });
      } catch (error) {
        throw toPasskeyError(error);
      }
    } finally {
      toast.dismiss("step-up-preparing");
    }
  });
}

/**
 * Unified WebAuthn registration wrapper used whenever adding a new passkey:
 * - Enforces single-flight execution so `create()` never fires twice concurrently.
 * - Immediately displays Fazer's frosted-glass "Preparing passkey..." toast on trigger.
 * - Preserves `excludeCredentials` from the server and sets `attestation: "none"` +
 *   `hints: ["client-device"]` for fast local authenticator prompting.
 * - Dismisses the preparing toast right before invoking WebAuthn and on every exit path.
 */
export async function runPasskeyRegistration(
  loadOptions: () => Promise<PublicKeyCredentialCreationOptionsJSON>,
  preparingLabel = "Preparing passkey...",
): Promise<RegistrationResponseJSON> {
  return withPasskeySingleFlight(async () => {
    toast.loading(preparingLabel, { id: "step-up-preparing", duration: 20000 });
    try {
      const rawOptions = await loadOptions();
      const optionsJSON: PublicKeyCredentialCreationOptionsJSON = {
        ...rawOptions,
        attestation: rawOptions.attestation ?? "none",
        hints: rawOptions.hints ?? ["client-device"],
      };
      toast.dismiss("step-up-preparing");
      try {
        return await startRegistration({ optionsJSON });
      } catch (error) {
        throw toPasskeyError(error);
      }
    } finally {
      toast.dismiss("step-up-preparing");
    }
  });
}

/**
 * Approves one exact payment or settings change with a passkey: asks Fazer for a challenge bound to the
 * action (`POST /api/passkey/step-up`), has the browser sign it, and returns the assertion to send along
 * with the same action as `passkeyAssertion`. API failures throw ApiError; the browser step, PasskeyError.
 */
export async function approveWithPasskey(action: StepUpRequest, isActive: () => boolean = () => true): Promise<string> {
  const assertion = await runPasskeyAuthentication(async () => {
    const { options } = await apiRequest("/api/passkey/step-up", stepUpResponse, {
      method: "POST",
      body: JSON.stringify(action),
    });
    // A cancel that lands while the challenge request is in flight must not open the OS passkey
    // prompt afterwards. The caller's generation check closes that small network race.
    if (!isActive()) throw new PasskeyError("cancelled", "The passkey check was cancelled or timed out.");
    return options as unknown as PublicKeyCredentialRequestOptionsJSON;
  }, "Preparing Passkey verification...");
  return JSON.stringify(assertion);
}

/** Better Auth's passkey routes answer errors as `{ code, message }`. */
async function authError(res: Response, fallback: string): Promise<PasskeyError> {
  const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
  return new PasskeyError("failed", typeof body?.message === "string" && body.message ? body.message : fallback);
}

/** Registers a new passkey on this device for the signed-in user, through Better Auth's passkey plugin. */
export async function addPasskey(): Promise<void> {
  const registration = await runPasskeyRegistration(async () => {
    const optionsRes = await fetch("/api/auth/passkey/generate-register-options", {
      headers: { accept: "application/json" },
    });
    if (!optionsRes.ok) throw await authError(optionsRes, "Couldn't start adding a passkey. Try again.");
    return (await optionsRes.json()) as PublicKeyCredentialCreationOptionsJSON;
  }, "Preparing passkey...");

  // As Better Auth's own client does, the extension results stay in the browser (undefined drops out of the JSON).
  const response = { ...registration, clientExtensionResults: undefined };
  const verified = await fetch("/api/auth/passkey/verify-registration", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ response }),
  });
  if (!verified.ok) throw await authError(verified, "Couldn't save the passkey. Try again.");
}
