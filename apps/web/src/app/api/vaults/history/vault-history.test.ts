import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FILTER_ACTIONS, parseVaultDedupeKey, toVaultTransaction, vaultNameForAddress } from "./route";

describe("vault history backend mapping", () => {
  it("parses vault dedupe keys into action and tx hash", () => {
    expect(parseVaultDedupeKey("vault:borrow:0xabc123def456")).toEqual({ action: "borrow", txHash: "0xabc123def456" });
    expect(parseVaultDedupeKey("vault:repay:0xDEADBEEF99")).toEqual({ action: "repay", txHash: "0xDEADBEEF99" });
  });

  it("rejects malformed or non-vault keys", () => {
    expect(parseVaultDedupeKey("payment:abc")).toBeNull();
    expect(parseVaultDedupeKey("vault:unknown:0xabc12345")).toBeNull();
    expect(parseVaultDedupeKey("vault:borrow:notahash")).toBeNull();
    expect(parseVaultDedupeKey("vault:borrow")).toBeNull();
    expect(parseVaultDedupeKey("")).toBeNull();
  });

  it("maps every pill filter to the right actions", () => {
    expect(FILTER_ACTIONS.earn).toEqual(["deposit", "withdraw"]);
    expect(FILTER_ACTIONS.borrow).toEqual(["borrow", "repay"]);
    expect(FILTER_ACTIONS.rewards).toEqual(["claim"]);
    expect(FILTER_ACTIONS.all).toContain("deposit");
    expect(FILTER_ACTIONS.all).toContain("claim");
  });

  it("resolves canonical vault names from their address", () => {
    expect(vaultNameForAddress("0xbeeef04a51cd086d9c8a6b2d7b1a3f05b8c15f01")).toBe("Steakhouse USDC");
    expect(vaultNameForAddress("0xBEeef04a51cd086d9c8a6b2d7b1a3f05b8c15f01".toLowerCase())).toBe("Steakhouse USDC");
    expect(vaultNameForAddress("0x0000000000000000000000000000000000000000")).toBeNull();
  });

  it("builds a completed transaction row carrying the on-chain tx hash", () => {
    const row = {
      id: "n1",
      dedupeKey: "vault:borrow:0xaaaaaaaabbbb",
      createdAt: new Date("2026-12-09T18:53:00Z"),
      metadata: { vaultName: "META Collateral", amount: 0.07 },
    } as never;
    const tx = toVaultTransaction(row, "borrow", "0xaaaaaaaabbbb");
    expect(tx.type).toBe("borrow");
    expect(tx.vaultName).toBe("META Collateral");
    expect(tx.amount).toBe(0.07);
    expect(tx.asset).toBe("USDC");
    expect(tx.status).toBe("completed");
    expect(tx.txHash).toBe("0xaaaaaaaabbbb");
  });

  it("falls back to the canonical vault name when metadata only carries the vault address", () => {
    const row = {
      id: "n2",
      dedupeKey: "vault:deposit:0xccccccccdddd",
      createdAt: new Date(),
      metadata: { vaultId: "0xbeeef04a51cd086d9c8a6b2d7b1a3f05b8c15f01", amount: 25 },
    } as never;
    const tx = toVaultTransaction(row, "deposit", "0xccccccccdddd");
    expect(tx.vaultName).toBe("Steakhouse USDC");
  });
});

describe("localhost dummy vault history fixture", () => {
  it("seeds every action type including stock collateral rows, all with tx hashes", () => {
    const mocks = readFileSync(path.resolve(__dirname, "../../../../mocks/vaults.ts"), "utf8");
    for (const type of ["deposit", "withdraw", "borrow", "repay", "claim"]) {
      expect(mocks).toContain(`seed("${type}"`);
    }
    expect(mocks).toContain("META Collateral");
    expect(mocks).toContain("GOOGL Collateral");
    expect(mocks).toContain("Gauntlet USDC Prime");
    expect(mocks).toContain("txHash: hash");
  });

  it("mock mode can never activate in production", () => {
    const mockModeSrc = readFileSync(path.resolve(__dirname, "../../../../lib/mock-mode.ts"), "utf8");
    expect(mockModeSrc).toContain('env.NODE_ENV === "production"');
    expect(mockModeSrc).toContain("return false");
  });
});
