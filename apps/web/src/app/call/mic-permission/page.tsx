import { Suspense } from "react";
import { MicPermissionClient } from "./mic-permission-client";

export default function MicPermissionPage() {
  return (
    <Suspense fallback={null}>
      <MicPermissionClient />
    </Suspense>
  );
}
