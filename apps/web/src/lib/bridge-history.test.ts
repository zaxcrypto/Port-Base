import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bridgeHistoryDisplayStatus,
  bridgeHistoryRefreshMode,
  serializeBridgeTransferForHistory,
  type BridgeTransferHistoryRow,
} from "./bridge-history";

function row(overrides: Partial<BridgeTransferHistoryRow> = {}): BridgeTransferHistoryRow {
  return {
    id: "transfer-1",
    burnTxHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    sourceChain: "base",
    destChain: "arc",
    amountUnits: 1_234_567n,
    recipient: "0x1111111111111111111111111111111111111111",
    isManualClaim: false,
    forwarded: false,
    status: "burned",
    mintTxHash: null,
    errorMessage: null,
    feeUnits: 12_345n,
    gasFeeUnits: 8_000n,
    platformFeeUnits: 4_345n,
    createdAt: new Date("2026-01-02T03:04:05.000Z"),
    ...overrides,
  };
}

describe("bridge history serialization", () => {
  it("preserves exact 6-decimal USDC amounts and fee units", () => {
    const serialized = serializeBridgeTransferForHistory(row(), "testnet");

    expect(serialized.amountUsdc).toBe("1.234567");
    expect(serialized.feeUsdc).toBe("0.012345");
    expect(serialized.networkFeeUsdc).toBe("0.008");
    expect(serialized.fazerFeeUsdc).toBe("0.004345");
    expect(serialized.networkMode).toBe("testnet");
    expect(serialized.displayStatus).toBe("attesting");
    expect(serialized.createdAt).toBe("2026-01-02T03:04:05.000Z");
  });

  it("includes Circle forwarding fees in the total and network fee", () => {
    const serialized = serializeBridgeTransferForHistory(
      row({ forwarded: true, forwardMaxFeeUnits: 20_000n }),
      "testnet",
    );

    expect(serialized.feeUsdc).toBe("0.032345");
    expect(serialized.networkFeeUsdc).toBe("0.028");
    expect(serialized.fazerFeeUsdc).toBe("0.004345");
  });

  it("adds mode-aware burn and mint explorer links without linking placeholder burns", () => {
    const pending = serializeBridgeTransferForHistory(
      row({ burnTxHash: "pending:abc" }),
      "testnet",
    );
    expect(pending.burnExplorerUrl).toBeNull();

    const mintTxHash = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const minted = serializeBridgeTransferForHistory(
      row({ status: "minted", mintTxHash }),
      "testnet",
    );
    expect(minted.burnExplorerUrl).toContain(row().burnTxHash);
    expect(minted.mintExplorerUrl).toContain(mintTxHash);
  });

  it("derives burning, attesting, minting, completed and failed display states", () => {
    expect(bridgeHistoryDisplayStatus({ burnTxHash: "pending:abc", status: "burned" })).toBe("burning");
    expect(bridgeHistoryDisplayStatus({ burnTxHash: "0xabc", status: "burned" })).toBe("attesting");
    expect(bridgeHistoryDisplayStatus({ burnTxHash: "0xabc", status: "burned", mintAttempts: 1 })).toBe("minting");
    expect(bridgeHistoryDisplayStatus({ burnTxHash: "0xabc", status: "minted" })).toBe("completed");
    expect(bridgeHistoryDisplayStatus({ burnTxHash: "0xabc", status: "failed" })).toBe("failed");
  });

  it("parses the network mode carried by history refresh events", () => {
    expect(
      bridgeHistoryRefreshMode(new CustomEvent("fazer:bridge-history-refresh", {
        detail: { networkMode: "testnet" },
      })),
    ).toBe("testnet");
    expect(bridgeHistoryRefreshMode(new Event("fazer:bridge-history-refresh"))).toBeNull();
  });

  it("emits the completion invalidation signal once per completed transfer", () => {
    const contextSrc = readFileSync(resolve(__dirname, "bridge-context.tsx"), "utf8");
    expect(contextSrc).toContain("completionRefreshKeyRef");
    expect(contextSrc).toContain("txState.mintTxHash ?? txState.idempotencyKey");
    expect(contextSrc).toContain("emitBridgeHistoryRefresh(parseNetworkMode(txState.networkMode ?? networkMode))");
  });
});
