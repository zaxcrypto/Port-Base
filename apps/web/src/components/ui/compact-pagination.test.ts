import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { paginationState } from "./compact-pagination";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("paginationState, visibility", () => {
  it("hides when only one page exists (known total)", () => {
    expect(paginationState({ page: 1, totalPages: 1 }).visible).toBe(false);
    expect(paginationState({ page: 1, totalPages: 0 }).visible).toBe(false);
    expect(paginationState({ page: 1, totalPages: 2 }).visible).toBe(true);
  });

  it("hides for a cursor feed with nowhere to go, shows once a direction exists", () => {
    expect(paginationState({ page: 1, hasNext: false }).visible).toBe(false);
    expect(paginationState({ page: 1, hasNext: true }).visible).toBe(true);
    expect(paginationState({ page: 3, hasNext: false }).visible).toBe(true);
  });
});

describe("paginationState, button enablement", () => {
  it("disables Previous on page 1 and Next on the final page", () => {
    const first = paginationState({ page: 1, totalPages: 5 });
    expect(first.canPrev).toBe(false);
    expect(first.canNext).toBe(true);

    const last = paginationState({ page: 5, totalPages: 5 });
    expect(last.canPrev).toBe(true);
    expect(last.canNext).toBe(false);

    const mid = paginationState({ page: 3, totalPages: 5 });
    expect(mid.canPrev).toBe(true);
    expect(mid.canNext).toBe(true);
  });

  it("locks both buttons while a page fetch is in-flight", () => {
    const s = paginationState({ page: 2, totalPages: 5, loading: true });
    expect(s.canPrev).toBe(false);
    expect(s.canNext).toBe(false);
  });

  it("cursor feed: Next follows hasNext only", () => {
    expect(paginationState({ page: 2, hasNext: false }).canNext).toBe(false);
    expect(paginationState({ page: 2, hasNext: true }).canNext).toBe(true);
  });
});

describe("CompactPagination, structure (source guards)", () => {
  const comp = src("src/components/ui/compact-pagination.tsx");

  it("renders exactly one page indicator, never a list of page numbers", () => {
    expect(comp).not.toMatch(/Array\.from\(\{\s*length/);
    expect(comp).not.toContain("pageItems(");
    expect(comp).not.toMatch(/\.map\(/);
    expect(comp).toContain('aria-current="page"');
    expect(comp).toContain("fazer-num");
  });

  it("keeps aria labels + chevron-only buttons (no text labels)", () => {
    expect(comp).toContain('aria-label="Previous page"');
    expect(comp).toContain('aria-label="Next page"');
    expect(comp).not.toMatch(/>Previous</);
    expect(comp).not.toMatch(/>Next</);
    expect(comp).toContain("ChevronLeft");
    expect(comp).toContain("ChevronRight");
  });

  it("stays inside the viewport: centered, bounded width, no wrap-prone layout", () => {
    expect(comp).toContain("justify-center");
    expect(comp).toContain("max-w-full");
    expect(comp).not.toMatch(/overflow-x-auto|flex-wrap/);
  });
});

describe("site-wide adoption (source guards)", () => {
  const paginatedViews = [
    "src/components/activity.tsx",
    "src/components/bridge-history-drawer.tsx",
    "src/components/notifications-drawer.tsx",
    "src/features/gateway/components/gateway-history-list.tsx",
  ];

  it("every paginated view uses the shared < N > control", () => {
    for (const rel of paginatedViews) {
      expect(src(rel), rel).toContain("CompactPagination");
    }
  });

  it("no view renders numbered page buttons or Previous/Next text labels anymore", () => {
    for (const rel of paginatedViews) {
      const code = src(rel);
      expect(code, rel).not.toMatch(/>\s*Previous\s*</);
      expect(code, rel).not.toMatch(/>\s*Next\s*</);
      expect(code, rel).not.toMatch(/Array\.from\(\{\s*length:\s*totalPages/);
      expect(code, rel).not.toContain("pageItems(");
    }
  });
});
