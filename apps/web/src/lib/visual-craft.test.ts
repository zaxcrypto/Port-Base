import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");
const DOC = join(SRC, "..", "..", "..", "docs", "FAZER_DESIGN_SYSTEM.md");

describe("visual craft utilities", () => {
  const css = read("app/globals.css");

  it("defines the token-based craft utilities in globals.css", () => {
    for (const util of ["fazer-num", "fazer-mono", "fazer-meta", "fazer-hairline", "fazer-divide", "fazer-row"]) {
      expect(css, util).toContain(`@utility ${util}`);
    }
    expect(css).toContain("--hairline:");
    expect(css).toContain("var(--hairline)");
    // Hairline stays token-derived in both themes: foreground at low alpha, no raw palette colors.
    expect(css).toContain("color-mix(in srgb, var(--foreground) 7%, transparent)");
    expect(css).toContain("tabular-nums");
  });

  it("documents the utilities in the design system doc", () => {
    const doc = readFileSync(DOC, "utf8");
    expect(doc).toContain("Row, Number & Hairline Craft");
    expect(doc).toContain(".fazer-num");
    expect(doc).toContain(".fazer-mono");
    expect(doc).toContain(".fazer-hairline");
  });

  it("row components use the craft classes for amounts, codes and separators", () => {
    const activity = read("components/activity.tsx");
    expect(activity).toContain("fazer-num");
    expect(activity).toContain("fazer-mono");
    expect(activity).toContain("fazer-meta");
    expect(activity).toContain("fazer-hairline");

    const receipt = read("components/fazer-receipt.tsx");
    expect(receipt).toContain("fazer-num");
    expect(receipt).toContain("fazer-mono");
    expect(receipt).toContain("fazer-hairline");

    const refunds = read("app/refunds/refunds-view.tsx");
    expect(refunds).toContain("fazer-divide");

    const settingsRows = read("app/(app)/settings/rows.tsx");
    expect(settingsRows).toContain("fazer-divide");
    expect(settingsRows).toContain("fazer-num");

    const profile = read("features/profile/profile-view.tsx");
    expect(profile).toContain("fazer-divide");

    const claim = read("app/claim/claim-flow.tsx");
    expect(claim).toContain("fazer-num");

    const wallet = read("app/(app)/wallet/address-card.tsx");
    expect(wallet).toContain("fazer-mono");
  });

  it("keeps sheet and card edges on the standard border, not the hairline", () => {
    const shell = read("components/drawer-shell.tsx");
    expect(shell).not.toContain("fazer-hairline");
  });

  it("has no em or en dashes in the new utilities or doc section", () => {
    const css = read("app/globals.css");
    const craft = css.slice(css.indexOf("@utility fazer-num"), css.indexOf("@utility fazer-row") + 400);
    const dashes = new RegExp("[\\u2014\\u2013]");
    expect(craft).not.toMatch(dashes);
    const doc = readFileSync(DOC, "utf8");
    const section = doc.slice(doc.indexOf("Row, Number & Hairline Craft"), doc.indexOf("## 4. Layout"));
    expect(section).not.toMatch(dashes);
  });
});
