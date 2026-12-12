import { ApiError } from "./api/client";
import { errorMessage } from "./api/messages";
import { PLATFORM_NAMES, type Platform } from "./platforms";

/** What to tell someone when Fazer refuses a claim for their account on `platform`, however they claimed it. */
export function claimRefusalMessage(error: unknown, platform: Platform): string {
  const name = PLATFORM_NAMES[platform];
  if (error instanceof ApiError) {
    switch (error.code) {
      case "NOT_FOUND":
        return `This payment isn't waiting for your ${name} account.`;
      case "NOT_CLAIMABLE":
        return "This payment can't be claimed anymore.";
      case "X_ACCOUNT_TOO_NEW":
        // A week is CLAIM_MIN_X_ACCOUNT_AGE_DAYS's default in lib/env.ts; the terms say the same.
        return `This ${name} account is too new to claim. Fazer only pays out to ${name} accounts at least a week old, so a lookalike account can't take money meant for someone else. Try again once yours is. A payment nobody claims in time goes back to the sender.`;
    }
  }
  // RATE_LIMITED comes from two limits, the daily claim cap and the per-route request limit, and the API's
  // message says which, so it is shown as it is.
  return errorMessage(error, "Couldn't claim. Try again.");
}
