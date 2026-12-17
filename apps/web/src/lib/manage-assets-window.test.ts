import { describe, expect, it } from "vitest";
import {
  MANAGE_ASSETS_CHUNK_ROWS,
  MANAGE_ASSETS_INITIAL_ROWS,
  MANAGE_ASSETS_TAIL_SKELETONS,
  MANAGE_ASSETS_COLD_SKELETONS,
  nextVisibleCount,
  showColdSkeletons,
  tailSkeletonCount,
  visibleSlice,
} from "@/lib/manage-assets-window";

/**
 * Manage Assets 30 + 30 progressive windowing: the spec invariants as executable truth.
 */

describe("30 + 30 window constants", () => {
  it("the initial window and the append step are both exactly 30", () => {
    expect(MANAGE_ASSETS_INITIAL_ROWS).toBe(30);
    expect(MANAGE_ASSETS_CHUNK_ROWS).toBe(30);
    expect(MANAGE_ASSETS_COLD_SKELETONS).toBe(6);
    expect(MANAGE_ASSETS_TAIL_SKELETONS).toBe(2);
  });
});

describe("nextVisibleCount", () => {
  it("progresses 30 -> 60 -> 90 across append steps", () => {
    expect(nextVisibleCount(30, 531)).toBe(60);
    expect(nextVisibleCount(60, 531)).toBe(90);
  });

  it("caps at the catalog size instead of overshooting", () => {
    expect(nextVisibleCount(520, 531)).toBe(531);
    expect(nextVisibleCount(531, 531)).toBe(531);
  });

  it("a tiny catalog caps immediately", () => {
    expect(nextVisibleCount(30, 34)).toBe(34);
  });
});

describe("cold skeleton visibility", () => {
  it("shows only while the catalog is genuinely loading for the first time", () => {
    expect(showColdSkeletons({ catalogLoading: true, catalogEntryCount: 0, isMainnet: true, queryActive: false })).toBe(true);
  });

  it("never flashes once the catalog is cached in memory", () => {
    expect(showColdSkeletons({ catalogLoading: false, catalogEntryCount: 529, isMainnet: true, queryActive: false })).toBe(false);
    // Even a loading revalidation with entries already present is not a cold load.
    expect(showColdSkeletons({ catalogLoading: true, catalogEntryCount: 529, isMainnet: true, queryActive: false })).toBe(false);
  });

  it("never shows on testnet or while searching", () => {
    expect(showColdSkeletons({ catalogLoading: true, catalogEntryCount: 0, isMainnet: false, queryActive: false })).toBe(false);
    expect(showColdSkeletons({ catalogLoading: true, catalogEntryCount: 0, isMainnet: true, queryActive: true })).toBe(false);
  });
});

describe("tail skeletons", () => {
  it("shows exactly 2 while unmounted rows remain", () => {
    expect(tailSkeletonCount(30, 531, false)).toBe(2);
    expect(tailSkeletonCount(60, 531, false)).toBe(2);
  });

  it("disappears the moment every row is mounted", () => {
    expect(tailSkeletonCount(531, 531, false)).toBe(0);
  });

  it("never renders for an empty (zero-match) result set", () => {
    expect(tailSkeletonCount(30, 0, false)).toBe(0);
  });

  it("never doubles up with the cold skeleton state", () => {
    expect(tailSkeletonCount(30, 531, true)).toBe(0);
  });
});

describe("visibleSlice", () => {
  it("renders strictly the window, never the full catalog", () => {
    const rows = Array.from({ length: 531 }, (_, i) => i);
    expect(visibleSlice(rows, 30).length).toBe(30);
    expect(visibleSlice(rows, 531).length).toBe(531);
  });
});
