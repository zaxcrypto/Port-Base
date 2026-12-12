import { Suspense } from "react";
import { SurfaceAwareShell } from "@/components/extension-surface-shell";

export default function ClaimLayout({ children }: LayoutProps<"/claim">) {
  return <Suspense>{/* Surface reads search params */}<SurfaceAwareShell>{children}</SurfaceAwareShell></Suspense>;
}
