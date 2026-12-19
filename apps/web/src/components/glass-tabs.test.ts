import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (...segs: string[]) =>
  readFileSync(path.join(__dirname, "..", ...segs), "utf8");

describe("GlassTabs shared liquid-glass pill tabs", () => {
  it("exports a shared component built on tokens and motion", () => {
    const src = read("components", "glass-tabs.tsx");
    expect(src).toContain("export function GlassTabs");
    expect(src).toContain("rounded-full");
    expect(src).toContain("bg-muted/80");
    expect(src).toContain("backdrop-blur-md");
    expect(src).toContain("border-border/60");
    expect(src).toContain("bg-card shadow-xs border border-border/80");
    expect(src).toContain("dark:bg-gradient-to-b");
  });

  it("uses a per-instance layoutId via useId (no fixed id)", () => {
    const src = read("components", "glass-tabs.tsx");
    expect(src).toContain("useId()");
    expect(src).toContain("layoutId={layoutId}");
    expect(src).not.toContain('layoutId="');
  });

  it("exposes tablist/tab semantics with aria-selected", () => {
    const src = read("components", "glass-tabs.tsx");
    expect(src).toContain('role="tablist"');
    expect(src).toContain('role="tab"');
    expect(src).toContain("aria-selected={isSelected}");
    expect(src).toContain("focus-visible:outline-ring");
    expect(src).toContain("select-none");
  });

  it("respects prefers-reduced-motion for the sliding pill", () => {
    const src = read("components", "glass-tabs.tsx");
    expect(src).toContain("useReducedMotion()");
    expect(src).toContain("reducedMotion");
    expect(src).toContain("{ duration: 0 }");
    expect(src).toContain("stiffness: 450, damping: 35");
  });

  it("is used by VaultsTabsNav and WalletTabsHeader", () => {
    const vaults = read("features", "vaults", "components", "vaults-tabs-nav.tsx");
    const wallet = read("components", "wallet-tabs-section.tsx");
    const portfolio = read("components", "portfolio-drawer.tsx");
    expect(vaults).toContain("<GlassTabs");
    expect(wallet).toContain("<GlassTabs");
    expect(portfolio).toContain("<GlassTabs");
  });

  it("leaves no text+underline tab bars behind", () => {
    const wallet = read("components", "wallet-tabs-section.tsx");
    const portfolio = read("components", "portfolio-drawer.tsx");
    const panel = read("app", "panel", "panel-compact.tsx");
    for (const src of [wallet, portfolio, panel]) {
      expect(src).not.toContain("h-[2.5px]");
      expect(src).not.toContain("absolute bottom-0 inset-x-0");
    }
  });

  it("supports optional count badges like the vaults nav", () => {
    const src = read("components", "glass-tabs.tsx");
    expect(src).toContain("count?: number");
    expect(src).toContain('typeof tab.count === "number"');
    expect(src).toContain("onChange?.(tab.key)");
  });
});

describe("mobile overflow containment", () => {
  it("keeps 5+ tabs inside the rounded pill on narrow viewports", () => {
    const src = read("components", "glass-tabs.tsx");
    // The track scrolls horizontally inside its own rounded border instead of spilling.
    expect(src).toContain("max-w-full");
    expect(src).toContain("overflow-x-auto");
    expect(src).toContain("no-scrollbar");
    // Tab buttons never compress past their label, so text/badges stay inside the pill.
    expect(src).toContain("shrink-0 px-2 sm:px-3.5");
    expect(src).toContain("whitespace-nowrap");
  });
});
