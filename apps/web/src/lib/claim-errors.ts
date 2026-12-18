import type { ClaimFailure, ClaimRefusal } from "./claims";
import { apiError } from "./http";
import { PLATFORM_NAMES, type Platform } from "./platforms";

/** The API response for a refused claim for an account on `platform`, however it was claimed. */
export function claimErrorResponse(failure: ClaimRefusal | ClaimFailure, platform: Platform): Response {
  const obj = typeof failure === "string" ? ({ ok: false, reason: failure } as ClaimRefusal) : failure;
  const name = PLATFORM_NAMES[platform];
  switch (obj.reason) {
    case "not_found":
      return apiError(404, "NOT_FOUND", `No payment waiting for this ${name} account`);
    case "not_claimable":
      return apiError(409, "NOT_CLAIMABLE", "This payment can't be claimed");
    case "network_mode_mismatch":
      return apiError(409, "NETWORK_MODE_MISMATCH", "Payment belongs to a different network mode");
    case "claim_window_closing":
      return apiError(409, "CLAIM_WINDOW_CLOSING", "This payment is about to go back to the sender");
    case "claim_in_progress":
      return apiError(409, "CLAIM_IN_PROGRESS", "A claim to another address is in progress. Try again in 15 minutes.");
    case "invalid_destination":
      return apiError(400, "BAD_REQUEST", "That isn't a valid destination address");
    case "account_too_new":
      return apiError(403, "X_ACCOUNT_TOO_NEW", `This ${name} account is too new to claim. If unclaimed, the payment goes back to the sender.`);
    case "too_many_claims":
      return apiError(429, "RATE_LIMITED", `Too many claims from this ${name} account today. Try again tomorrow.`);
    case "password_required":
      return apiError(403, "CLAIM_PASSWORD_REQUIRED", "Enter the claim password to unlock this payment");
    case "password_invalid": {
      const left = "attemptsLeft" in obj ? obj.attemptsLeft : undefined;
      const suffix = typeof left === "number" ? ` (${left} ${left === 1 ? "attempt" : "attempts"} remaining)` : "";
      return apiError(403, "PASSWORD_INVALID", `Incorrect claim password${suffix}`, typeof left === "number" ? { attemptsLeft: left } : undefined);
    }
    case "password_locked": {
      const until = "lockedUntil" in obj ? obj.lockedUntil : undefined;
      const mins = until ? Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000)) : 15;
      return apiError(
        429,
        "PASSWORD_LOCKED",
        `Too many wrong password attempts. Locked for ${mins} ${mins === 1 ? "minute" : "minutes"}.`,
        until ? { lockedUntil: until.toISOString() } : undefined,
      );
    }
  }
}

/**
 * Sanitizes a stored claim/settlement failure reason before it reaches the poll response. On-chain
 * and relayer errors can carry stack traces, RPC URLs with embedded API keys, bearer tokens, or raw
 * key material; the poller only ever needs the first diagnostic line with all of that stripped.
 */
export function sanitizeClaimFailureReason(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  // First line only: stack traces and multi-line dumps drop everything after the first newline.
  let text = raw.split("\n", 1)[0];
  const stackFrame = text.search(/\s+at\s+\S+\s*\(/);
  if (stackFrame >= 0) text = text.slice(0, stackFrame);
  text = text
    // URLs can embed API keys in userinfo or query (RPC endpoints, indexer URLs).
    .replace(/https?:\/\/[^\s"'<>)]+/gi, "[redacted-url]")
    // Authorization headers should never reach the client.
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    // Raw key material: 64-hex secrets with or without a 0x prefix.
    .replace(/\b(?:0x)?[0-9a-fA-F]{64}\b/g, "[redacted-hex]")
    // key=..., secret:..., token=... style inline credentials.
    .replace(/(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length === 0) return null;
  return text.length > 240 ? `${text.slice(0, 240)}...` : text;
}
