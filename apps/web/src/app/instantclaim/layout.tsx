import { Suspense } from "react";
import { SurfaceAwareShell } from "@/components/extension-surface-shell";

export default function InstantClaimLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <Suspense>{/* Surface reads search params */}<SurfaceAwareShell>{children}</SurfaceAwareShell></Suspense>;
}

