"use client";

import type { MfaActionScope } from "./mfa";

export const MFA_STEP_UP_HEADER = "x-fazer-step-up-token";

export interface MfaStepUpRequest {
  actionScope: MfaActionScope;
  title?: string;
  /**
   * Framed direct sends on another site may only ever step up with a passkey: a PIN or password
   * typed inside a hostile outer frame can be overlayed or keylogged, while the passkey ceremony
   * is browser chrome the page cannot touch. Users without a passkey are hard-blocked with the
   * top-level Continue on Fazer escape instead of being offered a weaker factor.
   */
  passkeyOnly?: boolean;
  resolve: (token: string | null) => void;
}

type Listener = (req: MfaStepUpRequest) => void;
type MfaRequiredListener = () => void;

const listeners = new Set<Listener>();
const mfaRequiredListeners = new Set<MfaRequiredListener>();

export function subscribeMfaRequired(listener: MfaRequiredListener): () => void {
  mfaRequiredListeners.add(listener);
  return () => {
    mfaRequiredListeners.delete(listener);
  };
}

/**
 * Dispatches a global signal whenever any API call receives `403 MFA_REQUIRED`, causing
 * `SessionProvider` to immediately lock the UI behind `MfaLockGate`.
 */
export function notifyMfaRequired(): void {
  for (const listener of mfaRequiredListeners) {
    listener();
  }
}

export function subscribeMfaStepUp(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Live view-state broadcast of the open step-up sheet ("passkey" | "totp" | "pin" | "password"
// | "choose" | "loading", or null when closed) so surfaces dimmed behind it - like the send
// review button - can phrase their waiting copy after the method actually being used, including
// a passkey user falling back to the PIN pad mid-sheet.
export type MfaStepUpViewState = string | null;

const viewListeners = new Set<(view: MfaStepUpViewState) => void>();
let currentView: MfaStepUpViewState = null;

export function notifyMfaStepUpView(view: MfaStepUpViewState): void {
  currentView = view;
  for (const listener of viewListeners) {
    listener(view);
  }
}

export function subscribeMfaStepUpView(listener: (view: MfaStepUpViewState) => void): () => void {
  viewListeners.add(listener);
  return () => {
    viewListeners.delete(listener);
  };
}

export function getMfaStepUpView(): MfaStepUpViewState {
  return currentView;
}

/**
 * Opens the global FAZER_WIZARD Step-Up 2FA modal and resolves with a single-use 60-second
 * `stepUpToken`, or `null` if the user cancels.
 */
export function requestMfaStepUp(
  actionScope: MfaActionScope,
  title?: string,
  opts?: { passkeyOnly?: boolean },
): Promise<string | null> {
  if (listeners.size === 0) return Promise.resolve(null);
  return new Promise<string | null>((resolve) => {
    const req: MfaStepUpRequest = { actionScope, title, ...(opts?.passkeyOnly ? { passkeyOnly: true } : {}), resolve };
    for (const listener of listeners) {
      listener(req);
      break;
    }
  });
}

function withStepUpHeader(init: RequestInit, token: string): RequestInit {
  const headers = new Headers(init.headers);
  headers.set(MFA_STEP_UP_HEADER, token);
  return { ...init, headers };
}

/**
 * Wraps `fetch` so that if the server responds with `403 STEP_UP_2FA_REQUIRED`, the global
 * FAZER_WIZARD 2FA confirmation modal opens automatically, verifies the user, and retries the
 * exact request once with `x-fazer-step-up-token`.
 */
export async function fetchWithMfaStepUp(
  input: RequestInfo | URL,
  init: RequestInit,
  actionScope: MfaActionScope,
  title?: string,
  opts?: { passkeyOnly?: boolean },
): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status !== 403) return res;

  const cloned = res.clone();
  const body = (await cloned.json().catch(() => null)) as { error?: { code?: unknown } } | null;
  if (body?.error?.code === "MFA_REQUIRED") {
    notifyMfaRequired();
    return res;
  }
  if (body?.error?.code !== "STEP_UP_2FA_REQUIRED") return res;

  const token = await requestMfaStepUp(actionScope, title, opts);
  if (!token) return res;

  return fetch(input, withStepUpHeader(init, token));
}
