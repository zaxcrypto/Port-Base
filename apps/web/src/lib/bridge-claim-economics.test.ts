import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cctpMessageAmountUnits, relayerClaimCapsFor } from "@/lib/bridge-claim-caps";

/**
 * Batch 2B commit 5: manual-claim bridge rows can never be relayer-minted, and relayered claims
 * carry a minimum amount plus per-user and per-chain daily caps so dust-transfer mining cannot
 * burn the relayer down.
 */
function read(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("manual-claim bridge rows are refused relayer minting", () => {
  it("history/mint rejects isManualClaim rows before any relayer gas is spent", () => {
    const route = read("src/app/api/bridge/history/mint/route.ts");
    expect(route).toContain("transfer.isManualClaim");
    expect(route).toContain("MANUAL_CLAIM_REQUIRED");
    expect(route).toContain("does not include destination gas");
    // The refusal happens before the quote evaluation and relay work in the recorded path.
    const refusal = route.indexOf("transfer.isManualClaim");
    const relay = route.indexOf("relayMintOnDestination(", refusal);
    const quote = route.indexOf("evaluateBridgeGasQuote(", refusal);
    expect(refusal).toBeGreaterThan(-1);
    expect(quote).toBeGreaterThan(refusal);
    expect(relay).toBeGreaterThan(refusal);
  });

  it("already-minted manual rows still report success through the reconcile self-heal", () => {
    const route = read("src/app/api/bridge/history/mint/route.ts");
    // The self-heal sits BEFORE the refusal: a transfer that is actually minted on-chain is
    // always reported as such - only new relayer gas is refused.
    const heal = route.indexOf("reconcileBridgeTransfer(transfer)");
    const refusal = route.indexOf("transfer.isManualClaim");
    expect(heal).toBeGreaterThan(-1);
    expect(refusal).toBeGreaterThan(heal);
  });
});

describe("relayered claim economics", () => {
  it("decodes the burn amount from the raw CCTP message body", () => {
    // mintRecipient occupies hex chars 370..434, the amount word follows at 434..498.
    const amount = 123456789n;
    const message = "0x" + "00".repeat(184) + "ab".repeat(32) + amount.toString(16).padStart(64, "0") + "00".repeat(32);
    expect(cctpMessageAmountUnits(message)).toBe(amount);
    expect(cctpMessageAmountUnits("0x12")).toBe(0n);
    expect(cctpMessageAmountUnits("garbage")).toBe(0n);
  });

  it("enforces the $1 mainnet minimum with looser testnet constants", () => {
    expect(relayerClaimCapsFor("mainnet").minAmountUnits).toBe(1_000_000n);
    expect(relayerClaimCapsFor("mainnet").perUserPerDay).toBe(5);
    expect(relayerClaimCapsFor("mainnet").perChainPerDay).toBe(200);
    // Uniform logic, looser testnet constants so QA is never blocked.
    expect(relayerClaimCapsFor("testnet").minAmountUnits).toBeLessThan(1_000_000n);
    expect(relayerClaimCapsFor("testnet").perUserPerDay).toBeGreaterThan(5);
    const route = read("src/app/api/bridge/claim/route.ts");
    expect(route).toContain("BELOW_RELAYER_MINIMUM");
    expect(route).toContain("amountUnits < minimumUnits");
  });

  it("Solana claims price the recipient ATA rent into the minimum when the ATA is missing", () => {
    const route = read("src/app/api/bridge/claim/route.ts");
    expect(route).toContain("getAccountInfo(new PublicKey(recipientAtaAddress))");
    expect(route).toContain("0.00204 * solUsd");
    expect(route).toContain("minimumUnits += rentUnits");
  });

  it("caps relayered claims per user per day and per chain per day, failing closed", () => {
    const caps = read("src/lib/bridge-claim-caps.ts");
    expect(caps).toContain("perUserPerDay: 5");
    expect(caps).toContain("perChainPerDay: 200");
    // The cap check fails closed when the ledger cannot answer.
    expect(caps).toContain("} catch {\n    return { ok: false, reason: \"user_cap\", retryAfterSeconds: 600 };");
    const route = read("src/app/api/bridge/claim/route.ts");
    expect(route).toContain("checkRelayerClaimCaps");
    expect(route).toContain('503');
    expect(route).toContain("Daily relayered claim limit reached");
  });

  it("records confirmed relayered mints into the ledger in both mint paths", () => {
    const route = read("src/app/api/bridge/claim/route.ts");
    const writes = route.match(/recordRelayerClaim\(\{/g) ?? [];
    expect(writes.length).toBe(2);
    // And only on a real relayed hash, never on already-minted replays.
    expect(route).toContain("if (txHash) {\n        await recordRelayerClaim");
  });

  it("the ledger table exists with user-day and chain-day indexes", () => {
    const schema = read("src/db/schema.ts");
    expect(schema).toContain('pgTable(\n  "bridge_relayer_claims"');
    expect(schema).toContain("bridge_relayer_claims_user_day");
    expect(schema).toContain("bridge_relayer_claims_chain_day");
  });
});
