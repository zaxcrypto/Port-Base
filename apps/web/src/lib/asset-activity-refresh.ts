"use client";

import { invalidateApiCache } from "@/lib/api/use-api";

/** Fired when a send, swap, claim, refund, borrow or repay just changed asset activity. */
export const ASSET_ACTIVITY_CHANGED_EVENT = "fazer:asset-activity-changed";

/**
 * One call after any successful money move: drops the scoped history caches (payments, vault
 * history, the bundled asset-detail payload) and pings every open listener so asset sheets
 * refresh without a stale row in between.
 */
export function notifyAssetActivityChanged(symbol?: string): void {
  invalidateApiCache("/api/asset-detail");
  invalidateApiCache("/api/payments");
  invalidateApiCache("/api/vaults/history");
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ASSET_ACTIVITY_CHANGED_EVENT, { detail: { symbol } }));
  }
}
