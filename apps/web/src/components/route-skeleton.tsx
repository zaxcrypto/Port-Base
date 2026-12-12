import { Skeleton } from "@/components/ui/skeleton";

/**
 * Middle-column route skeleton: the instant loading shape painted inside the app
 * shell's content column while a route segment streams in. It deliberately renders
 * ONLY content-column shapes - the nav rail, quick-actions aside and mobile tab bar
 * are persistent shell chrome that never re-mounts or skeletonizes on navigation.
 * Never a full-screen splash.
 */
export function RouteSkeleton({ variant = "cards" }: { variant?: "cards" | "rows" | "chat" }) {
  return (
    <div data-route-skeleton={variant} className="flex h-full min-h-0 flex-1 flex-col overflow-hidden pb-0" aria-busy="true" aria-label="Loading">
      {/* Page header shape: back/title row matching every shell page's header */}
      <div className="flex items-center gap-3 px-4 xl:px-6 pt-[18px] pb-4">
        <Skeleton className="h-9 w-9 rounded-full" />
        <Skeleton className="h-6 w-28 rounded-full" />
        <div className="flex-1" />
        <Skeleton className="h-9 w-9 rounded-full" />
      </div>
      <div className="flex flex-1 flex-col gap-4 px-4 xl:px-6 pb-28 xl:pb-0">
        {variant === "cards" && (
          <>
            <Skeleton className="h-36 w-full rounded-[28px]" />
            <Skeleton className="h-24 w-full rounded-[28px]" />
            <Skeleton className="h-24 w-full rounded-[28px]" />
          </>
        )}
        {variant === "rows" && (
          <>
            <Skeleton className="h-14 w-full rounded-full" />
            <Skeleton className="h-14 w-full rounded-full" />
            <Skeleton className="h-14 w-full rounded-full" />
            <Skeleton className="h-40 w-full rounded-[28px]" />
          </>
        )}
        {variant === "chat" && (
          <>
            <div className="flex flex-col gap-3 pt-2">
              <Skeleton className="h-11 w-2/3 rounded-[22px] rounded-bl-md" />
              <Skeleton className="h-11 w-1/2 self-end rounded-[22px] rounded-br-md" />
              <Skeleton className="h-11 w-3/5 rounded-[22px] rounded-bl-md" />
            </div>
            <div className="flex-1" />
            <Skeleton className="h-12 w-full rounded-full" />
          </>
        )}
      </div>
    </div>
  );
}
