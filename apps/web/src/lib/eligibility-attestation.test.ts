import { describe, expect, it } from "vitest";
import {
  ELIGIBILITY_ATTESTATION_KEY,
  ELIGIBILITY_VERSION,
  dismissEligibilityNotice,
  evaluateEligibilityFlow,
  hasCompletedEligibilityAttestation,
  isEligibilityNoticeDismissed,
  readEligibilityAttestation,
  writeEligibilityAttestation,
  type StorageLike,
} from "./eligibility-attestation";

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("2-step U.S. eligibility attestation flow", () => {
  it("blocks a U.S. user at Step 1 and never allows advancing to Step 2 or /sign-in", () => {
    const storage = memoryStorage();
    const state = evaluateEligibilityFlow({
      storage,
      jurisdiction: "us",
      step: 1,
      agreed: false,
    });
    expect(state.shouldSkipWizard).toBe(false);
    expect(state.isUsBlocked).toBe(true);
    expect(state.canContinueStep1).toBe(false);
    expect(state.nextStepOnContinue).toBe(1);
    expect(state.destinationOnComplete).toBeNull();
  });

  it("lets a Non-U.S. user advance Step 1 -> Step 2 -> Agree & Continue -> /sign-in and persists attestation", () => {
    const storage = memoryStorage();
    const step1 = evaluateEligibilityFlow({
      storage,
      jurisdiction: "non-us",
      step: 1,
      agreed: false,
    });
    expect(step1.isUsBlocked).toBe(false);
    expect(step1.canContinueStep1).toBe(true);
    expect(step1.nextStepOnContinue).toBe(2);

    const step2Unchecked = evaluateEligibilityFlow({
      storage,
      jurisdiction: "non-us",
      step: 2,
      agreed: false,
    });
    expect(step2Unchecked.canSubmitStep2).toBe(false);
    expect(step2Unchecked.destinationOnComplete).toBeNull();

    const step2Checked = evaluateEligibilityFlow({
      storage,
      jurisdiction: "non-us",
      step: 2,
      agreed: true,
    });
    expect(step2Checked.canSubmitStep2).toBe(true);
    expect(step2Checked.destinationOnComplete).toBe("/sign-in");

    const now = new Date("2026-12-12T20:00:00.000Z");
    const saved = writeEligibilityAttestation(storage, now);
    expect(saved).toEqual({
      accepted: true,
      nonUsConfirmed: true,
      version: ELIGIBILITY_VERSION,
      acceptedAt: "2026-12-12T20:00:00.000Z",
    });
    expect(readEligibilityAttestation(storage)).toEqual(saved);
    expect(hasCompletedEligibilityAttestation(storage)).toBe(true);
  });

  it("skips the wizard for returning users who already completed attestation", () => {
    const storage = memoryStorage();
    writeEligibilityAttestation(storage);

    const returning = evaluateEligibilityFlow({
      storage,
      jurisdiction: null,
      step: 1,
      agreed: false,
    });
    expect(returning.shouldSkipWizard).toBe(true);
  });

  it("ignores malformed or outdated attestation versions and persists compliance pill dismissal", () => {
    const storage = memoryStorage();
    storage.setItem(ELIGIBILITY_ATTESTATION_KEY, JSON.stringify({ accepted: true, nonUsConfirmed: true, version: "2025-01", acceptedAt: "2025-01-01T00:00:00.000Z" }));
    expect(hasCompletedEligibilityAttestation(storage)).toBe(false);

    expect(isEligibilityNoticeDismissed(storage)).toBe(false);
    dismissEligibilityNotice(storage);
    expect(isEligibilityNoticeDismissed(storage)).toBe(true);
  });
});
