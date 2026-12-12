import { Suspense } from "react";
import { AppShell } from "@/components/app-shell";
import { FazerBootScreen } from "@/components/fazer-boot";
import { readProtectedShellBootstrap } from "@/lib/server-shell-bootstrap";
import { ShellBootstrapProvider } from "@/lib/shell-bootstrap-context";
import { redirectIfSetupIncomplete } from "@/lib/setup-guard";

// The shell reads the session server-side so it must block on the request instead of
// prerendering. Those reads used to run at this layout's top level, which held the whole
// (app) subtree inside the root app/loading.tsx Suspense boundary: every protected-page
// reload painted the full-screen FazerBootScreen splash for the entire bootstrap, and the
// nested (app)/loading.tsx could never cover the layout's own await. The reads now live in
// BootstrappedShell behind its own Suspense boundary, so the first flush is this layout's
// fallback instead.
//
// Which fallback: FazerBootScreen is the ONLY initial loading view, for every request. The
// server cannot know whether the account is App Lock locked until BootstrappedShell resolves,
// and a home-chrome skeleton painted before that verdict flashes in front of the lock screen
// for locked users. The splash stays up (its shimmer phase is shared across splash instances,
// see useBootShimmerSync) and hands off directly to the lock screen or the shell.
//
// Both server guards live in BootstrappedShell and nowhere else. Setup completion is
// monotonic, so re-checking it on every navigation can never fire; an engaged App Lock is
// covered mid-session by the client-side ShellAppLockGate and server-side by every API's own
// lock enforcement - the per-navigation layout re-checks only added a serial DB waterfall
// to every route switch without protecting anything extra.
export const instant = false;

export default function AppGroupLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<FazerBootScreen />}>
      <BootstrappedShell>{children}</BootstrappedShell>
    </Suspense>
  );
}

async function BootstrappedShell({ children }: { children: React.ReactNode }) {
  const [, shellBootstrap] = await Promise.all([
    redirectIfSetupIncomplete("/"),
    readProtectedShellBootstrap(),
  ]);
  return (
    <ShellBootstrapProvider value={shellBootstrap}>
      <AppShell protect>{children}</AppShell>
    </ShellBootstrapProvider>
  );
}
