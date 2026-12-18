import { approvalErrorResponse } from "./approval-errors";
import { formatCooldownRemaining } from "./approval-password";
import { apiError } from "./http";
import type { SendRefusal } from "./payments";
import { PLATFORM_INFO, PLATFORM_NAMES, type Platform } from "./platforms";

/** The API response for a refused payment to an account on `platform`. */
export function sendErrorResponse(refusal: SendRefusal, platform: Platform = "x"): Response {
  const name = PLATFORM_NAMES[platform];
  switch (refusal.reason) {
    case "non_positive_amount":
      return apiError(400, "BAD_REQUEST", "Amount must be greater than zero");
    case "idempotency_conflict":
      return apiError(409, "CONFLICT", "This idempotency key was already used for a different payment");
    case "handle_not_found":
      return apiError(404, "HANDLE_NOT_FOUND", `No ${name} account found for that ${PLATFORM_INFO[platform].handleWord}`);
    case "lookup_unavailable":
      // X keeps the code it has always had, which the app already knows.
      return platform === "x"
        ? apiError(503, "X_UNAVAILABLE", "Couldn't check that handle with X right now. Try again in a moment.")
        : apiError(503, "SERVICE_UNAVAILABLE", `Couldn't check that ${PLATFORM_INFO[platform].handleWord} with ${name} right now. Try again in a moment.`);
    case "no_wallet":
      return apiError(409, "CONFLICT", "Your wallet isn't set up yet. Open the Wallet page first.");
    case "self_payment":
      return apiError(400, "BAD_REQUEST", `You can't send to your own ${name} account`);
    case "chain_unavailable":
      return apiError(503, "SERVICE_UNAVAILABLE", "Couldn't check your balance right now. Try again in a moment.");
    case "insufficient_balance":
      return apiError(422, "INSUFFICIENT_BALANCE", "You don't have enough USDC for this payment");
    case "asset_not_supported":
      return apiError(400, "BAD_REQUEST", "That token isn't available for payments here");
    case "escrow_token_not_allowed":
      return apiError(
        400,
        "TOKEN_NOT_ESCROW_ALLOWLISTED",
        "This stock can't be sent to an unlinked account yet - it is not enabled on the escrow contract. Send it to a 0x address or a Fazer Verified user instead.",
      );
    case "secondary_stock_direct_only":
      return apiError(
        400,
        "SECONDARY_STOCK_DIRECT_ONLY",
        "This asset supports direct sends only. Send it to a 0x address or a Fazer Verified user.",
      );
    case "asset_transfer_paused":
      return apiError(409, "TRANSFER_PAUSED", "Transfers of this asset are currently paused by the issuer. Try again later.");
    case "escrow_token_check_failed":
      return apiError(503, "SERVICE_UNAVAILABLE", "Couldn't check that asset right now. Try again in a moment.");
    case "over_daily_limit":
      return apiError(422, "OVER_DAILY_LIMIT", "This payment would go over your daily limit");
    case "approval_required":
    case "passkey_required":
    case "passkey_invalid":
    case "password_not_set":
    case "password_invalid":
    case "password_locked":
      return approvalErrorResponse(refusal, "payment");
    case "reply_claim_on_x_only":
      return apiError(400, "BAD_REQUEST", "Claim by reply works only for payments to X accounts");
    case "reply_claim_min_amount":
      return apiError(400, "REPLY_CLAIM_MIN_AMOUNT", "Claim with X reply is available for payments worth $5 or more");
    case "recipient_changed":
      return apiError(409, "CONFLICT", `That ${PLATFORM_INFO[platform].handleWord} belongs to a different ${name} account now`);
    case "username_payment_rules":
      return apiError(400, "USERNAME_PAYMENT_RULES", "Payments to a Telegram @username that isn't on Fazer yet must be private, password-protected and refundable after 24 hours.");
    case "claim_password_conflict":
      return apiError(400, "BAD_REQUEST", "Send either a claim password or its hash, not both");
    case "escrow_options_not_applicable":
      return apiError(
        400,
        "ESCROW_OPTIONS_NOT_APPLICABLE_TO_LINKED_RECIPIENT",
        "That account is on Fazer, so the payment goes directly to their Fazer wallet. Password protection, privacy, expiry and claim by reply only apply to people who have not joined yet - send again without them.",
      );
    case "outbound_cooldown": {
      const remaining = formatCooldownRemaining(refusal.cooldownUntil);
      return apiError(
        403,
        "OUTBOUND_COOLDOWN",
        `Outbound transfers are paused for ${remaining} following a Payment PIN reset. Self-moves and incoming claims are still available.`,
      );
    }
  }
}
