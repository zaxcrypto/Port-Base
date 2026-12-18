import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Source-guard for the Mini App settlement poll: the claim status fetch authenticates with signed
 * initData (the Mini App has no session cookie), a recorded failureReason or a hard HTTP failure
 * stops the spinner with a readable error, and forty quiet polls end in an explicit timed-out state
 * with Retry Claim and Check Status actions.
 */
const src = readFileSync(join(__dirname, "telegram-claim.tsx"), "utf8");

describe("telegram claim status polling", () => {
  it("sends signed initData on every status poll", () => {
    expect(src).toContain("/api/claim/status/${encodeURIComponent(payment.id)}");
    expect(src).toContain('"x-telegram-init-data": initData');
    expect(src).toContain("headers: initData ?");
  });

  it("models pending, settled, failed and timed_out outcomes distinctly", () => {
    expect(src).toContain('kind: "pending"');
    expect(src).toContain('kind: "settled"');
    expect(src).toContain('{ kind: "failed"; errorMessage: string }');
    expect(src).toContain('{ kind: "timed_out" }');
  });

  it("stops polling on a recorded failureReason instead of spinning to exhaustion", () => {
    expect(src).toContain("json.status === \"held\" && json.failureReason");
    expect(src).toContain('setPollOutcome({ kind: "failed", errorMessage');
  });

  it("fails on 401/403 and 5xx responses, and times out after 40 attempts", () => {
    expect(src).toContain("res.status === 401 || res.status === 403");
    expect(src).toContain("res.status >= 500");
    expect(src).toContain("attempts >= 40");
    expect(src).toContain('setPollOutcome({ kind: "timed_out" })');
  });

  it("renders the untruncated failure reason with Retry Claim and Check Status", () => {
    expect(src).toContain("pollOutcome.errorMessage");
    expect(src).toContain("break-words whitespace-pre-wrap");
    expect(src).not.toContain("line-clamp");
    expect(src).toContain("Retry Claim");
    expect(src).toContain("Check Status");
    // Retry Claim returns to the destination step with the settlement error cleared.
    const retry = src.slice(src.indexOf("const retryClaim"));
    expect(retry).toContain('setStep("destination")');
    expect(retry).toContain('setPollOutcome({ kind: "pending" })');
  });
});
