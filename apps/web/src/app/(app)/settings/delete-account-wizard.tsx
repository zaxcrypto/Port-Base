"use client";

import { useCallback, useState } from "react";
import { Check, ChevronLeft, RotateCw, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import Link from "next/link";
import { DrawerPortal } from "@/components/drawer-shell";
import { toast } from "@/components/dynamic-island-toast";
import { PinPad } from "@/components/pin-pad";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { approvalsResponse, type ApprovalsResponse } from "@/lib/api/contract";
import { useApi, type Remote } from "@/lib/api/use-api";
import { cn } from "@/lib/utils";
import { Group, Row } from "./rows";

const REQUIRED_PHRASE = "Delete My Account";

export type DeleteVerificationMode = "pin" | "password" | "unset" | "loading" | "failed";

export function resolveDeleteVerificationMode(
  balanceApprovalKind: "pin" | "password" | null | undefined,
  approvalsRemote: Remote<ApprovalsResponse>,
): DeleteVerificationMode {
  if (balanceApprovalKind === "pin") return "pin";
  if (balanceApprovalKind === "password") return "password";
  if (balanceApprovalKind === null) return "unset";
  if (approvalsRemote.status === "ready") {
    if (approvalsRemote.data.pin === true || approvalsRemote.data.password.kind === "pin") return "pin";
    if (approvalsRemote.data.password.set) return "password";
    return "unset";
  }
  return approvalsRemote.status === "failed" ? "failed" : "loading";
}

interface BalanceItem {
  id: string;
  label: string;
  icon: string;
  usdc: number;
}

interface BalanceCheckState {
  totalUsdc: number;
  maxAllowedUsdc: number;
  canDelete: boolean;
  items: BalanceItem[];
  approvalKind?: "pin" | "password" | null;
}

export function DeleteAccountWizard({
  isOpen,
  onClose,
  approvalsRemote,
  onRetryApprovals,
}: {
  isOpen: boolean;
  onClose: () => void;
  approvalsRemote: Remote<ApprovalsResponse>;
  onRetryApprovals: () => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [acknowledged, setAcknowledged] = useState(false);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [balanceCheck, setBalanceCheck] = useState<BalanceCheckState | null>(null);
  const [phrase, setPhrase] = useState("");
  const [password, setPassword] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const verificationMode = resolveDeleteVerificationMode(
    balanceCheck?.approvalKind,
    approvalsRemote,
  );
  const isPin = verificationMode === "pin";
  const hasPassword = verificationMode === "pin" || verificationMode === "password";

  const fetchLiveBalanceCheck = useCallback(async () => {
    setBalanceLoading(true);
    setBalanceError(null);
    try {
      const res = await fetch("/api/account/delete-check", { cache: "no-store" });
      const json = (await res.json().catch(() => null)) as
        | (BalanceCheckState & { error?: { message?: string } })
        | null;
      if (!res.ok || !json || typeof json.totalUsdc !== "number") {
        setBalanceError(json?.error?.message || "Couldn't check live wallet balances.");
        setBalanceCheck(null);
        return;
      }
      setBalanceCheck(json);
    } catch {
      setBalanceError("Network error while checking live wallet balances.");
      setBalanceCheck(null);
    } finally {
      setBalanceLoading(false);
    }
  }, []);

  const handleClose = () => {
    if (isDeleting) return;
    setStep(1);
    setAcknowledged(false);
    setBalanceLoading(false);
    setBalanceError(null);
    setBalanceCheck(null);
    setPhrase("");
    setPassword("");
    setErrorMsg(null);
    onClose();
  };

  const handleDelete = async (secretOverride?: string) => {
    const secret = secretOverride ?? password;
    if (isDeleting || !secret) return;
    setIsDeleting(true);
    setErrorMsg(null);

    try {
      const res = await fetch("/api/account", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          confirmation: REQUIRED_PHRASE,
          ...(isPin ? { pin: secret } : { password: secret }),
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        deleted?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !json?.deleted) {
        setErrorMsg(
          json?.error?.message ||
            (isPin
              ? "Couldn't delete account. Check your Payment PIN and try again."
              : "Couldn't delete account. Check your password and try again."),
        );
        if (isPin) setPassword("");
        setIsDeleting(false);
        return;
      }

      toast.success("Account permanently deleted");
      window.location.assign("/sign-in");
    } catch {
      setErrorMsg("Network error. Please try again.");
      if (isPin) setPassword("");
      setIsDeleting(false);
    }
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={handleClose} zIndex="z-50">
      <motion.div
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[88dvh] select-none transform-gpu"
      >
        {/* Top Drag Handle */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />

        {/* 3-Column Header */}
        <div className="grid grid-cols-3 items-center px-5 pt-2.5 pb-2">
          <div className="flex items-center justify-start">
            {step > 1 ? (
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  setErrorMsg(null);
                  setStep((s) => (s === 4 ? 3 : s === 3 ? 2 : 1));
                }}
                className="inline-flex items-center gap-1 text-[12.5px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
              >
                <ChevronLeft className="size-4" />
                <span>Back</span>
              </button>
            ) : (
              <span className="text-[12.5px] font-medium text-muted-foreground">
                Danger Zone
              </span>
            )}
          </div>

          <span className="text-[13.5px] font-bold text-foreground tracking-tight text-center whitespace-nowrap">
            Delete Account
            <span className="ml-1.5 text-[12px] font-medium text-muted-foreground">
              ({step}/4)
            </span>
          </span>

          <div className="flex items-center justify-end">
            <button
              type="button"
              disabled={isDeleting}
              onClick={handleClose}
              aria-label="Close"
              className="p-1.5 -mr-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/80 transition-colors cursor-pointer disabled:opacity-50"
            >
              <X className="size-4.5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="px-5 pt-2.5 pb-[max(20px,env(safe-area-inset-bottom))]">
          <AnimatePresence mode="wait">
            {step === 1 ? (
              <motion.div
                key="del-step-1"
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -8 }}
                transition={{ duration: 0.18 }}
                className="flex flex-col gap-3.5"
              >
                <div className="space-y-2.5">
                  <div className="space-y-1">
                    <p className="text-[14.5px] font-bold text-destructive">
                      This action cannot be undone
                    </p>
                    <p className="text-[12.5px] text-muted-foreground leading-snug">
                      Deleting your Fazer account permanently erases your profile, passkeys, linked social identities, and records.
                    </p>
                  </div>

                  <div className="rounded-2xl bg-muted/40 border border-border/70 p-3 space-y-2 text-[12px] text-muted-foreground leading-snug">
                    <div className="flex items-start gap-2">
                      <span className="size-1.5 rounded-full bg-destructive mt-1.5 shrink-0" />
                      <p>
                        <span className="font-semibold text-foreground">Wallet access lost forever:</span>{" "}
                        Any USDC left in your wallet, Gateway, or Vaults cannot be recovered.
                      </p>
                    </div>
                    <div className="flex items-start gap-2">
                      <span className="size-1.5 rounded-full bg-destructive mt-1.5 shrink-0" />
                      <p>
                        <span className="font-semibold text-foreground">Future deposits inaccessible:</span>{" "}
                        Funds sent to your old EVM or Solana address later cannot be accessed.
                      </p>
                    </div>
                    <div className="flex items-start gap-2">
                      <span className="size-1.5 rounded-full bg-foreground/60 mt-1.5 shrink-0" />
                      <p>
                        <span className="font-semibold text-foreground">Fresh wallet on re-signup:</span>{" "}
                        Signing in again creates a brand-new account and wallet address.
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setAcknowledged(!acknowledged)}
                    className="w-full flex items-start gap-2.5 p-3 rounded-2xl border border-border/70 bg-background hover:bg-muted/40 transition-colors text-left cursor-pointer"
                  >
                    <span
                      className={cn(
                        "size-4.5 rounded-full border flex items-center justify-center shrink-0 mt-0.5 transition-colors",
                        acknowledged
                          ? "bg-destructive border-destructive text-white"
                          : "border-muted-foreground/40 bg-background",
                      )}
                    >
                      {acknowledged ? <Check className="size-3 stroke-[2.8]" /> : null}
                    </span>
                    <span className="text-[12.5px] font-medium text-foreground leading-snug">
                      I understand this is permanent and funds at my old address cannot be recovered.
                    </span>
                  </button>
                </div>

                <div className="flex justify-center">
                  <button
                    type="button"
                    disabled={!acknowledged}
                    onClick={() => {
                      setStep(2);
                      void fetchLiveBalanceCheck();
                    }}
                    className={cn(
                      "w-full h-11 rounded-full text-[14px] font-semibold tracking-tight transition-all flex items-center justify-center",
                      acknowledged
                        ? "bg-destructive hover:bg-destructive-hover text-white active:scale-[0.98] cursor-pointer"
                        : "bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-slate-200/60 dark:border-white/5",
                    )}
                  >
                    Continue
                  </button>
                </div>
              </motion.div>
            ) : step === 2 ? (
              <motion.div
                key="del-step-2"
                initial={{ opacity: 0, x: 8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -8 }}
                transition={{ duration: 0.18 }}
                className="min-h-[340px] flex flex-col justify-between gap-6 py-1"
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="text-[15.5px] font-bold text-foreground">
                        Live Wallet Balance Check
                      </p>
                      <p className="text-[13px] text-muted-foreground leading-relaxed">
                        For your safety, accounts holding more than 1.00 USDC cannot be deleted until funds are withdrawn.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={balanceLoading}
                      onClick={() => void fetchLiveBalanceCheck()}
                      className="px-3.5 h-8 rounded-full border border-border bg-muted/40 hover:bg-muted text-[12px] font-semibold text-foreground transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {balanceLoading ? "Checking..." : "Refresh"}
                    </button>
                  </div>

                  {balanceLoading ? (
                    <div className="rounded-2xl border border-border/70 bg-muted/30 p-4 space-y-3">
                      <div className="flex items-center justify-between pb-2 border-b border-border/50">
                        <Skeleton className="h-4 w-28 rounded-full bg-muted" />
                        <Skeleton className="h-5 w-24 rounded-full bg-muted" />
                      </div>
                      {Array.from({ length: 3 }).map((_, idx) => (
                        <div key={idx} className="flex items-center justify-between py-1">
                          <div className="flex items-center gap-2.5">
                            <Skeleton className="size-6 rounded-full bg-muted" />
                            <Skeleton className="h-4 w-32 rounded-full bg-muted" />
                          </div>
                          <Skeleton className="h-4 w-20 rounded-full bg-muted" />
                        </div>
                      ))}
                    </div>
                  ) : balanceError ? (
                    <div className="rounded-2xl border border-border/70 bg-muted/30 p-4 space-y-3">
                      <p className="text-[13px] font-medium text-destructive">
                        {balanceError}
                      </p>
                    </div>
                  ) : balanceCheck ? (
                    <div className="space-y-3">
                      <div className="rounded-2xl border border-border/70 bg-muted/30 fazer-divide overflow-hidden">
                        <div className="flex items-center justify-between px-4 py-3 bg-muted/40">
                          <span className="text-[13px] font-medium text-muted-foreground">
                            Total Live Balance
                          </span>
                          <span
                            className={cn(
                              "text-[15px] font-bold fazer-num",
                              balanceCheck.canDelete
                                ? "text-success"
                                : "text-destructive",
                            )}
                          >
                            {balanceCheck.totalUsdc.toLocaleString("en-US", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 4,
                            })}{" "}
                            USDC
                          </span>
                        </div>

                        {balanceCheck.items.length > 0 ? (
                          <div className="max-h-44 overflow-y-auto thin-scrollbar fazer-divide">
                            {balanceCheck.items.map((item) => (
                              <div
                                key={item.id}
                                className="flex items-center justify-between gap-3 px-4 py-2.5"
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <Image
                                    src={item.icon}
                                    alt={item.label}
                                    width={20}
                                    height={20}
                                    className="size-5 rounded-full object-contain shrink-0"
                                  />
                                  <span className="text-[13px] font-medium text-foreground truncate">
                                    {item.label}
                                  </span>
                                </div>
                                <span className="text-[13px] font-semibold text-foreground fazer-num shrink-0">
                                  {item.usdc.toLocaleString("en-US", {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 4,
                                  })}{" "}
                                  USDC
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="px-4 py-3 text-[13px] text-muted-foreground">
                            No USDC balances detected across supported chains or Gateway.
                          </div>
                        )}
                      </div>

                      {!balanceCheck.canDelete ? (
                        <p className="text-[13px] font-medium text-destructive leading-relaxed">
                          Withdraw or send your funds first so your total balance is 1.00 USDC or less before continuing.
                        </p>
                      ) : (
                        <p className="text-[13px] font-medium text-success">
                          Balance check passed ({balanceCheck.totalUsdc.toFixed(2)} USDC). You may proceed.
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  {!balanceLoading && balanceCheck && !balanceCheck.canDelete ? (
                    <Link
                      href="/send"
                      onClick={handleClose}
                      className="min-w-[180px] px-7 h-10.5 rounded-full bg-theme-btn text-white text-[13.5px] font-semibold tracking-tight flex items-center justify-center hover:brightness-105 active:scale-[0.98] transition-all"
                    >
                      Withdraw / Send Funds
                    </Link>
                  ) : null}

                  <button
                    type="button"
                    disabled={balanceLoading || !balanceCheck?.canDelete}
                    onClick={() => setStep(3)}
                    className={cn(
                      "min-w-[180px] px-8 h-10.5 rounded-full text-[13.5px] font-semibold tracking-tight transition-all flex items-center justify-center",
                      !balanceLoading && balanceCheck?.canDelete
                        ? "bg-destructive hover:bg-destructive-hover text-white active:scale-[0.98] cursor-pointer"
                        : "bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-slate-200/60 dark:border-white/5",
                    )}
                  >
                    Continue
                  </button>
                </div>
              </motion.div>
            ) : step === 3 ? (
              <motion.div
                key="del-step-3"
                initial={{ opacity: 0, x: 8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -8 }}
                transition={{ duration: 0.18 }}
                className="min-h-[340px] flex flex-col justify-between gap-6 py-2"
              >
                <div className="space-y-5">
                  <div className="space-y-2">
                    <p className="text-[15.5px] font-bold text-foreground">
                      Confirm deletion phrase
                    </p>
                    <p className="text-[13.5px] text-muted-foreground leading-relaxed">
                      To verify, type{" "}
                      <span className="font-semibold text-destructive select-all">
                        {REQUIRED_PHRASE}
                      </span>{" "}
                      below:
                    </p>
                  </div>

                  <Input
                    value={phrase}
                    onChange={(e) => setPhrase(e.target.value)}
                    placeholder={REQUIRED_PHRASE}
                    autoComplete="off"
                    autoFocus
                    className="h-12 rounded-2xl px-4 text-[14.5px] font-medium border-border/80 bg-muted/40 focus:bg-background"
                  />
                </div>

                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    disabled={phrase.trim() !== REQUIRED_PHRASE}
                    onClick={() => {
                      setErrorMsg(null);
                      setStep(4);
                    }}
                    className={cn(
                      "min-w-[190px] px-8 h-10.5 rounded-full text-[13.5px] font-semibold tracking-tight transition-all flex items-center justify-center",
                      phrase.trim() === REQUIRED_PHRASE
                        ? "bg-destructive hover:bg-destructive-hover text-white active:scale-[0.98] cursor-pointer"
                        : "bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-slate-200/60 dark:border-white/5",
                    )}
                  >
                    Continue
                  </button>
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="del-step-4"
                initial={{ opacity: 0, x: 8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -8 }}
                transition={{ duration: 0.18 }}
                className="flex flex-col gap-4 py-1"
              >
                {verificationMode === "loading" ? (
                  <div className="space-y-3 py-4 text-center">
                    <Skeleton className="h-5 w-48 mx-auto rounded-lg" />
                    <Skeleton className="h-4 w-64 mx-auto rounded-lg" />
                    <Skeleton className="h-12 w-full rounded-2xl mt-2" />
                  </div>
                ) : verificationMode === "failed" ? (
                  <div className="space-y-3 py-2 text-center">
                    <div className="space-y-1">
                      <p className="text-[15.5px] font-bold text-foreground">
                        Couldn&apos;t load verification method
                      </p>
                      <p className="text-[13px] text-muted-foreground leading-snug">
                        Check your connection and retry to verify with your Payment PIN.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onRetryApprovals}
                      className="w-full h-11 rounded-full bg-card text-foreground border border-border/80 shadow-xs hover:bg-muted/40 dark:bg-foreground dark:text-background dark:border-transparent dark:hover:opacity-90 text-[14px] font-semibold tracking-tight active:scale-[0.98] transition-all flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <RotateCw className="size-4" />
                      <span>Retry</span>
                    </button>
                  </div>
                ) : (
                  <>
                    <div className={cn("space-y-3", isPin && "text-center")}>
                      <div className="space-y-1">
                        <p className="text-[15.5px] font-bold text-foreground">
                          {isPin ? "Enter your 6-digit Payment PIN" : "Verify your Fazer password"}
                        </p>
                        <p className="text-[13px] text-muted-foreground leading-snug">
                          {!hasPassword
                            ? "You must set a 6-digit Payment PIN in Security Settings first before deleting your account."
                            : isPin
                              ? isDeleting
                                ? "Permanently deleting your account…"
                                : "Enter your 6-digit PIN to permanently delete your account."
                              : "Enter your password to permanently delete your account."}
                        </p>
                      </div>

                      {hasPassword ? (
                        isPin ? (
                          <PinPad
                            value={password}
                            onChange={(val) => {
                              setPassword(val);
                              if (val.length > 0 && errorMsg) setErrorMsg(null);
                            }}
                            onComplete={(pin) => void handleDelete(pin)}
                            onEscape={handleClose}
                            error={errorMsg}
                            disabled={isDeleting}
                            compact
                          />
                        ) : (
                          <div className="space-y-2.5">
                            <Input
                              type="password"
                              value={password}
                              onChange={(e) => {
                                setPassword(e.target.value);
                                if (errorMsg) setErrorMsg(null);
                              }}
                              placeholder="Enter your password"
                              autoComplete="current-password"
                              autoFocus
                              disabled={isDeleting}
                              className="h-12 rounded-2xl px-4 text-[14.5px] border-border/80 bg-muted/40 focus:bg-background"
                            />
                            {errorMsg ? (
                              <p className="text-[13px] font-medium text-destructive">
                                {errorMsg}
                              </p>
                            ) : null}
                          </div>
                        )
                      ) : null}
                    </div>

                    {!isPin ? (
                      <div className="flex justify-center pt-1">
                        <button
                          type="button"
                          disabled={!hasPassword || !password || isDeleting}
                          onClick={() => void handleDelete()}
                          className={cn(
                            "w-full h-11 rounded-full text-[14px] font-semibold tracking-tight transition-all flex items-center justify-center gap-2",
                            hasPassword && password && !isDeleting
                              ? "bg-destructive hover:bg-destructive-hover text-white active:scale-[0.98] cursor-pointer"
                              : "bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-slate-200/60 dark:border-white/5",
                          )}
                        >
                          {isDeleting ? (
                            <>
                              <RotateCw className="size-4 animate-spin" />
                              <span>Deleting Account...</span>
                            </>
                          ) : (
                            <span>Permanently Delete Account</span>
                          )}
                        </button>
                      </div>
                    ) : null}
                  </>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    </DrawerPortal>
  );
}

export function DangerZoneSection() {
  const { remote: approvalsRemote, reload } = useApi("/api/approvals", approvalsResponse);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);

  return (
    <>
      <Group id="danger-zone" title="Danger Zone">
        <Row
          label={<span className="text-destructive font-semibold">Delete Account</span>}
          end={
            <button
              type="button"
              onClick={() => {
                reload();
                setIsDeleteOpen(true);
              }}
              className="px-5 h-9 rounded-full bg-destructive hover:bg-destructive-hover active:scale-[0.98] text-white text-[13px] font-semibold transition-all cursor-pointer shrink-0"
            >
              Delete
            </button>
          }
        />
      </Group>

      <DeleteAccountWizard
        isOpen={isDeleteOpen}
        onClose={() => setIsDeleteOpen(false)}
        approvalsRemote={approvalsRemote}
        onRetryApprovals={reload}
      />
    </>
  );
}
