import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Gateway Claim two-step wizard structure", () => {
  const src = readFileSync(
    resolve(__dirname, "gateway-claim-form.tsx"),
    "utf8",
  );

  it("has an entry/review step state defaulting to entry", () => {
    expect(src).toContain('useState<"entry" | "review">("entry")');
  });

  it("Step 1 shows only destination/token selectors, amount, keypad and the Preview CTA", () => {
    // Keypad is gated to the entry step only.
    expect(src).toContain('{!isClaimActiveOrDone && step === "entry" ? (');
    expect(src).toContain("<NumericKeypad");
    // External wallet options + fee/details region are gated to the review step.
    expect(src).toContain('step === "review" && selectedDestChain');
    expect(src).toContain('key="gateway-claim-review"');
    // Step 1 CTA is the Preview button, no summary card, no Claim USDC.
    const entryBlock = src.slice(
      src.indexOf('key="gateway-claim-entry"'),
      src.indexOf('key="gateway-claim-review"'),
    );
    expect(entryBlock).toContain("{previewLabel}");
    expect(entryBlock).not.toContain("Claim USDC");
    expect(entryBlock).not.toContain("Transfer Fee");
    expect(entryBlock).not.toContain("More Details");
    expect(entryBlock).not.toContain("You&apos;ll receive");
  });

  it("morphs each step in place with synchronized height-collapse, no slides or one-frame unmounts", () => {
    expect(src).not.toContain('mode="popLayout"');
    const entry = src.slice(
      src.indexOf('key="gateway-claim-entry"'),
      src.indexOf('key="gateway-claim-entry"') + 550,
    );
    expect(entry).toContain('height: "auto"');
    expect(entry).toContain("duration: 0.3");
    // Chain/token pickers are absolute dropdowns, so overflow-hidden is lifted while open.
    expect(entry).toContain('isChainPickerOpen || isTokenPickerOpen ? "" : "overflow-hidden"');
    const review = src.slice(
      src.indexOf('key="gateway-claim-review"'),
      src.indexOf('key="gateway-claim-review"') + 500,
    );
    expect(review).toContain('height: "auto"');
    expect(review).toContain("marginTop");
    expect(review).toContain("overflow-hidden");
    expect(src).toContain('key="gateway-claim-controls"');
  });

  it("Preview advances to review; Back returns to entry without clearing state", () => {
    expect(src).toContain('setStep("review")');
    expect(src).toContain('onClick={() => setStep("entry")}');
    expect(src).toContain("Review Claim");
    // Claim CTA lives on the review step and calls the same start handler.
    expect(src).toContain('"Claim USDC"');
    expect(src).toContain("handleStartClaim");
    // Cancel/Try Again/Done reset the wizard back to entry.
    const reset = src.slice(src.indexOf("const handleResetClaim"));
    expect(reset).toContain("resetClaim()");
    expect(reset).toContain('setStep("entry")');
  });

  it("review rows are strictly single-line (gap-3, shrink-0 labels, nowrap tabular values)", () => {
    const reviewBlock = src.slice(src.indexOf('key="gateway-claim-review"'));
    expect(reviewBlock).toContain("flex items-center justify-between gap-3");
    expect(reviewBlock).toContain("whitespace-nowrap fazer-num");
    expect(reviewBlock).toContain("shrink-0");
    // Concise labels/values per spec.
    expect(reviewBlock).toContain("Transfer Fee");
    expect(reviewBlock).toContain("You&apos;ll receive");
    expect(reviewBlock).toContain("{receiveAmount} USDC");
    // External wallet toggle + forwarding mode stay available on review.
    expect(reviewBlock).toContain("Claim to External Wallet");
    expect(reviewBlock).toContain("Execution Mode");
    // More Details stays collapsed by default on a fresh review.
    expect(src).toContain("useState(false)");
  });

  it("Preview is disabled until destination + token + valid amount are entered", () => {
    expect(src).toContain('previewLabel = "Enter an amount"');
    expect(src).toContain('previewLabel = "Select destination"');
    expect(src).toContain('previewLabel = "Insufficient Gateway balance"');
    expect(src).toContain("isPreviewDisabled");
    expect(src).toContain("handlePreview");
  });

  it("desktop Enter on Step 1 triggers Preview when the amount is valid", () => {
    const enterEffect = src.slice(src.indexOf('e.key !== "Enter"') - 400);
    expect(enterEffect).toContain('step !== "entry"');
    expect(enterEffect).toContain("isPreviewDisabled");
    expect(enterEffect).toContain("handlePreview");
  });
});
