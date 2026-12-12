import { Suspense } from "react";
import { SurfaceAwareShell } from "@/components/extension-surface-shell";
import { FazerBootScreen } from "@/components/fazer-boot";
import { redirectIfSetupIncomplete } from "@/lib/setup-guard";
import { readProtectedShellBootstrap } from "@/lib/server-shell-bootstrap";
import { ShellBootstrapProvider } from "@/lib/shell-bootstrap-context";

// This shell reads the session server-side to gate unfinished onboarding, so it must
// block on the request instead of prerendering - same as /setup. The reads sit in
// BootstrappedShell behind Suspense (see (app)/layout.tsx): every request keeps the single
// FazerBootScreen boot splash until the lock state resolves - never a home skeleton before it.
export const instant = false;

export default function RefundsLayout({ children }: LayoutProps<"/refunds">) {
  return (
    <Suspense fallback={<FazerBootScreen />}>
      <BootstrappedShell>{children}</BootstrappedShell>
    </Suspense>
  );
}

async function BootstrappedShell({ children }: { children: React.ReactNode }) {
  const [, shellBootstrap] = await Promise.all([
    redirectIfSetupIncomplete("/refunds"),
    readProtectedShellBootstrap(),
  ]);
  return (
    <ShellBootstrapProvider value={shellBootstrap}>
      <Suspense>{/* Surface reads search params */}
        <SurfaceAwareShell protect>{children}</SurfaceAwareShell>
      </Suspense>
    </ShellBootstrapProvider>
  );
}
