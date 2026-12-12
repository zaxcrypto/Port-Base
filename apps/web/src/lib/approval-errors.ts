import type { ApprovalFailure } from "./approvals";
import { apiError } from "./http";

/** How long until a locked password opens again, in words: "in 15 minutes", "in 4 hours". */
export function untilInWords(until: Date, now: Date = new Date()): string {
  const minutes = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 60_000));
  if (minutes < 90) return `in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return `in ${Math.ceil(minutes / 60)} hours`;
}

/** The API response for an approval that didn't happen, on a payment or on a change (settings, the password, passkeys). */
export function approvalErrorResponse(failure: ApprovalFailure, what: "payment" | "change", now?: Date): Response {
  switch (failure.reason) {
    case "approval_required":
      return apiError(403, "APPROVAL_REQUIRED", `Approve this ${what} with your passkey or password`);
    case "passkey_required":
      return apiError(403, "PASSKEY_REQUIRED", `Confirm this ${what} with your passkey`);
    case "passkey_invalid":
      return apiError(403, "PASSKEY_INVALID", `That passkey approval didn't match this ${what}. Try again.`);
    case "password_not_set":
      return apiError(409, "PASSWORD_NOT_SET", "Set a password in Settings first");
    case "password_invalid": {
      const left = failure.attemptsLeft;
      return apiError(403, "PASSWORD_INVALID", `That password isn't right. ${left} ${left === 1 ? "try" : "tries"} left before it locks for a while.`);
    }
    case "password_locked":
      return apiError(403, "PASSWORD_LOCKED", `Too many wrong passwords. Try again ${untilInWords(failure.lockedUntil, now)}.`);
  }
}
