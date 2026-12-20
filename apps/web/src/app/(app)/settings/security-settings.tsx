"use client";

import { Fingerprint, Gauge, Lock, RotateCw, ShieldCheck, TimerReset } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "@/components/dynamic-island-toast";
import { ApprovalPrompt } from "@/components/approval-prompt";
import { FloatingAsidePortal } from "@/components/floating-aside-portal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { apiRequest, ApiError } from "@/lib/api/client";
import { apiErrorBody, settingsResponse, type SettingsUpdateRequest } from "@/lib/api/contract";
import { fetchWithMfaStepUp } from "@/lib/mfa-step-up-bus";
import { errorMessage } from "@/lib/api/messages";
import { useApi } from "@/lib/api/use-api";
import { useIsMounted } from "@/lib/use-is-mounted";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { useInPlainView } from "@/lib/use-in-plain-view";
import { PasskeyError } from "@/lib/passkey";
import { checkDraft, toDraft, weakens, sameSettings, type SettingsDraft } from "@/lib/settings-change";
import { applyExternalAppLockState } from "@/lib/app-lock-state";
import { ApprovalStopped, useApproval } from "@/lib/use-approval";
import { PasskeysRow } from "./passkeys";
import { PasswordRow } from "./password";
import { TwoFactorInternalPolicyRow, TwoFactorRow } from "./two-factor-row";
import { TwoStepRow } from "./two-step-row";
import { Group, Row, RowIcon } from "./rows";

type Problem = { message: string; link?: { label: string; href: string; newTab?: boolean } };

function put(body: SettingsUpdateRequest) {
  return apiRequest("/api/settings", settingsResponse, { method: "PUT", body: JSON.stringify(body) });
}

/**
 * The 2FA save path: one FAZER_WIZARD step-up prompt mints a single-use token scoped to
 * "settings", the retry carries it on x-fazer-step-up-token, and the consumed token is the
 * whole approval, no legacy passkey/password grant on top.
 */
async function putWithMfaStepUp(body: SettingsUpdateRequest) {
  const res = await fetchWithMfaStepUp(
    "/api/settings",
    {
      method: "PUT",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    },
    "settings",
  );
  const data: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const parsed = apiErrorBody.safeParse(data);
    if (parsed.success) throw new ApiError(res.status, parsed.data.error.code, parsed.data.error.message);
    throw new ApiError(res.status, "INTERNAL", `Request failed with HTTP ${res.status}`);
  }
  const parsed = settingsResponse.safeParse(data);
  if (!parsed.success) throw new ApiError(res.status, "INTERNAL", "Unexpected response from Fazer");
  return parsed.data;
}

/** Inside another site's page only a passkey approves; without one, the change is made on Fazer itself. */
const ON_FAZER = { label: "Open Settings on Fazer", href: "/settings", newTab: true };

function toProblem(error: unknown, onAnotherSite: boolean): Problem {
  if (error instanceof ApprovalStopped && error.reason === "passkey_only") {
    return { message: "On X, only a passkey approves changes, and you haven't added one. Make this one on Fazer.", link: ON_FAZER };
  }
  if (error instanceof PasskeyError && onAnotherSite) return { message: `${error.message} You can make this change on Fazer instead.`, link: ON_FAZER };
  if (error instanceof PasskeyError || error instanceof ApprovalStopped) {
    return {
      message: error.message,
      link: error instanceof ApprovalStopped && error.reason === "no_password" ? { label: "Set a password", href: "#password" } : undefined,
    };
  }
  return { message: errorMessage(error, "Couldn't save your settings. Try again.") };
}

/** A USDC amount field that sits at the end of a settings row. */
function UsdcField({
  id,
  label,
  value,
  error,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  error?: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative w-[140px] sm:w-[160px] shrink-0">
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
        autoComplete="off"
        disabled={disabled}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="h-10 rounded-full pr-13 text-[14px] font-semibold fazer-num text-right border-border/80 bg-muted/60 hover:bg-muted/80 focus:bg-background shadow-xs transition-colors"
      />
      <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-[11px] font-semibold text-muted-foreground">
        USDC
      </span>
    </div>
  );
}

function FieldError({ id, children }: { id: string; children?: string }) {
  if (!children) return null;
  return (
    <p id={id} className="mt-2 ml-13 text-sm text-destructive">
      {children}
    </p>
  );
}

function SwitchSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="h-6 w-11 rounded-full border border-border/70 bg-muted-foreground/15 animate-pulse flex items-center px-0.5 shrink-0"
    >
      <div className="size-4.5 rounded-full bg-background/80 shadow-2xs" />
    </div>
  );
}

/**
 * Limits & Approvals: spending limits, what approves (the password and passkeys), and pay from social
 * channels, from `GET /api/settings`. Every channel inherits the global Social pay limit unless a custom
 * limit overrides it. Saving sends every value; when the change raises a limit, turns a channel on, or
 * turns internal limits off, Fazer answers 403 APPROVAL_REQUIRED and the passkey (for exactly these
 * values) or the password approves it. Tightening saves right away.
 */
export function SecuritySettings({
  section = "all",
  onOpenAccounts,
}: {
  section?: "spending" | "approvals" | "all";
  onOpenAccounts?: () => void;
} = {}) {
  const showSpending = section === "all" || section === "spending";
  const showApprovals = section === "all" || section === "approvals";
  const { remote, reload, set } = useApi("/api/settings", settingsResponse);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [lockingNow, setLockingNow] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const onAnotherSite = useOnAnotherSite();
  const [saveEl, setSaveEl] = useState<HTMLDivElement | null>(null);
  const { plain: savePlain } = useInPlainView(saveEl, onAnotherSite);
  const saveBlocked = onAnotherSite && !savePlain;
  const mounted = useIsMounted();
  const approver = useApproval({ passkeyOnly: onAnotherSite });
  const phase = approver.phase !== "idle" ? approver.phase : saving ? "saving" : "idle";

  const saved = remote.status === "ready" ? remote.data.settings : null;
  const twoFactorEnabled = remote.status === "ready" && remote.data.twoFactorEnabled === true;
  const values: SettingsDraft | null = draft ?? (saved ? toDraft(saved) : null);
  const check = values ? checkDraft(values) : null;
  const next = check?.ok ? check.next : null;
  const dirty = Boolean(saved && draft && (!next || !sameSettings(saved, next)));
  const needsPasskey = Boolean(saved && next && weakens(saved, next));
  const passkeyNote = twoFactorEnabled
    ? "Raising a limit asks for 2FA verification."
    : "Raising a limit asks for your passkey or password.";
  const busy = phase !== "idle";

  // Hide bottom navigation bar and float save/discard popup whenever there are unsaved changes
  useEffect(() => {
    if (dirty || problem) {
      document.body.classList.add("settings-dirty");
    } else {
      document.body.classList.remove("settings-dirty");
    }
    return () => {
      document.body.classList.remove("settings-dirty");
    };
  }, [dirty, problem]);

  function edit(patch: Partial<SettingsDraft>) {
    if (!values) return;
    setDraft({ ...values, ...patch });
    setProblem(null);
  }

  // Manual Lock Now: the server clears the cookie and records the force-lock, and the shared-state
  // write drops this tab's gate instantly - locking one place locks every device and tab.
  async function lockNow() {
    if (lockingNow) return;
    setLockingNow(true);
    try {
      await fetch("/api/security/app-lock/lock", { method: "POST", credentials: "include" }).catch(() => null);
      applyExternalAppLockState({ locked: true, lastActiveAt: 0, updatedAt: Date.now() });
    } finally {
      setLockingNow(false);
    }
  }

  async function save() {
    if (saveBlocked) return;
    if (!next) return;
    setProblem(null);
    setSaving(true);
    try {
      let savedResponse;
      if (twoFactorEnabled) {
        // With 2FA on, one FAZER_WIZARD step-up challenge is the approval itself: the helper
        // answers STEP_UP_2FA_REQUIRED with a single-use token, and the server treats it as the
        // grant, running the passkey/password approver on top would prompt twice for one save.
        const payload: SettingsUpdateRequest = { ...next };
        // Locked channels never go back on through a stale draft.
        delete payload.xReplies;
        delete payload.telegramBot;
        savedResponse = await putWithMfaStepUp(payload);
      } else {
        savedResponse = await approver.run({ type: "settings", ...next }, (approval) => put({ ...next, ...approval }));
      }
      set(savedResponse);
      setDraft(null);
      window.dispatchEvent(
        new CustomEvent("fazer:settings-updated", {
          detail: {
            appLockEnabled: savedResponse.settings.appLockEnabled,
            appLockTimeoutMinutes: savedResponse.settings.appLockTimeoutMinutes,
          },
        }),
      );
      toast.success("Settings saved.");
    } catch (error) {
      if (!(error instanceof ApprovalStopped && error.reason === "cancelled")) setProblem(toProblem(error, onAnotherSite));
    } finally {
      setSaving(false);
    }
  }

  if (remote.status === "failed") {
    return (
      <div role="alert" className="surface rounded-[24px] p-5">
        <p className="font-semibold tracking-[-0.01em]">Couldn&apos;t load your settings</p>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">
          {errorMessage(remote.error, "Fazer couldn't load your settings just now. Try again in a moment.")}
        </p>
        <Button variant="secondary" size="sm" className="mt-3" onClick={reload}>
          <RotateCw aria-hidden="true" />
          Try again
        </Button>
      </div>
    );
  }

  const field = (
    key:
      | "dailyLimit"
      | "socialPayLimit"
      | "xReplyLimit"
      | "telegramPerTxLimit"
      | "telegramDailyLimit"
      | "telegramRequireWebApprovalAbove",
    label: string,
  ) =>
    values ? (
      <UsdcField
        id={key}
        label={label}
        value={values[key] ?? ""}
        error={check && !check.ok ? check[key] : undefined}
        disabled={busy}
        onChange={(value) => edit({ [key]: value })}
      />
    ) : (
      <div
        aria-hidden="true"
        className="w-[112px] sm:w-[136px] h-10 rounded-full border border-border/80 bg-muted/60 px-3.5 flex items-center justify-between gap-2 shrink-0 shadow-xs"
      >
        <div className="h-3.5 w-11 sm:w-14 rounded-full bg-muted-foreground/20 animate-pulse ml-auto" />
        <span className="text-[11px] font-semibold text-muted-foreground/60 select-none">
          USDC
        </span>
      </div>
    );
  const errors = check && !check.ok ? check : null;

  return (
    <>
      {showSpending ? (
        <Group id="spending" title="Spending">
          <Row
            icon={<RowIcon icon={ShieldCheck} />}
            label="Payment verification"
            expandable
            hint="Required for outbound transfers - your passkey or 6-digit PIN."
          />
          <Row
            icon={<RowIcon icon={Gauge} />}
            label="Daily limit"
            expandable
            hint="The most you can send in one day."
            end={field("dailyLimit", "Daily limit")}
          >
            <FieldError id="dailyLimit-error">{errors?.dailyLimit}</FieldError>
          </Row>
          <Row
            icon={<RowIcon icon={ShieldCheck} />}
            label="Internal limits"
            expandable
            hint="Apply the daily limit to transfers between your own wallets - Bridge, Gateway and Vaults."
            end={
              values ? (
                <Switch
                  aria-label="Apply limits to internal Fazer transfers"
                  checked={Boolean(values.applyLimitsInternal)}
                  disabled={busy}
                  onCheckedChange={(checked) => edit({ applyLimitsInternal: checked })}
                />
              ) : (
                <SwitchSkeleton />
              )
            }
          />
          <TwoFactorInternalPolicyRow />
        </Group>
      ) : null}

      {showApprovals ? (
        <>
          <Group id="login-protection" title="Login Protection">
            <TwoStepRow />
            <TwoFactorRow />
          </Group>
          <Group id="app-lock" title="App Lock">
            <Row
              icon={<RowIcon icon={Lock} />}
              label="App Lock"
              expandable
              hint="Locks Fazer when idle, closed, or reopened in Telegram. Payments always verify either way."
              end={
                values ? (
                  <Switch
                    aria-label="App Lock"
                    checked={values.appLockEnabled !== false}
                    disabled={busy}
                    onCheckedChange={(checked) => edit({ appLockEnabled: checked })}
                  />
                ) : (
                  <SwitchSkeleton />
                )
              }
            >
              {values && values.appLockEnabled === false ? (
                <p className="mt-2 ml-13 text-sm text-pretty text-muted-foreground">
                  App entry lock is off. Every payment still requires verification.
                </p>
              ) : null}
            </Row>
            {values && values.appLockEnabled !== false ? (
              <>
                <Row
                  icon={<RowIcon icon={TimerReset} />}
                  label="Auto-lock after"
                  expandable
                  hint="Idle time before Fazer locks again."
                  end={
                    <Select
                      value={String(values.appLockTimeoutMinutes ?? 30)}
                      disabled={busy}
                      onValueChange={(val) => edit({ appLockTimeoutMinutes: Number(val) as 30 | 60 | 120 | 300 })}
                    >
                      <SelectTrigger aria-label="Auto-lock after" className="h-9 rounded-full px-4 border border-border/80 bg-muted/60 hover:bg-muted text-[13.5px] font-semibold shadow-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent align="end" className="rounded-[28px] border-border bg-card p-2 min-w-[145px] shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)]">
                        <SelectItem value="30" className="rounded-[20px] text-[13.5px] py-2.5 px-3.5 cursor-pointer focus:bg-muted font-medium">30 mins</SelectItem>
                        <SelectItem value="60" className="rounded-[20px] text-[13.5px] py-2.5 px-3.5 cursor-pointer focus:bg-muted font-medium">1 hr</SelectItem>
                        <SelectItem value="120" className="rounded-[20px] text-[13.5px] py-2.5 px-3.5 cursor-pointer focus:bg-muted font-medium">2 hr</SelectItem>
                        <SelectItem value="300" className="rounded-[20px] text-[13.5px] py-2.5 px-3.5 cursor-pointer focus:bg-muted font-medium">5 hr</SelectItem>
                      </SelectContent>
                    </Select>
                  }
                />
                <Row
                  icon={<RowIcon icon={Lock} />}
                  label="Lock Now"
                  expandable
                  hint="Lock Fazer on every device right away."
                  end={
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="rounded-full"
                      disabled={busy || lockingNow}
                      onClick={() => void lockNow()}
                    >
                      {lockingNow ? "Locking..." : "Lock Now"}
                    </Button>
                  }
                />
              </>
            ) : null}
          </Group>
          <Group id="approvals" title="Payment Credentials">
            <PasswordRow />
            <PasskeysRow />
          </Group>
        </>
      ) : null}

      {mounted && typeof document !== "undefined"
        ? createPortal(
            <FloatingAsidePortal isOpen={dirty || Boolean(problem)} zIndex="z-[120]" placement="main-center">
            <AnimatePresence>
              {dirty || problem ? (
                <motion.div
                  initial={{ y: 80, opacity: 0, scale: 0.96 }}
                  animate={{ y: 0, opacity: 1, scale: 1 }}
                  exit={{ y: 80, opacity: 0, scale: 0.96 }}
                  transition={{ type: "spring", stiffness: 420, damping: 32 }}
                  className="pointer-events-none mb-[env(safe-area-inset-bottom)]"
                >
                  <div className="mx-auto flex w-full justify-center pointer-events-none [&>*]:pointer-events-auto">
                      <div className="surface w-full max-w-[420px] space-y-3 rounded-[28px] p-4 sm:p-5 shadow-[0_20px_50px_rgba(3,29,68,0.25),0_6px_20px_rgba(0,0,0,0.08)] border border-border/80 backdrop-blur-2xl bg-card/95">
                        <ApprovalPrompt approver={approver} />
                        {problem ? (
                          <div role="alert" className="text-sm text-destructive">
                            <p className="text-pretty">{problem.message}</p>
                            {problem.link ? (
                              problem.link.href === "/settings" && onOpenAccounts ? (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  className="mt-2.5"
                                  onClick={() => {
                                    setProblem(null);
                                    onOpenAccounts();
                                  }}
                                >
                                  {problem.link.label}
                                </Button>
                              ) : (
                                <Button asChild variant="secondary" size="sm" className="mt-2.5">
                                  {problem.link.newTab ? (
                                    <a href={problem.link.href} target="_blank" rel="noopener">
                                      {problem.link.label}
                                    </a>
                                  ) : (
                                    <Link href={problem.link.href}>{problem.link.label}</Link>
                                  )}
                                </Button>
                              )
                            ) : null}
                          </div>
                        ) : null}
                        {/* When the approval prompt is showing, hide save/discard, the prompt has its own buttons */}
                        {!approver.ask ? (
                          <>
                            {needsPasskey ? (
                              <p className="flex items-center gap-2 px-1 text-xs sm:text-sm text-muted-foreground">
                                <Fingerprint className="size-4 shrink-0 text-primary" aria-hidden="true" />
                                {passkeyNote}
                              </p>
                            ) : null}
                            <div ref={setSaveEl} className="flex flex-col gap-2">
                              <Button
                                size="lg"
                                className="w-full rounded-full h-11 text-[15px] font-semibold tracking-[-0.01em] bg-theme-btn text-white hover:opacity-95 shadow-none active:scale-[0.98] transition-all cursor-pointer"
                                onClick={save}
                                disabled={!next || !dirty || busy || saveBlocked}
                              >
                                {phase === "passkey"
                                  ? "Waiting for your passkey…"
                                  : phase === "password"
                                    ? "Waiting for your password…"
                                    : phase === "saving"
                                      ? "Saving…"
                                      : "Save changes"}
                              </Button>
                              <Button
                                variant="ghost"
                                size="default"
                                className="w-full rounded-full text-sm font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                                onClick={() => {
                                  setDraft(null);
                                  setProblem(null);
                                }}
                                disabled={busy}
                              >
                                Discard
                              </Button>
                            </div>
                          </>
                        ) : null}
                      </div>
                    </div>
                </motion.div>
              ) : null}
            </AnimatePresence>
            </FloatingAsidePortal>,
            document.body,
          )
        : null}
    </>
  );
}
