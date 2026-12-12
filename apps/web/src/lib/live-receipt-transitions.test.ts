import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FazerReceiptCard } from "@/components/fazer-receipt";
import { receiptRowSlideInMotion, RECEIPT_ROW_BASE_DELAY_S, RECEIPT_ROW_STAGGER_S } from "./receipt-reveal";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("reliable live receipt transitions across Send, Bridge, and Claim", () => {
  it("FazerReceiptCard isolates its AnimatePresence with initial={true} and keys on status for pending -> confirmed reveals", () => {
    const receiptSrc = src("src/components/fazer-receipt.tsx");
    expect(receiptSrc).toContain('<AnimatePresence mode="wait" initial>');
    expect(receiptSrc).toContain("key={`receipt-status-${status}`}");
    expect(receiptSrc).toContain("data-receipt-status={status}");
    expect(receiptSrc).toContain("useReducedMotion()");
    expect(receiptSrc).toContain("receiptTickLiftMotion(reducedMotion)");
    expect(receiptSrc).toContain("receiptHeaderMotion(reducedMotion)");
    expect(receiptSrc).toContain("receiptCardMotion(reducedMotion)");
    expect(receiptSrc).toContain("receiptRowSlideInMotion(index, reducedMotion)");
    expect(receiptSrc).toContain("receiptFooterMotion(4, reducedMotion)");

    // Verify left-to-right staggered row reveal choreography
    const row0 = receiptRowSlideInMotion(0, false);
    const row3 = receiptRowSlideInMotion(3, false);
    expect(row0.initial).toEqual({ opacity: 0, x: -16 });
    expect(row0.animate).toEqual({ opacity: 1, x: 0 });
    expect(row0.transition.delay).toBeCloseTo(RECEIPT_ROW_BASE_DELAY_S, 6);
    expect(row3.transition.delay).toBeCloseTo(RECEIPT_ROW_BASE_DELAY_S + 3 * RECEIPT_ROW_STAGGER_S, 6);
    expect(receiptRowSlideInMotion(0, true).initial).toBe(false);

    const pendingHtml = renderToStaticMarkup(
      createElement(FazerReceiptCard, {
        title: "Confirming on Arc",
        status: "pending",
        network: { name: "Arc Network" },
        txHash: { hash: null, pendingLabel: "Confirming on Arc..." },
      }),
    );
    expect(pendingHtml).toContain('data-receipt-status="pending"');
    expect(pendingHtml).toContain("Confirming on Arc...");

    const confirmedHtml = renderToStaticMarkup(
      createElement(FazerReceiptCard, {
        title: "Successfully Sent",
        status: "confirmed",
        network: { name: "Arc Network" },
        txHash: { hash: "0xabc123", explorerUrl: "https://testnet.arcscan.app/tx/0xabc123" },
      }),
    );
    expect(confirmedHtml).toContain('data-receipt-status="confirmed"');
    expect(confirmedHtml).toContain("View on Explorer");
  });

  it("Send waits for an actual txHash before flipping social receipts from pending to confirmed and animates step-status", () => {
    const wizardSrc = src("src/app/(app)/send/send-wizard.tsx");
    expect(wizardSrc).toContain('setSentPaymentStatus(json.payment.txHash ? "confirmed" : "pending")');
    expect(wizardSrc).not.toContain('json.payment.txHash || json.payment.status === "completed" || json.payment.status === "held"');
    expect(wizardSrc).toContain('(mockTxHash && sentPaymentStatus === "confirmed")');
    expect(wizardSrc).toContain("if (body.payment.txHash) {");
    expect(wizardSrc).toContain("sawSettledWithoutHash = true");
    expect(wizardSrc).toMatch(/<motion\.div[\s\S]*?key=\{`step-status-\$\{sentPaymentId \|\| "latest"\}`\}/);
  });

  it("Bridge guards stageContentHeight against zero-height measurements during stage swaps", () => {
    const bridgeSrc = src("src/components/cctp-bridge-view.tsx");
    expect(bridgeSrc).toContain("if (nextHeight <= 0) return;");
    expect(bridgeSrc).toContain('status={txState.mintTxHash || txState.mintExplorerUrl || txState.isCompleted ? "confirmed" : "pending"}');
  });

  it("Claim pins the active queued receipt across background /api/claim refetches and keeps polling until txHash lands", () => {
    const claimSrc = src("src/app/claim/claim-flow.tsx");
    expect(claimSrc).toContain("const [queuedAmounts, setQueuedAmounts] = useState<Record<string, string>>({});");
    expect(claimSrc).toContain("const [activeQueuedId, setActiveQueuedId] = useState<string | null>(null);");
    const pinnedIdx = claimSrc.indexOf("activeQueuedId && queued[activeQueuedId] ? (");
    const emptyIdx = claimSrc.indexOf(") : activePayments.length === 0 ? (", pinnedIdx);
    expect(pinnedIdx).toBeGreaterThan(-1);
    expect(emptyIdx).toBeGreaterThan(pinnedIdx);
    expect(claimSrc).toContain("if (body.settled && (nextTxHash || nextExplorerUrl)) return;");
    expect(claimSrc).toContain("const settled = (settledProp || liveStatus.settled) && Boolean(liveStatus.txHash || liveStatus.explorerUrl || pollExhausted);");
  });

  it("Telegram Claim polls safely with cancellation/error handling and updates subtitle upon settlement", () => {
    const tgSrc = src("src/app/claim/telegram-claim.tsx");
    expect(tgSrc).toContain("if (json.settled && (json.txHash || json.explorerUrl)) return;");
    expect(tgSrc).toContain("${symbol} delivered${claimedTo");
    expect(tgSrc).not.toContain("window.setInterval(async () =>");
  });
});
