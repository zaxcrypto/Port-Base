import { Suspense } from "react";
import { MainRouteViewport, NavTransitionProvider, RailNav, TabBar } from "@/components/app-nav";
import { AsideQuickStart } from "@/components/aside-quick-start";
import { FazerBootScreen } from "@/components/fazer-boot";
import { RequireSession } from "@/components/session";
import { ShellAppLockGate } from "@/components/shell-app-lock-gate";
import { WalletPromoBanner } from "@/components/wallet-promo-banner";

/**
 * The app layout: a nav rail, one content column, and a side column on wide screens.
 * With `protect`, signed-out visitors are sent to sign-in first.
 */
export function AppShell({
  children,
  protect = false,
  currentHref,
}: {
  children: React.ReactNode;
  protect?: boolean;
  /** The rail item to mark current when the URL isn't an app route (the landing demos). */
  currentHref?: string;
}) {
  const shell = (
    <NavTransitionProvider>
      <div
        data-app-shell="true"
        className="mx-auto flex h-full h-[var(--tg-viewport-stable-height,100dvh)] w-full max-w-[1380px] justify-center overflow-hidden px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12"
      >
        <RailNav currentHref={currentHref} />
        <main className="min-w-0 flex-1 flex flex-col h-full overflow-hidden md:overflow-y-auto no-scrollbar md:thin-scrollbar pb-0 md:max-w-lg">
          <MainRouteViewport>{children}</MainRouteViewport>
        </main>
        <aside className="sticky top-0 hidden h-dvh w-[310px] xl:w-[340px] shrink-0 flex-col gap-4 overflow-y-auto overflow-x-hidden no-scrollbar md:thin-scrollbar pt-[54px] pb-6 lg:flex">
          <Suspense fallback={null}>
            <AsideQuickStart />
          </Suspense>
          <WalletPromoBanner flush />
        </aside>
        {/* Bottom gradient fade behind the floating nav bar on mobile: smoothly fades cards out as they scroll down */}
        <div
          id="mobile-bottom-fade"
          className="pointer-events-none fixed bottom-0 inset-x-0 h-32 z-30 bg-gradient-to-t from-background via-background/70 to-transparent md:hidden"
          aria-hidden="true"
        />
        <TabBar />
      </div>
    </NavTransitionProvider>
  );

  if (!protect) return shell;
  return (
    <RequireSession fallback={<FazerBootScreen />}>
      <ShellAppLockGate>{shell}</ShellAppLockGate>
    </RequireSession>
  );
}
