import { Skeleton } from "@/components/ui/skeleton";

/**
 * Structured loading placeholder for `VaultCard`: same outer shell, padding, radii and
 * row geometry as the real card, with shimmering bars and pills where the vault name,
 * curator, Net APY, Total Deposits / Liquidity metrics, exposure icons and action
 * buttons land. Because every section mirrors the live layout 1:1 (mobile row list
 * `sm:hidden`, desktop 4-column row `hidden sm:flex`, `h-11` / `h-10` action pills),
 * the card neither collapses nor grows when real data arrives - zero layout jump,
 * and never a blank empty card shell in light or dark mode.
 */
export function VaultCardSkeleton() {
  return (
    <div
      data-testid="vault-card-skeleton"
      aria-hidden="true"
      className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs select-none"
    >
      {/* Header: token logo + name/curator (left), Net APY (right) - mirrors VaultCard header */}
      <div className="flex items-start justify-between gap-3 pb-3 border-b border-border/40">
        <div className="flex items-center gap-3 min-w-0">
          <Skeleton className="size-10 rounded-full shrink-0" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-32 sm:w-36 rounded-full" />
            <Skeleton className="h-3 w-24 sm:w-28 rounded-full bg-muted/70" />
          </div>
        </div>
        <div className="shrink-0 flex flex-col items-end space-y-1.5 pt-0.5">
          <Skeleton className="h-2.5 w-11 rounded-full bg-muted/70" />
          <Skeleton className="h-6 w-16 rounded-full" />
        </div>
      </div>

      {/* Mobile metric rows (Network, Total Deposits, Liquidity, Curator, Exposure) */}
      <div className="sm:hidden space-y-2.5 py-3 border-t fazer-hairline">
        <div className="flex items-center justify-between h-4">
          <Skeleton className="h-3 w-14 rounded-full bg-muted/70" />
          <Skeleton className="h-3.5 w-20 rounded-full" />
        </div>
        <div className="flex items-center justify-between h-4">
          <Skeleton className="h-3 w-24 rounded-full bg-muted/70" />
          <Skeleton className="h-3.5 w-28 rounded-full" />
        </div>
        <div className="flex items-center justify-between h-4">
          <Skeleton className="h-3 w-14 rounded-full bg-muted/70" />
          <Skeleton className="h-3.5 w-24 rounded-full" />
        </div>
        <div className="flex items-center justify-between h-4">
          <Skeleton className="h-3 w-14 rounded-full bg-muted/70" />
          <Skeleton className="h-3.5 w-20 rounded-full" />
        </div>
        <div className="flex items-center justify-between h-5">
          <Skeleton className="h-3 w-16 rounded-full bg-muted/70" />
          <div className="flex items-center -space-x-1.5">
            {[0, 1, 2].map((coin) => (
              <Skeleton key={coin} className="size-5 rounded-full ring-2 ring-card shrink-0" />
            ))}
          </div>
        </div>
      </div>

      {/* Desktop 4-column metric row: Network | Total Deposits | Available Liquidity | Exposure */}
      <div className="hidden sm:flex items-start justify-between py-3.5">
        <div>
          <Skeleton className="h-3 w-14 rounded-full bg-muted/70" />
          <div className="h-6 flex items-center mt-0.5">
            <Skeleton className="h-3.5 w-14 rounded-full" />
          </div>
        </div>
        <div>
          <Skeleton className="h-3 w-20 rounded-full bg-muted/70" />
          <div className="h-6 flex items-center mt-0.5">
            <Skeleton className="h-3.5 w-16 rounded-full" />
          </div>
        </div>
        <div>
          <Skeleton className="h-3 w-24 rounded-full bg-muted/70" />
          <div className="h-6 flex items-center mt-0.5">
            <Skeleton className="h-3.5 w-16 rounded-full" />
          </div>
        </div>
        <div>
          <Skeleton className="h-3 w-14 rounded-full bg-muted/70" />
          <div className="h-6 flex items-center mt-0.5">
            <div className="flex items-center -space-x-1.5">
              {[0, 1, 2].map((coin) => (
                <Skeleton key={coin} className="size-5 rounded-full ring-2 ring-card shrink-0" />
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Mobile action pill (Deposit) */}
      <div className="sm:hidden pt-1">
        <Skeleton className="h-11 w-full rounded-full" />
      </div>

      {/* Desktop action pills (Details + Deposit) */}
      <div className="hidden sm:grid sm:grid-cols-2 gap-2 pt-1 border-t fazer-hairline">
        <Skeleton className="h-10 w-full rounded-full" />
        <Skeleton className="h-10 w-full rounded-full" />
      </div>
    </div>
  );
}

/**
 * Structured loading placeholder for a My Positions earn card: same shell and anatomy
 * (header with token icon, name and value column, 3-column metric grid, shares line,
 * two action pills) so positions pop in without a layout jump and never as blank boxes.
 */
export function VaultPositionCardSkeleton() {
  return (
    <div
      data-testid="vault-position-card-skeleton"
      aria-hidden="true"
      className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs select-none"
    >
      <div className="flex items-start justify-between gap-3 pb-3 border-b border-border/40">
        <div className="flex items-center gap-3 min-w-0">
          <Skeleton className="size-10 rounded-full shrink-0" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-32 rounded-full" />
            <Skeleton className="h-3 w-28 rounded-full bg-muted/70" />
          </div>
        </div>
        <div className="shrink-0 flex flex-col items-end space-y-1.5 pt-0.5">
          <Skeleton className="h-2.5 w-16 rounded-full bg-muted/70" />
          <Skeleton className="h-5 w-20 rounded-full" />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2.5 py-3">
        {[0, 1, 2].map((col) => (
          <div key={col} className="space-y-1.5">
            <Skeleton className="h-3 w-14 rounded-full bg-muted/70" />
            <Skeleton className="h-3.5 w-16 rounded-full" />
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between pt-1 pb-3.5 border-t fazer-hairline">
        <Skeleton className="h-3 w-28 rounded-full bg-muted/70" />
        <Skeleton className="h-3 w-32 rounded-full bg-muted/70" />
      </div>

      <div className="grid grid-cols-2 gap-2 pt-1">
        <Skeleton className="h-10 w-full rounded-full" />
        <Skeleton className="h-10 w-full rounded-full" />
      </div>
    </div>
  );
}

/**
 * Structured loading placeholder for a Borrow market card: token icon and symbol,
 * Borrow APY column, 3-column metric grid and the action pill area, mirroring the
 * real market card so markets never load as blank empty boxes.
 */
export function BorrowMarketCardSkeleton() {
  return (
    <div
      data-testid="borrow-market-card-skeleton"
      aria-hidden="true"
      className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs select-none"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Skeleton className="size-10 rounded-full shrink-0" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-24 rounded-full" />
            <Skeleton className="h-3 w-32 rounded-full bg-muted/70" />
          </div>
        </div>
        <div className="shrink-0 flex flex-col items-end space-y-1.5 pt-0.5">
          <Skeleton className="h-2.5 w-14 rounded-full bg-muted/70" />
          <Skeleton className="h-4 w-12 rounded-full" />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2.5 py-3 mt-3 border-t fazer-hairline">
        {[0, 1, 2].map((col) => (
          <div key={col} className="space-y-1.5">
            <Skeleton className="h-3 w-14 rounded-full bg-muted/70" />
            <Skeleton className="h-3.5 w-16 rounded-full" />
          </div>
        ))}
      </div>

      <Skeleton className="h-10 w-full rounded-full" />
    </div>
  );
}
