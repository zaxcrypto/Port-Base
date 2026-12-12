export const RECEIPT_EASE = [0.22, 1, 0.36, 1] as const;

export const RECEIPT_TICK_DRAW_END_S = 0.45;
export const RECEIPT_TICK_LIFT_END_S = 0.82;
export const RECEIPT_HEADER_DELAY_S = 0.68;
export const RECEIPT_CARD_DELAY_S = 0.74;
export const RECEIPT_ROW_BASE_DELAY_S = 0.78;
export const RECEIPT_ROW_STAGGER_S = 0.05;
export const RECEIPT_ROW_DURATION_S = 0.18;

/** Returns whether the receipt details card should show the standalone Platform row. */
export function shouldShowReceiptPlatformRow(selectedMode: string, selectedPlatform: string): boolean {
  return selectedMode === "social" && selectedPlatform !== "x";
}

/**
 * 3-phase GPay-style checkmark motion:
 * - Phase 1 (0 - 450ms): centered in the viewport with a crisp scale pop (0.85 -> 1.18 -> 1.08)
 * - Phase 2 (450 - 820ms): smoothly glides upward into its resting header position (y: 120 -> 0, scale -> 1)
 */
export function receiptTickLiftMotion(reduced: boolean) {
  if (reduced) {
    return {
      initial: false as const,
      animate: { y: 0, scale: 1 },
      transition: { duration: 0 },
    };
  }
  const drawRatio = RECEIPT_TICK_DRAW_END_S / RECEIPT_TICK_LIFT_END_S;
  return {
    initial: { y: 120, scale: 0.85 },
    animate: {
      y: [120, 120, 0],
      scale: [0.85, 1.18, 1.08, 1],
    },
    transition: {
      duration: RECEIPT_TICK_LIFT_END_S,
      y: {
        duration: RECEIPT_TICK_LIFT_END_S,
        times: [0, drawRatio, 1],
        ease: RECEIPT_EASE,
      },
      scale: {
        duration: RECEIPT_TICK_LIFT_END_S,
        times: [0, 0.28, drawRatio, 1],
        ease: RECEIPT_EASE,
      },
    },
  };
}

/** Reveals the "Successfully Sent" title and recipient subtitle as the checkmark lifts into place. */
export function receiptHeaderMotion(reduced: boolean) {
  if (reduced) {
    return {
      initial: false as const,
      animate: { opacity: 1, y: 0 },
      transition: { duration: 0 },
    };
  }
  return {
    initial: { opacity: 0, y: 10 },
    animate: { opacity: 1, y: 0 },
    transition: {
      delay: RECEIPT_HEADER_DELAY_S,
      duration: 0.22,
      ease: RECEIPT_EASE,
    },
  };
}

/** Fades in the receipt container card cleanly right before its rows stagger in. */
export function receiptCardMotion(reduced: boolean) {
  if (reduced) {
    return {
      initial: false as const,
      animate: { opacity: 1, y: 0 },
      transition: { duration: 0 },
    };
  }
  return {
    initial: { opacity: 0, y: 12 },
    animate: { opacity: 1, y: 0 },
    transition: {
      delay: RECEIPT_CARD_DELAY_S,
      duration: 0.2,
      ease: RECEIPT_EASE,
    },
  };
}

/** Staggers each receipt row in one by one at a crisp 50ms cadence with an 8px upward slide. */
export function receiptRowMotion(index: number, reduced: boolean) {
  if (reduced) {
    return {
      initial: false as const,
      animate: { opacity: 1, y: 0 },
      transition: { duration: 0 },
    };
  }
  return {
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    transition: {
      delay: RECEIPT_ROW_BASE_DELAY_S + index * RECEIPT_ROW_STAGGER_S,
      duration: RECEIPT_ROW_DURATION_S,
      ease: RECEIPT_EASE,
    },
  };
}

/** Staggers each receipt row in one by one from left to right after the checkmark lifts into place. */
export function receiptRowSlideInMotion(index: number, reduced: boolean) {
  if (reduced) {
    return {
      initial: false as const,
      animate: { opacity: 1, x: 0 },
      transition: { duration: 0 },
    };
  }
  return {
    initial: { opacity: 0, x: -16 },
    animate: { opacity: 1, x: 0 },
    transition: {
      delay: RECEIPT_ROW_BASE_DELAY_S + index * RECEIPT_ROW_STAGGER_S,
      duration: 0.22,
      ease: RECEIPT_EASE,
    },
  };
}

/** Reveals the Claim Link card and Done button right after the final receipt row. */
export function receiptFooterMotion(rowCount: number, reduced: boolean) {
  if (reduced) {
    return {
      initial: false as const,
      animate: { opacity: 1, y: 0 },
      transition: { duration: 0 },
    };
  }
  return {
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    transition: {
      delay: RECEIPT_ROW_BASE_DELAY_S + Math.max(rowCount, 1) * RECEIPT_ROW_STAGGER_S,
      duration: 0.18,
      ease: RECEIPT_EASE,
    },
  };
}
