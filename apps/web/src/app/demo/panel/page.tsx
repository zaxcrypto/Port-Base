import { DemoFrame } from "@/features/landing-demo/demo-frame";
import { PanelScene } from "@/features/landing-demo/scenes/panel-scene";

export default function DemoPanelScenePage() {
  return (
    <DemoFrame device="panel">
      <PanelScene />
    </DemoFrame>
  );
}
