export const ELIGIBILITY_ATTESTATION_KEY = "fazer:eligibility_attestation:v1";
export const ELIGIBILITY_NOTICE_DISMISSED_KEY = "fazer:us_notice_dismissed:v1";
export const ELIGIBILITY_VERSION = "2026-12";

export type JurisdictionChoice = "non-us" | "us";
export type EligibilityStep = 1 | 2;

export interface EligibilityAttestation {
  accepted: true;
  nonUsConfirmed: true;
  version: string;
  acceptedAt: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readEligibilityAttestation(storage: StorageLike | null = defaultStorage()): EligibilityAttestation | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(ELIGIBILITY_ATTESTATION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EligibilityAttestation> | null;
    if (
      parsed &&
      parsed.accepted === true &&
      parsed.nonUsConfirmed === true &&
      parsed.version === ELIGIBILITY_VERSION &&
      typeof parsed.acceptedAt === "string" &&
      parsed.acceptedAt.length > 0
    ) {
      return {
        accepted: true,
        nonUsConfirmed: true,
        version: parsed.version,
        acceptedAt: parsed.acceptedAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function hasCompletedEligibilityAttestation(storage: StorageLike | null = defaultStorage()): boolean {
  return readEligibilityAttestation(storage) !== null;
}

export function writeEligibilityAttestation(
  storage: StorageLike | null = defaultStorage(),
  now: Date = new Date(),
): EligibilityAttestation {
  const record: EligibilityAttestation = {
    accepted: true,
    nonUsConfirmed: true,
    version: ELIGIBILITY_VERSION,
    acceptedAt: now.toISOString(),
  };
  if (storage) {
    try {
      storage.setItem(ELIGIBILITY_ATTESTATION_KEY, JSON.stringify(record));
    } catch {
      // Ignore storage quota or private-mode errors so navigation still succeeds.
    }
  }
  return record;
}

export function isEligibilityNoticeDismissed(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(ELIGIBILITY_NOTICE_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissEligibilityNotice(storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(ELIGIBILITY_NOTICE_DISMISSED_KEY, "1");
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Pure wizard transition helper: determines whether the user should skip the wizard,
 * whether Step 1 can advance, and whether Step 2 can complete and redirect to /sign-in.
 */
export function evaluateEligibilityFlow(input: {
  storage?: StorageLike | null;
  jurisdiction: JurisdictionChoice | null;
  step: EligibilityStep;
  agreed: boolean;
}) {
  const alreadyAccepted = hasCompletedEligibilityAttestation(input.storage);
  const isUsBlocked = input.jurisdiction === "us";
  const canContinueStep1 = input.step === 1 && input.jurisdiction === "non-us";
  const canSubmitStep2 = input.step === 2 && input.jurisdiction === "non-us" && input.agreed;
  return {
    shouldSkipWizard: alreadyAccepted,
    isUsBlocked,
    canContinueStep1,
    canSubmitStep2,
    nextStepOnContinue: canContinueStep1 ? (2 as const) : input.step,
    destinationOnComplete: canSubmitStep2 ? "/sign-in" : null,
  };
}
