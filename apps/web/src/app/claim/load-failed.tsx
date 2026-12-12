"use client";

import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/messages";

/** A claim view that couldn't load, with the API's word on why and a way to try again. */
export function LoadFailed({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="surface rounded-[28px] p-6">
      <p className="font-semibold tracking-[-0.01em]">Couldn&apos;t load {what}</p>
      <p className="mt-1 text-sm text-pretty text-muted-foreground">
        {errorMessage(error, "Fazer couldn't reach the claim service just now. Try again in a moment.")}
      </p>
      <Button variant="secondary" size="sm" className="mt-3" onClick={onRetry}>
        <RotateCw aria-hidden="true" />
        Try again
      </Button>
    </div>
  );
}
