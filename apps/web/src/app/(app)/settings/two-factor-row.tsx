"use client";

import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { TwoFactorWizard } from "@/features/profile/two-factor-wizard";
import { fetchWithMfaStepUp } from "@/lib/mfa-step-up-bus";
import { notifyTwoFactorStatusChanged, useTwoFactorStatus } from "@/lib/use-two-factor-status";
import { Row } from "./rows";

/**
 * Unified 2FA entry point inside Settings -> Limits & Approvals (Approvals card).
 * Reads the exact same shared 2FA status store and opens the exact same TwoFactorWizard
 * used by Profile -> Privacy.
 */
function useInternalPolicyToggle() {
  const { status } = useTwoFactorStatus(true);
  const [togglingInternal, setTogglingInternal] = useState(false);
  const requireInternal2fa = status?.requireInternal2fa === true;

  const handleToggleInternal = async (next: boolean) => {
    if (togglingInternal) return;
    setTogglingInternal(true);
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
        if (body?.error?.message) toast.error(body.error.message);
        return;
      }
      notifyTwoFactorStatusChanged({ requireInternal2fa: next });
      toast.success(next ? "2FA enabled for internal activities" : "2FA set to external transfers only");
    } finally {
      setTogglingInternal(false);
    }
  };
  return { requireInternal2fa, togglingInternal, handleToggleInternal };
}

/** The "Require 2FA for internal activities" toggle - a transaction rule, lives in Limits & Approvals. */
export function TwoFactorInternalPolicyRow() {
  const { status, loading } = useTwoFactorStatus(true);
  const { requireInternal2fa, togglingInternal, handleToggleInternal } = useInternalPolicyToggle();
  if (loading || status?.enabled !== true) return null;
  return (
    <Row
      id="two-factor-internal"
      icon={<ShieldCheck className="size-[18px]" strokeWidth={2} />}
      label="Require 2FA for internal activities"
      expandable
      hint="Ask for a 2FA code when changing security settings too, not only for outbound transfers."
      end={
        <Switch
          aria-label="Require 2FA for internal activities"
          checked={requireInternal2fa}
          disabled={togglingInternal}
          onCheckedChange={(checked) => void handleToggleInternal(checked)}
        />
      }
    />
  );
}

export function TwoFactorRow() {
  const { status, loading } = useTwoFactorStatus(true);
  const [wizardOpen, setWizardOpen] = useState(false);

  const enabled = status?.enabled === true;

  const end = loading ? (
    <Skeleton className="h-8 w-20 rounded-full bg-muted" />
  ) : enabled ? (
    <div className="flex items-center gap-2.5 shrink-0">
      <span className="text-[12px] font-semibold text-success whitespace-nowrap">
        Enabled
      </span>
      <Button variant="secondary" size="sm" onClick={() => setWizardOpen(true)}>
        Manage
      </Button>
    </div>
  ) : (
    <Button variant="secondary" size="sm" onClick={() => setWizardOpen(true)}>
      Set up
    </Button>
  );

  return (
    <>
      <Row
        id="two-factor"
        icon={<ShieldCheck className="size-[18px]" strokeWidth={2} />}
        label="Two-Factor Auth (2FA)"
        end={end}
      />
      <TwoFactorWizard isOpen={wizardOpen} onClose={() => setWizardOpen(false)} />
    </>
  );
}
