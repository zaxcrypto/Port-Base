import { DemoFrame } from "@/features/landing-demo/demo-frame";
import { ClaimScene } from "@/features/landing-demo/scenes/claim-scene";

export default function DemoClaimScenePage() {
  return (
    <DemoFrame device="phone">
      <ClaimScene />
    </DemoFrame>
  );
}
