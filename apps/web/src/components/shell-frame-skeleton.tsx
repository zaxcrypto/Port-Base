import { RouteSkeleton } from "@/components/route-skeleton";
import { Skeleton } from "@/components/ui/skeleton";
import { LogoMark, Wordmark } from "@/components/wordmark";

/**
 * Signed-in reload frame: the app shell's own chrome (nav rail, content column,
 * quick-actions aside, floating tab bar) rendered as pure skeletons while the
 * protected layout's session/App Lock reads stream in behind Suspense.
 * Static only - no session data, no hooks, no private data - so it can paint in
 * the very first HTML flush for anyone who already carries a session cookie.
 */
export function ShellFrameSkeleton() {
  return (
    <div
      data-shell-frame-skeleton="true"
      aria-busy="true"
      aria-label="Loading"
      className="mx-auto flex h-full h-[var(--tg-viewport-stable-height,100dvh)] w-full max-w-[1380px] justify-center overflow-hidden px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12"
    >
      {/* Nav rail (md+ icon-only, xl+ expanded), same box as RailNav */}
      <nav
        aria-hidden="true"
        className="sticky top-0 hidden h-dvh w-[76px] xl:w-[252px] shrink-0 flex-col items-center xl:items-stretch gap-1 px-2 xl:px-3 py-5 md:flex"
      >
        <div className="mb-6 flex h-11 items-center justify-center gap-2 rounded-full xl:justify-start xl:px-4">
          <LogoMark className="xl:hidden" />
          <Wordmark className="hidden xl:inline-flex" />
        </div>
        {Array.from({ length: 7 }, (_, i) => (
          <Skeleton key={i} className="size-12 xl:w-full rounded-full" />
        ))}
        <div className="mt-auto flex w-full shrink-0 justify-center pb-3 xl:block">
          <Skeleton className="size-10 rounded-full" />
        </div>
      </nav>

      <main className="min-w-0 flex-1 flex flex-col h-full overflow-hidden md:overflow-y-auto no-scrollbar md:thin-scrollbar pb-0 md:max-w-lg">
        <RouteSkeleton />
      </main>

      <aside
        aria-hidden="true"
        className="sticky top-0 hidden h-dvh w-[310px] xl:w-[340px] shrink-0 flex-col gap-4 overflow-y-auto overflow-x-hidden no-scrollbar md:thin-scrollbar pt-[54px] pb-6 lg:flex"
      >
        <Skeleton className="h-40 w-full rounded-[28px]" />
        <Skeleton className="h-28 w-full rounded-[28px]" />
      </aside>

      <div
        className="pointer-events-none fixed bottom-0 inset-x-0 h-32 z-30 bg-gradient-to-t from-background via-background/70 to-transparent md:hidden"
        aria-hidden="true"
      />

      {/* Floating tab bar (mobile), same box as TabBar */}
      <nav
        aria-hidden="true"
        className="fixed bottom-5 inset-x-0 flex justify-center z-40 md:hidden"
      >
        <div className="relative flex items-center gap-1 sm:gap-1.5 p-1 rounded-full bg-white/85 dark:bg-card/85 backdrop-blur-2xl border border-white/60 dark:border-border">
          <Skeleton className="size-10 rounded-full" />
          <Skeleton className="size-10 rounded-full" />
          <Skeleton className="h-11 w-[54px] rounded-full mx-0.5" />
          <Skeleton className="size-10 rounded-full" />
          <Skeleton className="size-10 rounded-full" />
        </div>
      </nav>
    </div>
  );
}
