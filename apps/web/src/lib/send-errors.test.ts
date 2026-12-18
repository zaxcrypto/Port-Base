import { describe, expect, it } from "vitest";
import { apiErrorBody } from "./api/contract";
import { sendErrorResponse } from "./send-errors";
import type { SendFailure, SendRefusal } from "./payments";

const ALL: SendFailure[] = [
  "non_positive_amount",
  "idempotency_conflict",
  "handle_not_found",
  "lookup_unavailable",
  "no_wallet",
  "self_payment",
  "chain_unavailable",
  "insufficient_balance",
  "over_daily_limit",
  "approval_required",
  "passkey_required",
  "passkey_invalid",
  "password_not_set",
  "password_invalid",
  "password_locked",
  "reply_claim_on_x_only",
  "reply_claim_min_amount",
  "recipient_changed",
  "username_payment_rules",
  "claim_password_conflict",
  "escrow_options_not_applicable",
  "asset_not_supported",
  "asset_transfer_paused",
  "secondary_stock_direct_only",
  "escrow_token_not_allowed",
  "escrow_token_check_failed",
  "outbound_cooldown",
];

/** A refusal for `reason`, with what a wrong or locked password adds. */
function refusal(reason: SendFailure): SendRefusal {
  if (reason === "password_invalid") return { ok: false, reason, attemptsLeft: 2 };
  if (reason === "password_locked") return { ok: false, reason, lockedUntil: new Date(Date.now() + 15 * 60_000) };
  if (reason === "outbound_cooldown") return { ok: false, reason, cooldownUntil: new Date(Date.now() + 24 * 60 * 60_000) };
  return { ok: false, reason } as SendRefusal;
}

describe("sendErrorResponse", () => {
  it("maps every refusal to a contract error with the right status", async () => {
    const expected: Record<SendFailure, [number, string]> = {
      non_positive_amount: [400, "BAD_REQUEST"],
      idempotency_conflict: [409, "CONFLICT"],
      handle_not_found: [404, "HANDLE_NOT_FOUND"],
      lookup_unavailable: [503, "X_UNAVAILABLE"],
      no_wallet: [409, "CONFLICT"],
      self_payment: [400, "BAD_REQUEST"],
      chain_unavailable: [503, "SERVICE_UNAVAILABLE"],
      insufficient_balance: [422, "INSUFFICIENT_BALANCE"],
      over_daily_limit: [422, "OVER_DAILY_LIMIT"],
      approval_required: [403, "APPROVAL_REQUIRED"],
      passkey_required: [403, "PASSKEY_REQUIRED"],
      passkey_invalid: [403, "PASSKEY_INVALID"],
      password_not_set: [409, "PASSWORD_NOT_SET"],
      password_invalid: [403, "PASSWORD_INVALID"],
      password_locked: [403, "PASSWORD_LOCKED"],
      reply_claim_on_x_only: [400, "BAD_REQUEST"],
      reply_claim_min_amount: [400, "REPLY_CLAIM_MIN_AMOUNT"],
      recipient_changed: [409, "CONFLICT"],
      username_payment_rules: [400, "USERNAME_PAYMENT_RULES"],
      claim_password_conflict: [400, "BAD_REQUEST"],
      escrow_options_not_applicable: [400, "ESCROW_OPTIONS_NOT_APPLICABLE_TO_LINKED_RECIPIENT"],
      asset_not_supported: [400, "BAD_REQUEST"],
      asset_transfer_paused: [409, "TRANSFER_PAUSED"],
      secondary_stock_direct_only: [400, "SECONDARY_STOCK_DIRECT_ONLY"],
      escrow_token_not_allowed: [400, "TOKEN_NOT_ESCROW_ALLOWLISTED"],
      escrow_token_check_failed: [503, "SERVICE_UNAVAILABLE"],
      outbound_cooldown: [403, "OUTBOUND_COOLDOWN"],
    };
    for (const reason of ALL) {
      const res = sendErrorResponse(refusal(reason));
      expect([res.status, apiErrorBody.parse(await res.json()).error.code], reason).toEqual(expected[reason]);
    }
  });

  it("says how many tries a wrong password leaves, and how long a locked one waits", async () => {
    expect((await sendErrorResponse(refusal("password_invalid")).json()).error.message).toBe(
      "That password isn't right. 2 tries left before it locks for a while.",
    );
    expect((await sendErrorResponse(refusal("password_locked")).json()).error.message).toBe("Too many wrong passwords. Try again in 15 minutes.");
  });

  it("keeps the Telegram username message off the generic password guard", async () => {
    const rules = (await sendErrorResponse(refusal("username_payment_rules"), "telegram").json()).error.message as string;
    const conflict = (await sendErrorResponse(refusal("claim_password_conflict"), "google").json()).error.message as string;
    expect(rules).toContain("Telegram @username");
    expect(conflict).not.toMatch(/telegram|username|escrow/i);
  });

  it("explains the linked-recipient refusal without the word escrow", async () => {
    const res = sendErrorResponse(refusal("escrow_options_not_applicable"), "x");
    expect(res.status).toBe(400);
    const body = apiErrorBody.parse(await res.json());
    expect(body.error.code).toBe("ESCROW_OPTIONS_NOT_APPLICABLE_TO_LINKED_RECIPIENT");
    expect(body.error.message).not.toMatch(/escrow/i);
    expect(body.error.message).toContain("on Fazer");
  });

  it("names Farcaster when the recipient is there", async () => {
    const missing = await sendErrorResponse({ ok: false, reason: "handle_not_found" }, "farcaster").json();
    expect(missing.error.message).toBe("No Farcaster account found for that username");
    const down = sendErrorResponse({ ok: false, reason: "lookup_unavailable" }, "farcaster");
    expect(down.status).toBe(503);
    expect((await down.json()).error).toMatchObject({ code: "SERVICE_UNAVAILABLE", message: expect.stringContaining("Farcaster") });
  });
});
