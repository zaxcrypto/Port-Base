/**
 * Progressive windowing logic for the Manage Assets sheet - pure and testable, no React.
 *
 * The stored catalog is already in memory, so "loading more" is never a network fetch: the
 * window is purely a DOM-size concern. 30 rows mount initially (every enabled asset fits,
 * since enabled rows sort first) and each sentinel intersection appends exactly 30 more.
 * Skeletons exist only in two honest states: the genuinely-uncached cold load, and the tail
 * position beneath the list while unmounted rows remain.
 */

/** Mount window sizes: 30 + 30 progressive chunking. */
export const MANAGE_ASSETS_INITIAL_ROWS = 30;
export const MANAGE_ASSETS_CHUNK_ROWS = 30;

/** Skeleton counts: cold load shows a full first glance; the tail shows a compact hint. */
export const MANAGE_ASSETS_COLD_SKELETONS = 6;
export const MANAGE_ASSETS_TAIL_SKELETONS = 2;

/** The next window size after one append step, capped at the catalog size. */
export function nextVisibleCount(current: number, total: number): number {
  return Math.min(current + MANAGE_ASSETS_CHUNK_ROWS, total);
}

/**
 * Cold-load skeleton visibility: ONLY while the catalog is genuinely still loading for the
 * first time AND no rows have materialized from it yet. Once the catalog is cached in memory
 * (even across sheet close/reopen) this stays false forever - warm opens never flash skeletons.
 * Never true while searching: a query means the user is filtering, not waiting for the catalog.
 */
export function showColdSkeletons(input: {
  catalogLoading: boolean;
  catalogEntryCount: number;
  isMainnet: boolean;
  queryActive: boolean;
}): boolean {
  return input.isMainnet && input.catalogLoading && input.catalogEntryCount === 0 && !input.queryActive;
}

/**
 * Tail skeleton count beneath the rendered slice: exactly 2 while unmounted rows remain, zero
 * once everything is mounted - and zero when there is nothing to page through at all, so a
 * zero-match search never shows skeletons. They disappear in the same synchronous render pass
 * that appends the next chunk, since appending is a pure memory operation with no fetch.
 */
export function tailSkeletonCount(visibleCount: number, totalRows: number, coldSkeletonsVisible: boolean): number {
  if (coldSkeletonsVisible) return 0;
  if (totalRows === 0) return 0;
  return visibleCount < totalRows ? MANAGE_ASSETS_TAIL_SKELETONS : 0;
}

/** The rows slice to render for a given window. */
export function visibleSlice<T>(rows: T[], visibleCount: number): T[] {
  return rows.slice(0, visibleCount);
}
