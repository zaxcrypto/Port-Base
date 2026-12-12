"use client";

import { ArrowUpRight, KeyRound, RotateCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { ApprovalPrompt } from "@/components/approval-prompt";
import { useSession } from "@/components/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, apiRequest } from "@/lib/api/client";
import { approvalsResponse, type ApprovalsResponse, type PasswordSetRequest } from "@/lib/api/contract";
import { errorMessage } from "@/lib/api/messages";
import { useApi } from "@/lib/api/use-api";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { useInPlainView } from "@/lib/use-in-plain-view";
import { PasskeyError } from "@/lib/passkey";
import { passwordProblem } from "@/lib/password-rules";
import { ApprovalStopped, useApproval, type Approval } from "@/lib/use-approval";
import { cn } from "@/lib/utils";
import { PinManagementSheet, type PinFlowMode } from "./pin-management-sheet";
import { Row } from "./rows";

function putPassword(body: PasswordSetRequest) {
  return apiRequest("/api/password", approvalsResponse, { method: "PUT", body: JSON.stringify(body) });
}

/** The password set in a request: an approval given as a password is the current one. */
export function withApproval(password: string, approval: Approval | null): PasswordSetRequest {
  if (!approval) return { password };
  return "password" in approval ? { password, currentPassword: approval.password } : { password, passkeyAssertion: approval.passkeyAssertion };
}

/**
 * A new password, typed twice. Saving goes to PUT /api/password, and when Fazer asks for an approval,
 * the passkey or the current password gives it. `onSaved` gets the new state of the approvals.
 */
export function NewPasswordForm({
  submitLabel,
  onSaved,
  onCancel,
  className,
  submitClassName,
  needsApproval = true,
  passwordLabel = "New password",
  againLabel = "Type it again",
}: {
  submitLabel: string;
  className?: string;
  /** Overrides the save button's look (setup uses the glass button). */
  submitClassName?: string;
  needsApproval?: boolean;
  passwordLabel?: string;
  againLabel?: string;
  onSaved: (approvals: ApprovalsResponse, password: string) => void;
  onCancel?: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const { signOut } = useSession();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<{ message: string; signInAgain?: boolean } | null>(null);
  const approver = useApproval({ passwordLabel: "Your current password" });
  const onAnotherSite = useOnAnotherSite();
  const [submitEl, setSubmitEl] = useState<HTMLDivElement | null>(null);
  const { plain: submitPlain } = useInPlainView(submitEl, onAnotherSite);
  const submitBlocked = onAnotherSite && !submitPlain;
  const weak = password ? passwordProblem(password) : null;
  const mismatch = again !== "" && again !== password;
  const busy = saving || approver.phase !== "idle";

  async function save() {
    if (busy || submitBlocked) return;
    if (!password || weak || again !== password) {
      setShown(true);
      return;
    }
    setProblem(null);
    setSaving(true);
    try {
      const approvals = needsApproval
        ? await approver.run({ type: "password" }, (approval) => putPassword(withApproval(password, approval)))
        : await putPassword({ password });
      onSaved(approvals, password);
    } catch (error) {
      if (error instanceof ApprovalStopped && error.reason === "cancelled") return;
      if (error instanceof ApiError && error.code === "FRESH_SIGN_IN_REQUIRED") {
        setProblem({ message: "To keep your account safe, sign in with Google again before setting your password.", signInAgain: true });
      } else {
        // Without the password, only the passkey can approve, and it may be on another device.
        const passkeyHint = error instanceof PasskeyError ? " Your passkey approves this: if it's on another device, do it there." : "";
        setProblem({
          message:
            error instanceof PasskeyError || error instanceof ApprovalStopped
              ? `${error.message}${passkeyHint}`
              : errorMessage(error, "Couldn't save your password. Try again."),
        });
      }
    } finally {
      setSaving(false);
    }
  }

  async function signInAgain() {
    await signOut();
    router.push(`/sign-in?next=${encodeURIComponent(window.location.pathname)}`);
  }

  return (
    <form
      className={cn("mt-4 space-y-3", className)}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="space-y-1.5">
        {passwordLabel ? (
          <label htmlFor={`${id}-new`} className="text-sm font-medium">
            {passwordLabel}
          </label>
        ) : (
          <label htmlFor={`${id}-new`} className="sr-only">
            Password
          </label>
        )}
        <Input
          id={`${id}-new`}
          type="password"
          placeholder={passwordLabel ? undefined : "Password"}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={shown && weak ? true : undefined}
          aria-describedby={`${id}-rule`}
          disabled={busy}
          className="h-11 rounded-xl text-[15px]"
        />
        <p id={`${id}-rule`} className={shown && weak ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
          {shown && weak ? weak : "At least 8 characters"}
        </p>
      </div>
      <div className="space-y-1.5">
        <label htmlFor={`${id}-again`} className="text-sm font-medium">
          {againLabel}
        </label>
        <Input
          id={`${id}-again`}
          type="password"
          autoComplete="new-password"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
          aria-invalid={mismatch ? true : undefined}
          aria-describedby={mismatch ? `${id}-mismatch` : undefined}
          disabled={busy}
          className="h-11 rounded-xl text-[15px]"
        />
        {mismatch ? (
          <p id={`${id}-mismatch`} className="text-sm text-destructive">
            The two passwords don&apos;t match.
          </p>
        ) : null}
      </div>
      <ApprovalPrompt approver={approver} />
      {problem ? (
        <div role="alert" className="text-sm text-destructive">
          <p className="text-pretty">{problem.message}</p>
          {problem.signInAgain ? (
            <Button type="button" variant="secondary" size="sm" className="mt-3" onClick={signInAgain}>
              Sign in again
            </Button>
          ) : null}
        </div>
      ) : null}
      <div ref={setSubmitEl} className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={busy || submitBlocked}
          className={submitClassName ?? "bg-theme-btn text-white hover:opacity-90 shadow-sm rounded-full cursor-pointer font-semibold px-6 h-10 text-[13.5px] transition-all select-none"}
        >
          {approver.phase === "passkey" ? "Waiting for your passkey…" : saving ? "Saving…" : submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/**
 * Settings -> Security row for Payment PIN management:
 * - Legacy Security Password accounts: shows "Migrate to PIN code" (step-by-step migration that wipes the old password).
 * - PIN-enabled accounts: shows "Change PIN" and "Reset PIN" (strictly step-by-step via PinManagementSheet).
 * - Unset accounts: shows "Set PIN".
 */
export function PasswordRow() {
  const { remote, reload, set } = useApi("/api/approvals", approvalsResponse);
  const { session, refresh } = useSession();
  const [sheetMode, setSheetMode] = useState<PinFlowMode | null>(null);
  const [expanded, setExpanded] = useState(false);
  const onAnotherSite = useOnAnotherSite();

  const state = remote.status === "ready" ? remote.data : null;
  const isPin = state?.pin === true || state?.password.kind === "pin";
  const isLegacyPassword = Boolean(state?.password.set && !isPin);
  const userEmail = session.status === "signed-in" ? session.user.email : undefined;

  const label = isLegacyPassword ? "Security Password" : "Payment PIN";
  // Hints exist only for dynamic alerts (error / locked); static explainer lines never render.
  let hint: React.ReactNode = null;
  let end: React.ReactNode = <Skeleton className="h-8 w-24 rounded-full bg-muted" />;

  if (remote.status === "failed") {
    hint = "Couldn't check your Payment PIN.";
    end = (
      <Button variant="secondary" size="sm" onClick={reload}>
        <RotateCw aria-hidden="true" />
        Retry
      </Button>
    );
  } else if (state) {
    if (state.password.lockedUntil) {
      hint = `Locked after too many wrong tries, until ${time(state.password.lockedUntil)}.`;
    }

    const actionLabel = isLegacyPassword
      ? "Migrate to PIN code"
      : isPin
        ? "Change PIN"
        : "Set PIN";
    const targetMode: PinFlowMode = isLegacyPassword ? "migrate" : isPin ? "change" : "setup";

    end = onAnotherSite ? (
      <Button asChild variant="secondary" size="sm">
        <a href="/settings#password" target="_blank" rel="noopener">
          {actionLabel} on Fazer
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </a>
      </Button>
    ) : (
      <Button
        variant={isLegacyPassword ? "default" : "secondary"}
        size="sm"
        className={isLegacyPassword ? "rounded-full bg-theme-btn text-white hover:opacity-90 cursor-pointer" : "rounded-full cursor-pointer"}
        onClick={() => setSheetMode(targetMode)}
      >
        {actionLabel}
      </Button>
    );
  }

  return (
    <>
      <Row
        id="password"
        icon={<KeyRound className="size-[18px]" strokeWidth={2} />}
        label={label}
        expandable={!onAnotherSite && Boolean(state?.password.set)}
        expanded={expanded}
        onExpandChange={setExpanded}
        hint={hint}
        end={end}
      >
        {!onAnotherSite && state?.password.set ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-4 sm:pl-13">
            {isPin ? (
              <button
                type="button"
                onClick={() => setSheetMode("reset")}
                className="text-[13px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                Reset PIN
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSheetMode("reset")}
                className="text-[13px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                Forgot password? Reset to PIN
              </button>
            )}
          </div>
        ) : null}
      </Row>

      <PinManagementSheet
        isOpen={sheetMode !== null}
        mode={sheetMode ?? "change"}
        hasPasskey={(state?.passkeys ?? 0) > 0}
        userEmail={userEmail}
        onClose={() => setSheetMode(null)}
        onComplete={(approvals) => {
          set(approvals);
          setSheetMode(null);
          void refresh();
        }}
      />
    </>
  );
}
