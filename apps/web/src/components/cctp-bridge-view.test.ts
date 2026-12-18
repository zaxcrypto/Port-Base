import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("CCTP Bridge staged wizard structure", () => {
  const src = readFileSync(
    resolve(__dirname, "cctp-bridge-view.tsx"),
    "utf8",
  );

  const entryStart = src.indexOf('{stage === "entry" ? (');
  const reviewStart = src.indexOf(') : stage === "review" ? (');
  const bridgingStart = src.indexOf(') : stage === "bridging" && txState ? (');
  const successStart = src.indexOf(') : stage === "success" && txState ? (');
  const entryBlock = src.slice(entryStart, reviewStart);
  const reviewBlock = src.slice(reviewStart, bridgingStart);
  const bridgingBlock = src.slice(bridgingStart, successStart);
  const successBlock = src.slice(successStart);

  it("derives an explicit entry, review, bridging and success stage", () => {
    expect(src).toContain('export type BridgeStage = "entry" | "review" | "bridging" | "success";');
    expect(src).toContain('useState<"entry" | "review">("entry")');
    expect(src).toContain('txState?.isCompleted && !txState.isFailed ? "success" : isBridging ? "bridging" : step');
    expect(entryStart).toBeGreaterThan(-1);
    expect(reviewStart).toBeGreaterThan(entryStart);
    expect(bridgingStart).toBeGreaterThan(reviewStart);
    expect(successStart).toBeGreaterThan(bridgingStart);
  });

  it("keeps entry limited to chain selection, amount input, keypad and Preview", () => {
    expect(entryBlock).toContain("Select chain");
    expect(entryBlock).toContain('aria-label="Bridge amount"');
    expect(entryBlock).toContain("<NumericKeypad");
    expect(entryBlock).toContain("{previewLabel}");
    expect(entryBlock).not.toContain("Start Bridge");
    expect(entryBlock).not.toContain("Review Bridge");
    expect(entryBlock).not.toContain("Bridge Status");
    expect(entryBlock).not.toContain("Successfully Bridged");
    expect(entryBlock).not.toContain("<FazerReceiptCard");
  });

  it("keeps review and execution stages mutually exclusive", () => {
    expect(reviewBlock).toContain("Review Bridge");
    expect(reviewBlock).toContain("You&apos;ll receive");
    expect(reviewBlock).toContain('{isTransferDisabled ? disabledButtonLabel : "Start Bridge"}');
    expect(reviewBlock).not.toContain("<NumericKeypad");
    expect(reviewBlock).not.toContain("Bridge Status");
    expect(reviewBlock).not.toContain("<FazerReceiptCard");

    expect(bridgingBlock).toContain("Bridge Status");
    expect(bridgingBlock).toContain("Iris Attestation");
    expect(bridgingBlock).not.toContain("Select chain");
    expect(bridgingBlock).not.toContain('aria-label="Bridge amount"');
    expect(bridgingBlock).not.toContain("<NumericKeypad");
    expect(bridgingBlock).not.toContain("Review Bridge");
    expect(bridgingBlock).not.toContain("<FazerReceiptCard");
  });

  it("success renders only the canonical receipt without entry controls", () => {
    expect(successBlock).toContain("<FazerReceiptCard");
    expect(successBlock).toContain('title="Successfully Bridged"');
    expect(successBlock).toContain("networkFee={successNetworkFee}");
    expect(successBlock).toContain("fazerFee={successFazerFee}");
    expect(successBlock).toContain("txHash={{");
    expect(successBlock).toContain("expandedRows={[");
    expect(successBlock).toContain("onDone={handleResetToNew}");
    expect(successBlock).not.toContain("Select chain");
    expect(successBlock).not.toContain('aria-label="Bridge amount"');
    expect(successBlock).not.toContain("<NumericKeypad");
    expect(successBlock).not.toContain("Bridge Status");
    expect(successBlock).not.toContain("Review Bridge");
  });

  it("wraps every full-page stage, including success, in one shared white card surface", () => {
    const returnStart = src.indexOf("const stageSurfaceClass = isDrawer");
    const frameStart = src.indexOf("!isDrawer &&", returnStart);
    const viewportStart = src.indexOf("<motion.div", frameStart);

    expect(returnStart).toBeGreaterThan(-1);
    expect(frameStart).toBeGreaterThan(returnStart);
    expect(viewportStart).toBeGreaterThan(frameStart);
    expect(successStart).toBeGreaterThan(viewportStart);
    expect(src).toContain("rounded-[28px] sm:rounded-[32px] bg-card border border-border/80 shadow-xs p-4 sm:p-5");
    expect(entryBlock).toContain("stageSurfaceClass");
    expect(reviewBlock).toContain("stageSurfaceClass");
    expect(bridgingBlock).toContain("stageSurfaceClass");
    expect(successBlock).toContain("<FazerReceiptCard");
  });

  it("uses the SendWizard-style directional slide with one stage mounted at a time", () => {
    const transitionStart = src.indexOf('<AnimatePresence mode="wait" initial={false}>');
    const transitionEnd = src.indexOf('{stage === "entry" ? (', transitionStart);
    const transitionBlock = src.slice(transitionStart, transitionEnd);

    expect(transitionStart).toBeGreaterThan(-1);
    expect(transitionBlock).toContain('key={"bridge-stage-" + stage + (reducedMotion ? "-still" : "-moving")}');
    expect(transitionBlock).toContain("x: 18 * stageDirection");
    expect(transitionBlock).toContain("x: -18 * stageDirection");
    expect(transitionBlock).toContain("reducedMotion ? 0 : 0.2");
    expect(transitionBlock).not.toContain("height: 0");
    expect(src).toContain("ResizeObserver");
    expect(src).toContain("useReducedMotion()");
    expect(src).not.toContain('mode="popLayout"');
    expect(src).not.toContain('key="bridge-step-entry"');
    expect(src).not.toContain('key="bridge-status-card"');
  });

  it("Preview advances forward and Back returns without wiping editable input", () => {
    expect(src).toContain("setStageDirection(1);");
    expect(src).toContain('setStep("review")');
    expect(src).toContain("onClick={handleBackToEntry}");

    const backStart = src.indexOf("const handleBackToEntry");
    const backBlock = src.slice(backStart, backStart + 240);
    expect(backBlock).toContain("setStageDirection(-1);");
    expect(backBlock).toContain("setSelectorType(null);");
    expect(backBlock).toContain('setStep("entry");');
    expect(backBlock).not.toContain('setAmount("");');
    expect(backBlock).not.toContain("setSourceChain(null);");
  });

  it("Done performs a full clean reset of transaction, form, quote and expansion state", () => {
    const resetStart = src.indexOf("const handleResetToNew");
    const resetEnd = src.indexOf("const handleBackToEntry", resetStart);
    const resetBlock = src.slice(resetStart, resetEnd);

    expect(resetStart).toBeGreaterThan(-1);
    expect(resetEnd).toBeGreaterThan(resetStart);
    for (const required of [
      "resetBridge();",
      'setAmount("");',
      "setSourceChain(null);",
      "setDestChain(null);",
      'setStep("entry");',
      "setSelectorType(null);",
      "setGasQuote(null);",
      "setGasQuoteKey(null);",
      "setIsLoadingQuote(false);",
      "setQuoteError(null);",
      "setIsManualClaim(false);",
      "setFastTransfer(true);",
      "setIsExternalWallet(false);",
      'setExternalAddress("");',
      "setShowAdditionalOptions(false);",
      "setShowFeeDetails(false);",
    ]) {
      expect(resetBlock).toContain(required);
    }
    expect(resetBlock).toContain("setLockedMinHeight(currentHeight)");
    expect(resetBlock).toContain('scrollTo({ top: 0');
    expect(resetBlock).toContain("setLockedMinHeight(null)");
  });

  it("desktop Enter on entry triggers Preview when the amount is valid", () => {
    const enterEffect = src.slice(src.indexOf('e.key !== "Enter"') - 400);
    expect(enterEffect).toContain('step !== "entry"');
    expect(enterEffect).toContain("isPreviewDisabled");
    expect(enterEffect).toContain("setStageDirection(1);");
    expect(enterEffect).toContain('setStep("review")');
  });

  it("Preview is disabled until chains and a valid amount are entered", () => {
    expect(src).toContain('previewLabel = "Enter an amount"');
    expect(src).toContain('previewLabel = "Insufficient balance"');
    expect(src).toContain("isPreviewDisabled");
    expect(src).toContain("handlePreview");
  });
});

describe("CCTP Bridge failure copy", () => {
  const src = readFileSync(
    resolve(__dirname, "cctp-bridge-view.tsx"),
    "utf8",
  );

  it("never clamps the failed error message mid-word", () => {
    // Long security and contract errors (Intent binding unverified, estimation failures) must
    // render fully: no line-clamp on the error span, wrapped by break-words + pre-wrap.
    const renderAt = src.lastIndexOf("{txState.errorMessage}");
    const errorSpan = src.slice(renderAt - 400, renderAt + 100);
    expect(errorSpan).not.toContain("line-clamp");
    expect(errorSpan).toContain("break-words whitespace-pre-wrap");
  });
});

describe("CCTP Bridge stale balance fix", () => {
  const src = readFileSync(
    resolve(__dirname, "cctp-bridge-view.tsx"),
    "utf8",
  );

  it("spreads live multi-chain balances after cached quote balances so live data wins", () => {
    const liveAt = src.indexOf("const liveBalances");
    const merge = src.slice(liveAt, src.indexOf("};", liveAt));
    const quoteAt = merge.indexOf("...quoteBalances");
    const sseAt = merge.indexOf("...sseMultiChainBalances");
    expect(quoteAt).toBeGreaterThan(-1);
    expect(sseAt).toBeGreaterThan(quoteAt);
  });

  it("clears quoteBalances and fires a deduplicated one-shot silent refresh on completion", () => {
    expect(src).toContain("const lastCompletedBalanceRefreshKeyRef = useRef<string | null>(null);");
    expect(src).toContain("if (!txState) lastCompletedBalanceRefreshKeyRef.current = null;");
    expect(src).toContain("if (lastCompletedBalanceRefreshKeyRef.current === completionKey) return;");
    expect(src).toContain("lastCompletedBalanceRefreshKeyRef.current = completionKey;");
    expect(src).toContain("void refreshBalances({ silent: true })");
    expect(src).toContain("if (quoteBalancesMode !== networkMode) {");
    expect(src).toContain("queueMicrotask(() => setQuoteBalances({}))");
    expect(src).not.toContain("setInterval(");
  });
});
