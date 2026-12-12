import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");
const claim = src("src/app/claim/claim-flow.tsx");

describe("claim password step polish - consistent across all three instances", () => {
  it("the redundant visible Enter Claim Password label rows are gone", () => {
    expect(claim).not.toContain("Enter Claim Password");
  });

  it("every password input keeps an accessible name", () => {
    const ariaCount = (claim.match(/aria-label="Enter claim password"/g) || []).length;
    expect(ariaCount).toBe(3);
    const inputIds = ["link-pwd-", "step-pwd-", "drawer-pwd-"];
    for (const id of inputIds) expect(claim).toContain(id);
  });

  it("inputs are enlarged with taller padding and a slightly larger font", () => {
    const big = (claim.match(/px-4 py-3\.5 rounded-xl bg-card border text-\[15px\]/g) || []).length;
    expect(big).toBe(3);
    expect(claim).not.toContain("py-2.5 rounded-xl bg-card border text-[14px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none transition-colors");
  });

  it("the drawer unlocked countdown survives, right-aligned without the label", () => {
    expect(claim).toContain("s left)");
    expect(claim).toContain("flex items-center justify-end");
  });

  it("verify buttons still stretch to row height in the flex rows", () => {
    // The rows stay plain `flex gap-2` (stretch alignment), so the button height matches the taller input.
    const rows = (claim.match(/flex gap-2/g) || []).length;
    expect(rows).toBeGreaterThanOrEqual(3);
  });
});
