import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The wizard's layout lives in its shared presentational parts, so the invariants read both.
const src = ["send-wizard.tsx", "send-wizard-parts.tsx"]
  .map((file) => readFileSync(resolve(process.cwd(), "src/app/(app)/send", file), "utf8"))
  .concat(readFileSync(resolve(process.cwd(), "src/components/wizard-footer.tsx"), "utf8"))
  .join("\n");

describe("send wizard pinned-footer architecture", () => {
  it("bounds the wizard by the parent sheet instead of fixed min-heights", () => {
    // Fixed min-heights on a flex child overflow the sheet on 375x667 and clip the CTA.
    expect(src).not.toContain("min-h-[580px]");
    expect(src).not.toContain("min-h-[620px]");
    expect(src).toContain("flex flex-col flex-1 min-h-0 md:h-full");
  });

  it("keeps the strict 3-part layout: pinned header, scrolling body, pinned footer", () => {
    // Header stays pinned at the top.
    expect(src).toContain("relative h-12 px-5 flex items-center justify-between shrink-0");
    // Middle step body scrolls inside the available height.
    expect(src).toContain("flex-1 min-h-0 px-5 flex flex-col relative");
    expect(src).toContain("overflow-y-auto");
    // Bottom CTA footer stays pinned with safe-area clearance on compact viewports.
    expect(src).toContain("pb-[max(20px,env(safe-area-inset-bottom))]");
    expect(src).toContain("return <WizardFooter>{children}</WizardFooter>;");
  });

  it("uses a clean neutral border on the resolved recipient preview card, never a colored glow", () => {
    expect(src).not.toContain("rgba(16,185,129");
    expect(src).not.toContain("border-success/25");
    expect(src).toContain("border-black/[0.08] dark:border-white/[0.08] shadow-[0_1px_2px_rgba(15,23,42,0.04)]");
  });
});

describe("send wizard review-button verification copy", () => {
  it("never promises a passkey unconditionally - the waiting copy is resolved per enrolled method", () => {
    // The method-aware resolution: the live sheet view wins, then the smart default for the
    // send scope, so a PIN-only user is never told to complete a passkey they do not have.
    expect(src).toContain("subscribeMfaStepUpView");
    expect(src).toContain("stepUpSmartDefault");
    expect(src).toContain('resolveStepUpMethodsForScope(');
    expect(src).toContain('"Enter Payment PIN…"');
    // "Complete passkey…" survives only as the passkey branch of the method switch.
    expect(src).toMatch(/waitingMethod === "passkey"\s*\?\s*"Complete passkey…"/);
    // An unknown method resolves to neutral copy, never the passkey one.
    expect(src).toContain('"Complete verification…"');
  });
});
