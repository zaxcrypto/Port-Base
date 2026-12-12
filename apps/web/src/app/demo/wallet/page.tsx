import { DemoFrame } from "@/features/landing-demo/demo-frame";
import { WalletScene } from "@/features/landing-demo/scenes/wallet-scene";

export default function DemoWalletScenePage() {
  return (
    <DemoFrame device="desktop">
      <WalletScene />
    </DemoFrame>
  );
}
