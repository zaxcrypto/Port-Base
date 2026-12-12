import { DemoFrame } from "@/features/landing-demo/demo-frame";
import { SendScene } from "@/features/landing-demo/scenes/send-scene";

export default function DemoSendScenePage() {
  return (
    <DemoFrame device="phone">
      <SendScene />
    </DemoFrame>
  );
}
