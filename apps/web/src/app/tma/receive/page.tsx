import { Suspense } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { TmaReceiveView } from "./tma-receive-view";

export const instant = false;

export default function TmaReceivePage() {
  return (
    <Suspense fallback={<FazerBootScreen label="Opening Receive" />}>
      <TmaReceiveView />
    </Suspense>
  );
}
