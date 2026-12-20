import type { Metadata } from "next";
import { Suspense } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { AuthCompleteView } from "./auth-complete-view";

export const metadata: Metadata = { title: "Signed in to Fazer" };

export default function AuthCompletePage() {
  return (
    <Suspense fallback={<FazerBootScreen />}>
      <AuthCompleteView />
    </Suspense>
  );
}
