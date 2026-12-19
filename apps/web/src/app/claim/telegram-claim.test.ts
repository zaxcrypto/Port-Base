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

describe("telegram claim already-claimed handling", () => {
  it("hydrates the settled receipt straight from a claimed preview", () => {
    expect(src).toContain('json.payment.status === "claimed"');
    expect(src).toContain("setClaimedTo(json.payment.claimedTo ?? null)");
    expect(src).toContain("setSettlement({ settled: true, txHash: json.payment.txHash ?? null, explorerUrl: json.payment.explorerUrl ?? null })");
    expect(src).toContain('setPollOutcome({ kind: "settled" })');
    expect(src).toContain('setStep("done")');
  });

  it("treats ALREADY_CLAIMED / NOT_CLAIMABLE as a preview reload, not an error banner", () => {
    expect(src).toContain('"ALREADY_CLAIMED"');
    expect(src).toContain('"NOT_CLAIMABLE"');
    const block = src.slice(src.indexOf('"ALREADY_CLAIMED"'));
    expect(block).toContain("await loadPreview()");
  });

  it("settles the poll immediately when the status row is claimed", () => {
    expect(src).toContain('json.status === "claimed"');
    const block = src.slice(src.indexOf('json.status === "claimed"'));
    expect(block.indexOf('setPollOutcome({ kind: "settled" })')).toBeLessThan(400);
  });
});

describe("claim status authorization", () => {
  const routeSrc = readFileSync(join(__dirname, "..", "api", "claim", "status", "[id]", "route.ts"), "utf8");

  it("authorizes every Telegram recipient shape through telegramRecipientMatch, not raw id equality", () => {
    // Username-addressed payments carry a pseudo-id; the verified user's numeric id matches via
    // boundTelegramUserId or the username lock, so a signed-in or Mini App caller never gets a
    // 401 after a successful claim.
    expect(routeSrc).toContain('from "@/lib/telegram-claim"');
    const matches = routeSrc.match(/telegramRecipientMatch\(initial,/g) ?? [];
    expect(matches.length).toBe(3);
    expect(routeSrc).toContain("oauth.platform === \"telegram\"");
    expect(routeSrc).toContain("a.platform === \"telegram\"");
    expect(routeSrc).toContain("verifyTelegramInitData(initData, { botToken: telegramBotToken() })");
    expect(routeSrc).toContain("initData.length <= 8192");
    expect(routeSrc).not.toContain("miniAppTelegramUserId");
  });
});

describe("telegram claim done screen", () => {
  it("stops polling once settled or claimed", () => {
    expect(src).toContain('if (step !== "done" || !payment?.id || settlement.settled || payment.status === "claimed") return;');
    expect(src).toContain("payment?.status, settlement.settled");
    // A new claim resets poll state so an earlier settled/failed round can never bleed through.
    const claimBlock = src.slice(src.indexOf("const claim = async"));
    expect(claimBlock).toContain('setPollOutcome({ kind: "pending" });');
    expect(claimBlock).toContain('setSettlement({ settled: false, txHash: null, explorerUrl: null });');
    expect(claimBlock).toContain('setStep("done");');
  });

  it("renders the failure banner and the receipt mutually exclusively", () => {
    expect(src).toContain("const showReceipt = Boolean(");
    expect(src).toContain('pollOutcome.kind !== "failed" && pollOutcome.kind !== "timed_out"');
    expect(src).toContain("const showPollFailure = !showReceipt && step === \"done\"");
    expect(src).toContain("{showPollFailure && (");
    expect(src).toContain("{showReceipt && payment && (");
  });

  it("gates Claim to Fazer Wallet behind preview.canClaimToFazer", () => {
    expect(src).toContain("{preview?.canClaimToFazer ? (");
    expect(src).toContain("{!preview?.canClaimToFazer ? (");
    // Unlinked recipients get the external wallet path as primary plus a sign-in escape hatch.
    expect(src).toContain('variant={preview?.canClaimToFazer ? "secondary" : undefined}');
    expect(src).toContain("onClick={() => void signIn()}");
    expect(src).toContain("or sign in to Fazer to claim to a Fazer wallet");
  });

  it("offers Link Telegram in Fazer to a signed-in but unlinked recipient", () => {
    // canClaimToFazer is strictly the identities link - a bare Fazer session must never unlock
    // the wallet claim, but signed-in users get a direct link to Settings instead of sign-in.
    const previewRoute = readFileSync(join(__dirname, "../api/claim/telegram/preview/route.ts"), "utf8");
    expect(previewRoute).toContain("canClaimToFazer: Boolean(linked),");
    expect(previewRoute).not.toContain("canClaimToFazer: Boolean(linked) || Boolean(user)");
    expect(previewRoute).toContain("signedIn: Boolean(user)");
    const claimRoute = readFileSync(join(__dirname, "../api/claim/telegram/route.ts"), "utf8");
    expect(claimRoute).not.toContain("currentUser");
    expect(claimRoute).toContain("This Telegram account isn't linked to a Fazer wallet yet.");
    expect(src).toContain('preview?.signedIn ? "Link Telegram in Fazer" : "Sign in to Fazer"');
    expect(src).toContain("openFazerSettings");
    expect(src).toContain("or link this Telegram account in Fazer to claim to your Fazer wallet");
  });
});
