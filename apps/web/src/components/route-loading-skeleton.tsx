"use client";

import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";

function normalizeRouteKey(route: string): string {
  const path = route.split("?")[0]?.split("#")[0] ?? "/wallet";
  if (path === "/" || path.startsWith("/wallet")) return "/wallet";
  if (path.startsWith("/send")) return "/send";
  if (path.startsWith("/claim")) return "/claim";
  if (path.startsWith("/bridge")) return "/bridge";
  if (path.startsWith("/swap")) return "/swap";
  if (path.startsWith("/vaults")) return "/vaults";
  if (path.startsWith("/gateway")) return "/gateway";
  if (path.startsWith("/chat")) return "/chat";
  if (path.startsWith("/settings")) return "/settings";
  if (path.startsWith("/activity")) return "/activity";
  if (path.startsWith("/profile")) return "/profile";
  return path;
}

export function RouteLoadingSkeleton({
  route,
  hideHeader = false,
}: {
  route: string;
  hideHeader?: boolean;
}) {
  const key = normalizeRouteKey(route);

  if (key === "/wallet") {
    return (
      <>
        <span data-testid="route-loading-skeleton" hidden />
        {!hideHeader ? <PageHeader title="Home" hideOnMobile /> : null}
        <div className="flex-1 min-h-0 flex flex-col h-full xl:h-auto overflow-hidden xl:overflow-visible w-full xl:max-w-lg mx-auto">
          <div className="shrink-0 z-10 w-full">
            <div className="bg-theme-hero text-white w-full px-5 pb-6 sm:px-8 rounded-b-[40px] xl:rounded-[32px] pt-[max(env(safe-area-inset-top,0px),16px)] xl:pt-6">
              <div className="flex flex-col items-center justify-center pt-8 sm:pt-10 xl:pt-2 gap-4">
                <Skeleton className="h-14 w-48 rounded-2xl bg-white/15" />
                <div className="flex items-center justify-center gap-6 sm:gap-9 pt-2">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="flex flex-col items-center gap-2">
                      <Skeleton className="size-14 rounded-full bg-white/15" />
                      <Skeleton className="h-3 w-11 rounded-full bg-white/15" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar pb-0 xl:pb-6">
            <div className="pt-4 px-4 sm:px-6 md:px-8 xl:px-4 xl:surface xl:rounded-[28px] xl:p-6 xl:mt-3 pb-28 xl:pb-6 space-y-4">
              <div className="flex items-center gap-6 border-b border-border/60 pb-2.5">
                <Skeleton className="h-4 w-16 rounded-full" />
                <Skeleton className="h-4 w-12 rounded-full" />
                <Skeleton className="h-4 w-16 rounded-full" />
              </div>
              <div className="space-y-3">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-3 rounded-[22px] border border-border/60 bg-card px-4 py-3.5"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Skeleton className="size-9 rounded-full shrink-0" />
                      <div className="space-y-1.5">
                        <Skeleton className="h-3.5 w-24 rounded-full" />
                        <Skeleton className="h-3 w-16 rounded-full" />
                      </div>
                    </div>
                    <Skeleton className="h-4 w-20 rounded-full shrink-0" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (key === "/send") {
    return (
      <>
        <span data-testid="route-loading-skeleton" hidden />
        {!hideHeader ? <PageHeader title="Send" /> : null}
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
          <div className="pb-28 xl:pb-0 space-y-4 pt-2">
            <div className="surface rounded-[28px] p-5 sm:p-6 space-y-5">
              <div className="flex items-center gap-2">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-9 w-20 rounded-full shrink-0" />
                ))}
              </div>
              <Skeleton className="h-12 w-full rounded-2xl" />
              <div className="py-4 flex flex-col items-center gap-3">
                <Skeleton className="h-14 w-40 rounded-2xl" />
                <Skeleton className="h-7 w-28 rounded-full" />
              </div>
              <Skeleton className="h-12 w-full rounded-full" />
            </div>
          </div>
        </div>
      </>
    );
  }

  if (key === "/claim") {
    return (
      <>
        <span data-testid="route-loading-skeleton" hidden />
        {!hideHeader ? <PageHeader title="Claim" /> : null}
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
          <div className="pb-28 xl:pb-0 space-y-4 pt-2">
            <div className="surface rounded-[28px] p-5 sm:p-6 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <Skeleton className="h-5 w-36 rounded-full" />
                <Skeleton className="h-8 w-20 rounded-full shrink-0" />
              </div>
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-border/60 bg-muted/30 px-4 py-3.5"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Skeleton className="size-8 rounded-full shrink-0" />
                    <div className="space-y-1.5">
                      <Skeleton className="h-3.5 w-28 rounded-full" />
                      <Skeleton className="h-3 w-20 rounded-full" />
                    </div>
                  </div>
                  <Skeleton className="h-4 w-20 rounded-full shrink-0" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </>
    );
  }

  if (key === "/bridge") {
    return (
      <>
        <span data-testid="route-loading-skeleton" hidden />
        {!hideHeader ? <PageHeader title="CCTP Bridge" /> : null}
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
          <div className="pb-28 xl:pb-0 pt-2">
            <div className="surface rounded-[28px] p-5 sm:p-6 space-y-6">
              <div className="grid grid-cols-2 gap-3">
                <Skeleton className="h-12 w-full rounded-2xl" />
                <Skeleton className="h-12 w-full rounded-2xl" />
              </div>
              <div className="py-5 flex flex-col items-center gap-3">
                <Skeleton className="h-16 w-36 rounded-2xl" />
                <Skeleton className="h-7 w-36 rounded-full" />
              </div>
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <Skeleton className="h-3.5 w-28 rounded-full" />
                  <Skeleton className="h-3.5 w-16 rounded-full" />
                </div>
                <div className="flex items-center justify-between">
                  <Skeleton className="h-3.5 w-24 rounded-full" />
                  <Skeleton className="h-3.5 w-20 rounded-full" />
                </div>
              </div>
              <Skeleton className="h-12 w-full rounded-full" />
            </div>
          </div>
        </div>
      </>
    );
  }

  if (key === "/vaults") {
    return (
      <>
        <span data-testid="route-loading-skeleton" hidden />
        {!hideHeader ? <PageHeader title="Vaults" /> : null}
        <div className="flex-1 min-h-0 h-full xl:h-auto overflow-hidden xl:overflow-visible w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 flex flex-col">
          <div className="flex items-center gap-2 py-2 shrink-0">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-9 w-22 rounded-full shrink-0" />
            ))}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar pb-0 xl:pb-6">
            <div className="pb-28 xl:pb-0 space-y-4 pt-2">
              <Skeleton className="h-48 w-full rounded-[28px]" />
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="surface rounded-[24px] p-4 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Skeleton className="size-10 rounded-full shrink-0" />
                    <div className="space-y-1.5">
                      <Skeleton className="h-4 w-32 rounded-full" />
                      <Skeleton className="h-3 w-24 rounded-full" />
                    </div>
                  </div>
                  <Skeleton className="h-8 w-20 rounded-full shrink-0" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </>
    );
  }

  if (key === "/gateway") {
    return (
      <>
        <span data-testid="route-loading-skeleton" hidden />
        {!hideHeader ? <PageHeader title="Circle Gateway" /> : null}
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
          <div className="pb-28 xl:pb-44 pt-2 space-y-4">
            <div className="rounded-[28px] sm:rounded-[32px] bg-card border border-border/80 shadow-xs p-4 sm:p-5 space-y-3.5">
              <div className="flex items-center justify-center gap-2 pt-0.5 pb-0.5">
                <Skeleton className="h-4 w-36 rounded-full" />
                <Skeleton className="h-6 w-20 rounded-full" />
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-4 py-3 rounded-2xl bg-muted/40 border border-border/70">
                  <Skeleton className="h-4 w-32 rounded-full" />
                  <Skeleton className="h-4 w-20 rounded-full shrink-0" />
                </div>
                <div className="flex items-center justify-between gap-2 px-4 py-3 rounded-2xl bg-muted/40 border border-border/70">
                  <Skeleton className="h-4 w-36 rounded-full" />
                  <Skeleton className="h-4 w-20 rounded-full shrink-0" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-0.5">
                <Skeleton className="h-10 w-full rounded-full" />
                <Skeleton className="h-10 w-full rounded-full" />
                <Skeleton className="h-10 w-full rounded-full" />
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (key === "/chat") {
    return (
      <>
        <span data-testid="route-loading-skeleton" hidden />
        {!hideHeader ? <PageHeader title="Chat" /> : null}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden h-full w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0">
          <div className="flex-1 min-h-0 surface rounded-[28px] overflow-hidden flex flex-col mb-0">
            <div className="px-4 py-3.5 border-b border-border/50 flex items-center justify-between">
              <Skeleton className="size-9 rounded-full shrink-0" />
              <Skeleton className="h-5 w-28 rounded-full" />
              <Skeleton className="size-9 rounded-full shrink-0" />
            </div>
            <div className="p-3 border-b border-border/50 flex items-center gap-2">
              <Skeleton className="h-9.5 w-full rounded-full" />
              <Skeleton className="size-9.5 rounded-full shrink-0" />
            </div>
            <div className="p-4 space-y-4 flex-1 overflow-hidden">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="size-11 rounded-full shrink-0" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-3.5 w-32 rounded-full" />
                    <Skeleton className="h-3 w-48 rounded-full" />
                  </div>
                  <Skeleton className="h-3 w-10 rounded-full shrink-0" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </>
    );
  }

  if (key === "/profile") {
    return (
      <>
        <span data-testid="route-loading-skeleton" hidden />
        {!hideHeader ? <PageHeader title="Profile" /> : null}
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
          <div className="space-y-4 pb-28 xl:pb-0 pt-2">
            <Skeleton className="h-48 w-full rounded-[24px]" />
            <Skeleton className="h-28 w-full rounded-[24px]" />
            <Skeleton className="h-44 w-full rounded-[24px]" />
          </div>
        </div>
      </>
    );
  }

  const title = key === "/activity" ? "Activity" : key === "/settings" ? "Settings" : "Loading";
  return (
    <>
      <span data-testid="route-loading-skeleton" hidden />
      {!hideHeader ? <PageHeader title={title} /> : null}
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="pb-28 xl:pb-0 pt-2">
          <div className="surface rounded-[28px] p-5 space-y-3.5">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                className="flex items-center justify-between gap-3 py-2 border-b border-border/40 last:border-b-0"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Skeleton className="size-9 rounded-full shrink-0" />
                  <Skeleton className="h-4 w-36 rounded-full" />
                </div>
                <Skeleton className="h-4 w-16 rounded-full shrink-0" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
