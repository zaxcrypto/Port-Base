"use client";

import { BlurredHomeSkeleton } from "@/components/mfa-lock-gate";

export function CallHost() {
  return (
    <div className="flex-1 min-h-0 h-full overflow-hidden">
      <BlurredHomeSkeleton />
    </div>
  );
}
