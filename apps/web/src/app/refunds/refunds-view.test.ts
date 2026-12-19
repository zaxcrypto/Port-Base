import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(resolve(__dirname, "refunds-view.tsx"), "utf8");

describe("refunds stacked deck and FAZER_WIZARD details migration", () => {
  it("renders overlapping stacked cards instead of the old inline accordion", () => {
    expect(src).toContain("STACKED_CARD_CLASS");
    expect(src).toContain("STACKED_CARD_OVERLAP");
    expect(src).not.toContain("aria-expanded={expanded}");
    expect(src).not.toContain("Collapse details");
    expect(src).not.toContain("expandedId");
  });

  it("opens RefundDetailsSheet inside DrawerPortal with a pinned WizardFooter", () => {
    expect(src).toContain("function RefundDetailsSheet");
    expect(src).toContain('aria-label="Refund details"');
    expect(src).toContain("<DrawerPortal isOpen={item !== null} onClose={onClose} zIndex=\"z-[110]\">");
    expect(src).toContain("<WizardFooter");
  });

  it("uses bare stock tickers via registryEntryBySymbol instead of raw uppercasing", () => {
    expect(src).toContain("registryEntryBySymbol");
    expect(src).toContain("return registryEntryBySymbol(raw)?.bareTicker ?? raw.toUpperCase();");
  });
});
