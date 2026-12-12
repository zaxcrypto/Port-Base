"use client";

import { Lock } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TwoStepWizard } from "@/features/profile/two-step-wizard";
import { useSession } from "@/components/session";
import { Row } from "./rows";

/**
 * The Two-Step Verification row inside Settings → Login Protection: Off/On state with a Set up or
 * Manage button opening the TwoStepWizard. Reads `twoStepEnabled` from the shared `/api/me` session
 * so it never needs its own fetch or loading state beyond the session's.
 */
export function TwoStepRow() {
  const { session } = useSession();
  const [wizardOpen, setWizardOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const ready = session.status === "signed-in";
  const enabled = ready && session.security.twoStepEnabled === true;

  const end = !ready ? (
    <Skeleton className="h-8 w-20 rounded-full bg-muted" />
  ) : (
    <div className="flex items-center gap-2.5 shrink-0">
      <span className={`text-[12px] font-semibold whitespace-nowrap ${enabled ? "text-success" : "text-muted-foreground"}`}>
        {enabled ? "On" : "Off"}
      </span>
      <Button variant="secondary" size="sm" onClick={() => setWizardOpen(true)}>
        {enabled ? "Manage" : "Set up"}
      </Button>
    </div>
  );

  return (
    <>
      <Row
        id="two-step-verification"
        icon={<Lock className="size-[18px]" strokeWidth={2} />}
        label="Two-Step Verification"
        end={end}
      />
      <TwoStepWizard
        key={refreshKey}
        isOpen={wizardOpen}
        onClose={() => setWizardOpen(false)}
        enabled={enabled}
        onStatusChanged={() => setRefreshKey((k) => k + 1)}
      />
    </>
  );
}
