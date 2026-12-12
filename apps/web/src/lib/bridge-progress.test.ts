import { describe, expect, it, vi } from "vitest";
import { bridgeStreamTick, type BridgeStreamTickDeps } from "./bridge-progress";
import type { IrisV2Message } from "./cctp";

const msg = (over: Partial<IrisV2Message> = {}): IrisV2Message => ({
  status: "complete",
  message: `0x${"00".repeat(500)}`,
  attestation: `0x${"aa".repeat(100)}`,
  ...over,
});

function deps(over: Partial<BridgeStreamTickDeps> = {}) {
  const markMinted = vi.fn(async () => {});
  const kickSweep = vi.fn();
  const loadRow = vi.fn(async () => ({ status: "burned", mintTxHash: null, forwarded: true }));
  const fetchMessage = vi.fn(async () => msg());
  return { markMinted, kickSweep, loadRow, fetchMessage, ...over };
}

describe("bridgeStreamTick", () => {
  it("returns minted immediately for an already-minted row", async () => {
    const d = deps({ loadRow: async () => ({ status: "minted", mintTxHash: "0xabc" }) });
    const r = await bridgeStreamTick({ autoMint: true }, d);
    expect(r).toEqual({ type: "minted", mintTxHash: "0xabc" });
    expect(d.fetchMessage).not.toHaveBeenCalled();
  });

  it("marks minted when Iris shows destinationMintTxHash (forwardState CONFIRMED)", async () => {
    const d = deps({
      fetchMessage: async () =>
        msg({ forwardState: "CONFIRMED", destinationMintTxHash: "0xdead" }),
    });
    const r = await bridgeStreamTick({ autoMint: true }, d);
    expect(r).toEqual({ type: "minted", mintTxHash: "0xdead" });
    expect(d.markMinted).toHaveBeenCalledWith("0xdead");
  });

  it("marks minted on forwardTxHash once Circle reports it confirmed", async () => {
    const d = deps({ fetchMessage: async () => msg({ forwardTxHash: "0xbeef", forwardState: "CONFIRMED" }) });
    const r = await bridgeStreamTick({ autoMint: true }, d);
    expect(r).toEqual({ type: "minted", mintTxHash: "0xbeef" });
  });

  it("does not trust a forwardTxHash while forwarding is still pending", async () => {
    const d = deps({ fetchMessage: async () => msg({ forwardTxHash: "0xbeef", forwardState: "PENDING" }) });
    const r = await bridgeStreamTick({ autoMint: true }, d);
    expect(r).toEqual({ type: "forwarding" });
    expect(d.markMinted).not.toHaveBeenCalled();
  });

  it("reports forwarding while Circle completes (no hash yet)", async () => {
    const d = deps({ fetchMessage: async () => msg({ forwardState: "PENDING" }) });
    const r = await bridgeStreamTick({ autoMint: true }, d);
    expect(r).toEqual({ type: "forwarding" });
    expect(d.markMinted).not.toHaveBeenCalled();
  });

  it("non-forwarded auto rows report minting and kick the sweeper, never mint inline", async () => {
    const d = deps({
      loadRow: async () => ({ status: "burned", mintTxHash: null, forwarded: false }),
    });
    const r = await bridgeStreamTick({ autoMint: true }, d);
    expect(r).toEqual({ type: "minting" });
    expect(d.kickSweep).toHaveBeenCalledOnce();
  });

  it("manual rows get the ready_to_claim payload", async () => {
    const d = deps({
      loadRow: async () => ({ status: "burned", mintTxHash: null, forwarded: false, isManualClaim: true }),
    });
    const r = await bridgeStreamTick({ autoMint: true }, d);
    expect(r.type).toBe("ready_to_claim");
  });

  it("reports attesting when Iris has no complete attestation", async () => {
    const d = deps({ fetchMessage: async () => null });
    expect(await bridgeStreamTick({ autoMint: true }, d)).toEqual({ type: "attesting" });
  });
});
