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

  it("the drawer unlocked countdown lives inside the field edge, never overlapping the password", () => {
    // The countdown moved into the input's right edge with the padding reserving its room,
    // so even the longest password dots clip before the timer instead of sliding under it.
    expect(claim).toContain("pr-[4.75rem]");
    expect(claim).toContain("inset-y-0 right-3.5");
    expect(claim).toContain("{passwordExpireSeconds[p.id]}s");
    // The old separate right-aligned countdown row is gone.
    expect(claim).not.toContain("s left)");
  });

  it("the confirmed state is a slim circular check matching the field height", () => {
    expect(claim).toContain("self-stretch aspect-square rounded-full");
    expect(claim).toContain("bg-success/10 border border-success/20 text-success");
  });

  it("verify buttons still stretch to row height in the flex rows", () => {
    // The rows stay plain `flex gap-2` (stretch alignment), so the button height matches the taller input.
    const rows = (claim.match(/flex gap-2/g) || []).length;
    expect(rows).toBeGreaterThanOrEqual(3);
  });
});
