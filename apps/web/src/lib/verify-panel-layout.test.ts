import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const wizard = readFileSync(new URL("../app/(app)/send/send-wizard.tsx", import.meta.url), "utf8");
const view = readFileSync(new URL("../app/verify/[intentId]/verify-intent-view.tsx", import.meta.url), "utf8");

it("replaces the review subtree with the canonical embedded verification view inside an existing sheet", () => {
  const start = wizard.indexOf("if (activeVerifyIntent && (inDrawer || onAnotherSite || focusedPay))");
  const end = wizard.indexOf("<SendWizardFrame>", start);
  expect(start).toBeGreaterThan(0);
  const inline = wizard.slice(start, end);
  expect(inline).toContain("<VerifyIntentView");
  expect(inline).toContain("embedded");
  expect(inline).toContain("onResult={handleVerifyResult}");
  expect(inline).not.toContain("DrawerPortal");
  expect(inline).not.toContain("Review Payment");
  const fallbackDrawer = wizard.slice(wizard.indexOf('<DrawerPortal isOpen={Boolean(activeVerifyIntent)}'));
  expect(fallbackDrawer).toContain("overflow-y-auto no-scrollbar");
  expect(fallbackDrawer).toContain("embedded");
});

it("observes only the compact approval controls, not the viewport-height or scrollable wrapper", () => {
  expect(view).toContain("useInPlainView(controlsEl, onAnotherSite)");
  expect(view.match(/ref=\{setControlsEl\}/g)).toHaveLength(1);
  expect(view).toContain("<div ref={setControlsEl} data-verification-controls>");
  expect(view).toContain('embedded ? "flex h-full min-h-0 w-full flex-1 flex-col overflow-y-auto no-scrollbar"');
  expect(view).toContain('embedded ? "flex h-full min-h-0 w-full flex-1 flex-col justify-center overflow-y-auto no-scrollbar px-4 py-3"');
  expect(view).toContain("disabled={verifying || cancelling || blockedByOcclusion}");
  expect(view).toContain("disabled={cancelling} onClick={() => cancel()}");
  expect(view).toContain("if (verifying || cancelledRef.current || occluded.current) return");
  expect(view.indexOf("Something is covering the verification window.")).toBeGreaterThan(view.indexOf("<PinPad"));
});

it("omits duplicate payment preview in embedded sheet, centers Enter Your Fazer PIN cleanly, and uses Preparing For Verification shimmer", () => {
  expect(view).toContain('<FazerBootScreen embedded={embedded} label="Preparing For Verification" />');
  expect(view).toContain("{!embedded ? (");
  expect(view).toContain("Enter Your Fazer PIN");
  expect(view).not.toContain("split={embedded}");
  expect(view).toContain('busyLabel={verifying ? "Verifying PIN..." : null}');
  expect(view).toContain("if (!onResult && window.parent !== window)");
  expect(view).toContain("if (res.ok && onResult && Boolean(json?.paymentId || json?.txHash))");
  expect(view).toContain("flex-1 flex-col px-5 pt-2 pb-[max(18px,env(safe-area-inset-bottom))]");
  expect(view).toContain('mode === "pin" ? "mt-auto w-full pt-4" : "my-auto w-full py-4"');
  expect(view).toContain("mt-3 w-full shrink-0");
  expect(wizard).toContain('<FazerBootScreen embedded label="Preparing For Verification" />');
  expect(wizard).toContain("reload: reloadWallet");
  expect(wizard).toContain("setTelegramShareUrl");
  expect(wizard).toContain("setRecipientDmStatus");
  expect(wizard).toContain("setSettledSummary");
  expect(wizard).not.toContain("#0066ff");
});

it("renders no recipient+amount summary line on the post-review passkey/PIN step", () => {
  // Review Payment already showed recipient, amount and fee; only the standalone page keeps its summary card.
  expect(view).not.toContain("{embedded && recipientLabel ? (");
  expect(view).not.toContain('<span aria-hidden="true">·</span>');
  expect(view).not.toContain("mb-4 flex items-center justify-center gap-1.5");
  expect(view).toContain("{!embedded ? (");
  expect(view).toContain("typedRecipient(intent.recipientPlatform as Platform");
  expect(view).not.toContain("`@${intent.recipientHandleOrAddress}`");
  for (const kept of ["Verify Payment", "formatCountdown(remainingMs)", "Verify with Passkey", "Use 6-digit Payment PIN instead", ">Cancel<"]) {
    expect(view).toContain(kept);
  }
});
