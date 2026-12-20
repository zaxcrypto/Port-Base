import { Skeleton } from "@/components/ui/skeleton";

/**
 * Middle-column route skeleton: the instant loading shape painted inside the app
 * shell's content column while a route segment streams in. It deliberately renders
 * ONLY content-column shapes - the nav rail, quick-actions aside and mobile tab bar
 * are persistent shell chrome that never re-mounts or skeletonizes on navigation.
 * Never a full-screen splash.
 */
export function RouteSkeleton({
  variant = "cards",
  hideHeader = false,
}: {
  variant?: "cards" | "rows" | "chat";
  /** Pages that already render their real <PageHeader> above the Suspense boundary pass this so
   * the skeleton never paints a second ghost header under it. */
  hideHeader?: boolean;
}) {
  return (
    <div data-route-skeleton={variant} className="flex h-full min-h-0 flex-1 flex-col overflow-hidden pb-0" aria-busy="true" aria-label="Loading">
      {/* Page header shape: back/title row matching every shell page's header */}
      {!hideHeader && (
        <div className="flex items-center gap-3 px-4 md:px-6 pt-[18px] pb-4">
          <Skeleton className="h-9 w-9 rounded-full" />
          <Skeleton className="h-6 w-28 rounded-full" />
          <div className="flex-1" />
          <Skeleton className="h-9 w-9 rounded-full" />
        </div>
      )}
      <div className="flex flex-1 flex-col gap-4 px-4 md:px-6 pb-28 md:pb-0">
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
            {/* Conversation-list rows matching ChatPageView's initial screen, so the skeleton
                never swaps shapes when the real list lands. */}
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3">
                <Skeleton className="size-11 rounded-full shrink-0" />
                <div className="flex flex-1 flex-col gap-2 min-w-0">
                  <Skeleton className="h-4 w-2/5 rounded-full" />
                  <Skeleton className="h-3 w-3/5 rounded-full" />
                </div>
                <Skeleton className="h-3 w-10 rounded-full shrink-0" />
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
