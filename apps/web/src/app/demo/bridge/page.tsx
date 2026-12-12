import { DemoFrame } from "@/features/landing-demo/demo-frame";
import { BridgeScene } from "@/features/landing-demo/scenes/bridge-scene";

export default function DemoBridgeScenePage() {
  return (
    <DemoFrame device="phone">
      <BridgeScene />
    </DemoFrame>
  );
}
