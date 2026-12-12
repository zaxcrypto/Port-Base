import { Suspense } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { formatUsdc } from "@/lib/chain";
import { DEFAULT_POLICY } from "@/lib/policy";
import { TmaSendView } from "./tma-send-view";

export const instant = false;

export default function TmaSendPage() {
  return (
    <Suspense fallback={<FazerBootScreen label="Opening Send" />}>
      <TmaSendView passkeyAbove={formatUsdc(DEFAULT_POLICY.passkeyThreshold)} />
    </Suspense>
  );
}
