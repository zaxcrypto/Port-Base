import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  RECEIPT_CARD_DELAY_S,
  RECEIPT_HEADER_DELAY_S,
  RECEIPT_ROW_BASE_DELAY_S,
  RECEIPT_ROW_DURATION_S,
  RECEIPT_ROW_STAGGER_S,
  RECEIPT_TICK_DRAW_END_S,
  RECEIPT_TICK_LIFT_END_S,
  receiptCardMotion,
  receiptFooterMotion,
  receiptHeaderMotion,
  receiptRowMotion,
  receiptTickLiftMotion,
  shouldShowReceiptPlatformRow,
} from "./receipt-reveal";

describe("receipt reveal choreography", () => {
  it("omits the redundant Platform: X row on X receipts while keeping other social platforms", () => {
    expect(shouldShowReceiptPlatformRow("social", "x")).toBe(false);
    expect(shouldShowReceiptPlatformRow("social", "telegram")).toBe(true);
    expect(shouldShowReceiptPlatformRow("social", "discord")).toBe(true);
    expect(shouldShowReceiptPlatformRow("social", "github")).toBe(true);
    expect(shouldShowReceiptPlatformRow("social", "google")).toBe(true);
    expect(shouldShowReceiptPlatformRow("crypto", "x")).toBe(false);
    expect(shouldShowReceiptPlatformRow("fazer", "x")).toBe(false);
  });

  it("runs a 3-phase GPay choreography: center tick draw (0-450ms) -> lift (450-820ms) -> staggered rows", () => {
    const tick = receiptTickLiftMotion(false);
    expect(tick.initial).toEqual({ y: 120, scale: 0.85 });
    expect(tick.animate).toEqual({
      y: [120, 120, 0],
      scale: [0.85, 1.18, 1.08, 1],
    });
    expect(RECEIPT_TICK_DRAW_END_S).toBe(0.45);
    expect(RECEIPT_TICK_LIFT_END_S).toBe(0.82);

    const header = receiptHeaderMotion(false);
    const card = receiptCardMotion(false);
    expect(header.transition.delay).toBe(RECEIPT_HEADER_DELAY_S);
    expect(card.transition.delay).toBe(RECEIPT_CARD_DELAY_S);
    expect(RECEIPT_HEADER_DELAY_S).toBeGreaterThan(RECEIPT_TICK_DRAW_END_S);
    expect(RECEIPT_CARD_DELAY_S).toBeGreaterThan(RECEIPT_HEADER_DELAY_S);
    expect(RECEIPT_ROW_BASE_DELAY_S).toBeGreaterThan(RECEIPT_CARD_DELAY_S);

    const delays = Array.from({ length: 7 }, (_, i) => {
      const row = receiptRowMotion(i, false);
      expect(row.initial).toEqual({ opacity: 0, y: 8 });
      return row.transition.delay ?? 0;
    });
    for (let i = 1; i < delays.length; i += 1) {
      expect(delays[i] - delays[i - 1]).toBeCloseTo(RECEIPT_ROW_STAGGER_S, 6);
    }
    const lastRowFinishS = delays[delays.length - 1] + RECEIPT_ROW_DURATION_S;
    expect(lastRowFinishS).toBeGreaterThanOrEqual(1.1);
    expect(lastRowFinishS).toBeLessThanOrEqual(1.35);

    const footer = receiptFooterMotion(7, false);
    expect(footer.transition.delay).toBeCloseTo(RECEIPT_ROW_BASE_DELAY_S + 7 * RECEIPT_ROW_STAGGER_S, 6);
  });

  it("disables all checkmark lift and stagger motion when prefers-reduced-motion is active", () => {
    const entries = [
      receiptTickLiftMotion(true),
      receiptHeaderMotion(true),
      receiptCardMotion(true),
      receiptRowMotion(0, true),
      receiptRowMotion(5, true),
      receiptFooterMotion(7, true),
    ];
    for (const entry of entries) {
      expect(entry.initial).toBe(false);
      expect(entry.transition.duration).toBe(0);
    }
  });

  it("enables initial animation when returning from VerifyIntentView and uses the canonical expandable receipt", () => {
    const wizard = readFileSync(join(__dirname, "..", "app", "(app)", "send", "send-wizard.tsx"), "utf8");
    expect(wizard).toContain('<AnimatePresence mode="popLayout" initial={step === "status"}>');
    expect(wizard).toContain('key={`step-status-${sentPaymentId || "latest"}`}');
    expect(wizard).toContain("useReducedMotion()");
    expect(wizard).toContain("shouldShowReceiptPlatformRow(selectedMode, selectedPlatform)");
    expect(wizard).toContain("<FazerReceiptCard");
    expect(wizard).toContain("<FazerReceiptBrand />");
    expect(wizard).toContain("showHeader={false}");
    expect(wizard).toContain("receiptFooterMotion(");
  });
});
