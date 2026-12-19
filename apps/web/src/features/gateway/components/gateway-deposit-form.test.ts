import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Gateway Deposit two-step wizard structure", () => {
  const src = readFileSync(
    resolve(__dirname, "gateway-deposit-form.tsx"),
    "utf8",
  );

  it("has an entry/review step state defaulting to entry", () => {
    expect(src).toContain('useState<"entry" | "review">("entry")');
  });

  it("Step 1 shows only chain/token selectors, amount, keypad and the Preview CTA", () => {
    // Keypad is gated to the entry step only.
    expect(src).toContain('{!isDepositActiveOrDone && step === "entry" ? (');
    expect(src).toContain("<NumericKeypad");
    // The fee/details region is gated to the review step.
    expect(src).toContain('step === "review" && selectedChain');
    expect(src).toContain('key="gateway-deposit-review"');
    // Step 1 CTA is the Preview button, no summary card, no Deposit USDC.
    const entryBlock = src.slice(
      src.indexOf('key="gateway-deposit-entry"'),
      src.indexOf('key="gateway-deposit-review"'),
    );
    expect(entryBlock).toContain("{previewLabel}");
    expect(entryBlock).not.toContain("Deposit USDC");
    expect(entryBlock).not.toContain("Indexing Time");
    expect(entryBlock).not.toContain("More Details");
    expect(entryBlock).not.toContain("Added to Balance");
  });

  it("morphs each step in place with synchronized height-collapse, no slides or one-frame unmounts", () => {
    // Whole step body morphs via height collapse/expand (the codebase's own idiom: status
    // card, fee rows), nothing pops absolute, nothing unmounts mid-transition.
    expect(src).not.toContain('mode="popLayout"');
    const entry = src.slice(
      src.indexOf('key="gateway-deposit-entry"'),
      src.indexOf('key="gateway-deposit-entry"') + 550,
    );
    expect(entry).toContain('height: "auto"');
    expect(entry).toContain("duration: 0.3");
    // Chain/token pickers are absolute dropdowns, so overflow-hidden is lifted while open.
    expect(entry).toContain('isChainPickerOpen || isTokenPickerOpen ? "" : "overflow-hidden"');
    const review = src.slice(
      src.indexOf('key="gateway-deposit-review"'),
      src.indexOf('key="gateway-deposit-review"') + 500,
    );
    expect(review).toContain('height: "auto"');
    expect(review).toContain("marginTop");
    expect(review).toContain("overflow-hidden");
    // Keypad + Preview CTA collapse in place while a deposit runs.
    expect(src).toContain('key="gateway-deposit-controls"');
  });

  it("Preview advances to review; Back returns to entry without clearing state", () => {
    expect(src).toContain('setStep("review")');
    expect(src).toContain('onClick={() => setStep("entry")}');
    expect(src).toContain("Review Deposit");
    // Deposit CTA lives on the review step and calls the same start handler.
    expect(src).toContain('"Deposit USDC"');
    expect(src).toContain("handleStartDeposit");
    // Cancel/Try Again/Done reset the wizard back to entry.
    expect(src).toContain('setStep("entry")');
    const reset = src.slice(src.indexOf("const handleResetDeposit"));
    expect(reset).toContain("resetDeposit()");
  });

  it("review rows are strictly single-line (gap-3, shrink-0 labels, nowrap tabular values)", () => {
    const reviewBlock = src.slice(src.indexOf('key="gateway-deposit-review"'));
    expect(reviewBlock).toContain("flex items-center justify-between gap-3");
    expect(reviewBlock).toContain("whitespace-nowrap fazer-num");
    expect(reviewBlock).toContain("shrink-0");
    // Concise labels/values per spec.
    expect(reviewBlock).toContain("Gateway Balance");
    expect(reviewBlock).toContain("10s - 1 min");
    expect(reviewBlock).toContain("0.00 USDC (Free)");
    expect(reviewBlock).toContain("Added to Balance");
    // More Details stays collapsed by default on a fresh review.
    expect(src).toContain("useState(false)");
  });

  it("Preview is disabled until chain + token + valid amount are entered", () => {
    expect(src).toContain('previewLabel = "Enter an amount"');
    expect(src).toContain('previewLabel = "Insufficient balance"');
    expect(src).toContain('previewLabel = "Select a network"');
    expect(src).toContain("isPreviewDisabled");
    expect(src).toContain("handlePreview");
  });

  it("desktop Enter on Step 1 triggers Preview when the amount is valid", () => {
    const enterEffect = src.slice(src.indexOf('e.key !== "Enter"') - 400);
    expect(enterEffect).toContain('step !== "entry"');
    expect(enterEffect).toContain("isPreviewDisabled");
    expect(enterEffect).toContain("handlePreview");
  });

  it("wraps completion FazerReceiptCard in a canonical card container for deposit, mint, and bridge", () => {
    const claimSrc = readFileSync(resolve(__dirname, "gateway-claim-form.tsx"), "utf8");
    const bridgeSrc = readFileSync(
      resolve(__dirname, "../../../components/cctp-bridge-view.tsx"),
      "utf8",
    );
    const wrapper = '<div className="rounded-[28px] bg-card border border-border/80 shadow-sm p-5 sm:p-6">';
    for (const file of [src, claimSrc, bridgeSrc]) {
      const idx = file.indexOf("<FazerReceiptCard");
      expect(idx).toBeGreaterThan(-1);
      expect(file.slice(Math.max(0, idx - 140), idx)).toContain(wrapper);
    }
  });
});
