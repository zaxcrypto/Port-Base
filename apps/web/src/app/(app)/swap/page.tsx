import { Suspense } from "react";
import { RouteSkeleton } from "@/components/route-skeleton";
import { SwapPageClient } from "./swap-page-client";

export default function SwapPage() {
  return (
    <Suspense fallback={<RouteSkeleton variant="cards" />}>
      <SwapPageClient />
    </Suspense>
  );
}
