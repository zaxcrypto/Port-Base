import { Suspense } from "react";
import { BridgePageClient } from "./bridge-page-client";

export default function BridgePage() {
  return (
    <Suspense fallback={null}>
      <BridgePageClient />
    </Suspense>
  );
}
