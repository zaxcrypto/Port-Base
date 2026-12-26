"use client";

import { useRef, useState } from "react";
import { ApiError, apiRequest } from "./api/client";
import { approvalsResponse, type StepUpRequest } from "./api/contract";
import { approveWithPasskey, cancelPasskeyCeremony, PasskeyError } from "./passkey";

/** An approval to send along with an action: a passkey assertion for exactly that action, or the password. */
export type Approval = { passkeyAssertion: string } | { password: string };

/** Fazer's answers that mean "approve this first", or "that password was wrong: try again". */
export function asksForApproval(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.code === "APPROVAL_REQUIRED" || error.code === "PASSKEY_REQUIRED" || error.code === "PASSWORD_INVALID");
}

/**
 * Why nothing approved the action: the person closed the password box, only a passkey works here and
 * there isn't one, there's no password to use, or it's locked.
 */
export class ApprovalStopped extends Error {
  constructor(
    readonly reason: "cancelled" | "passkey_only" | "no_password" | "locked",
    message: string,
  ) {
    super(message);
    this.name = "ApprovalStopped";
  }
}

/** The PIN/password box, while it's open. */
export type PasswordAsk = { label: string; message: string | null; canUsePasskey: boolean; isPin: boolean };

type Pending = { action: StepUpRequest; resolve: (approval: Approval) => void; reject: (error: unknown) => void };

/** More than this many rounds of asking means something's wrong, not a person retyping. */
const MAX_ROUNDS = 6;

const lockedUntil = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const cancelledApproval = () => new ApprovalStopped("cancelled", "Nothing was approved.");

/**
 * Approving payments and changes (#122). `run` tries an action, and each time Fazer asks for an approval,
 * gets one: the passkey when there is one, and the Payment PIN (or legacy password) when there isn't, or
 * when the passkey step doesn't finish. Where only a passkey will do (403 PASSKEY_REQUIRED, or `passkeyOnly`
 * inside another site's frame), it never offers PIN/password. Render `ApprovalPrompt` with this.
 */
export function useApproval({ passwordLabel = "Your Payment PIN", passkeyOnly: framed = false }: { passwordLabel?: string; passkeyOnly?: boolean } = {}) {
  const [phase, setPhase] = useState<"idle" | "preparing" | "passkey" | "password" | "verifying">("idle");
  const [ask, setAsk] = useState<PasswordAsk | null>(null);
  const [activeAction, setActiveAction] = useState<StepUpRequest | null>(null);
  const [canUsePassword, setCanUsePassword] = useState(false);
  const pending = useRef<Pending | null>(null);
  const generationRef = useRef(0);
  const cancelRunRef = useRef<(() => void) | null>(null);
  const hasPasskey = useRef(false);
  const isPinRef = useRef(true);
  const statusLoaded = useRef(false);
  const passwordFallbackRef = useRef(false);

  function waitForPassword(action: StepUpRequest, message: string | null): Promise<Approval> {
    setAsk({ label: passwordLabel, message, canUsePasskey: hasPasskey.current, isPin: isPinRef.current });
    setPhase("password");
    return new Promise((resolve, reject) => {
      pending.current = { action, resolve, reject };
    });
  }

  function close(): Pending | null {
    const open = pending.current;
    pending.current = null;
    setAsk(null);
    setActiveAction(null);
    setPhase("idle");
    return open;
  }

  async function approve(action: StepUpRequest, error: ApiError, generation: number): Promise<Approval> {
    const isCurrent = () => generationRef.current === generation;
    setActiveAction(action);
    if (error.code === "PASSWORD_INVALID" && !framed) return waitForPassword(action, error.message);
    const passkeyOnly = framed || error.code === "PASSKEY_REQUIRED";
    // The passkey sheet is the feedback while the approval methods load.
    setPhase("preparing");
    const status = await apiRequest("/api/approvals", approvalsResponse);
    if (!isCurrent()) throw cancelledApproval();
    statusLoaded.current = true;
    hasPasskey.current = status.passkeys > 0;
    isPinRef.current = status.pin === true || status.password.kind === "pin";
    setCanUsePassword(!passkeyOnly && status.password.set && !status.password.lockedUntil);
    const locked = status.password.lockedUntil
      ? new ApprovalStopped(
          "locked",
          `Your ${isPinRef.current ? "PIN" : "password"} is locked after too many wrong tries, until ${lockedUntil(status.password.lockedUntil)}.`,
        )
      : null;

    if (hasPasskey.current) {
      setPhase("passkey");
      try {
        const passkeyAssertion = await approveWithPasskey(action, () => isCurrent() && !passwordFallbackRef.current);
        if (!isCurrent()) throw cancelledApproval();
        setPhase("verifying");
        return { passkeyAssertion };
      } catch (failed) {
        if (!isCurrent()) throw cancelledApproval();
        setPhase("idle");
        // The passkey step didn't finish, or the passkey has gone since: fall back to PIN/password if allowed.
        const noPasskey = failed instanceof ApiError && failed.code === "PASSKEY_NOT_REGISTERED";
        if (passkeyOnly || !status.password.set || !(failed instanceof PasskeyError || noPasskey)) throw failed;
        if (locked) throw locked;
        return waitForPassword(
          action,
          failed instanceof PasskeyError && failed.reason !== "cancelled"
            ? `${failed.message} Use your ${isPinRef.current ? "6-digit PIN" : "password"} instead.`
            : null,
        );
      }
    }
    if (passkeyOnly) throw new ApprovalStopped("passkey_only", "Only a passkey approves here, and you haven't added one.");
    if (!status.password.set) throw new ApprovalStopped("no_password", "Set a Payment PIN in Settings first.");
    if (locked) throw locked;
    return waitForPassword(action, null);
  }

  /** Runs `attempt` until Fazer stops asking for an approval, getting one each time it asks. */
  async function run<T>(action: StepUpRequest, attempt: (approval: Approval | null) => Promise<T>): Promise<T> {
    const generation = ++generationRef.current;
    passwordFallbackRef.current = false;
    let approval: Approval | null = null;
    let cancelCurrentRun: (() => void) | null = null;
    const cancellation = new Promise<never>((_, reject) => {
      cancelCurrentRun = () => reject(cancelledApproval());
    });
    cancelRunRef.current = cancelCurrentRun;
    try {
      for (let round = 1; ; round++) {
        try {
          return await Promise.race([attempt(approval), cancellation]);
        } catch (error) {
          if (generationRef.current !== generation) throw cancelledApproval();
          if (!asksForApproval(error) || round >= MAX_ROUNDS) throw error;
          approval = await Promise.race([approve(action, error, generation), cancellation]);
          if (approval && "passkeyAssertion" in approval) {
            // The real action can take up to a minute on-chain: "Verifying passkey..." shows
            // briefly, then the sheet lets go if the run is still in flight.
            setTimeout(() => {
              if (generationRef.current === generation && !pending.current) setPhase("idle");
            }, 1200);
          }
        }
      }
    } finally {
      if (cancelRunRef.current === cancelCurrentRun) cancelRunRef.current = null;
      // A PIN/password submit keeps the ask open in the verifying state so a wrong PIN
      // re-asks without flashing closed - once the action settles either way, it closes.
      if (!pending.current) close();
    }
  }

  return {
    phase,
    ask,
    activeAction,
    /** True when the PIN/password fallback may be offered (never under passkey-only or a lockout). */
    canUsePassword,
    /** True when the fallback secret is the 6-digit Payment PIN, false for the legacy password. */
    isPin: isPinRef.current,
    run,
    /** The passkey sheet's "Use PIN instead": aborts the ceremony and falls back without ending the run. */
    usePasswordInstead() {
      if (phase !== "passkey" || !canUsePassword) return;
      passwordFallbackRef.current = true;
      cancelPasskeyCeremony();
    },
    /** The password box's Approve. */
    submit(password: string) {
      const open = pending.current;
      if (!open) return;
      pending.current = null;
      setPhase("verifying");
      open.resolve({ password });
    },
    /** The password box's Cancel: the action stops, and nothing is said about it. */
    cancel() {
      generationRef.current += 1;
      cancelPasskeyCeremony();
      cancelRunRef.current?.();
      close()?.reject(cancelledApproval());
    },
    /** The password box's "Use your passkey". */
    async switchToPasskey() {
      const open = pending.current;
      if (!open) return;
      const generation = generationRef.current;
      setPhase("passkey");
      try {
        const passkeyAssertion = await approveWithPasskey(open.action, () => generationRef.current === generation);
        if (generation !== generationRef.current) return;
        close();
        open.resolve({ passkeyAssertion });
      } catch (failed) {
        if (generation !== generationRef.current) return;
        setPhase("password");
        setAsk((current) => current && { ...current, message: failed instanceof PasskeyError ? failed.message : "The passkey check didn't work." });
      }
    },
  };
}

export type Approver = ReturnType<typeof useApproval>;
