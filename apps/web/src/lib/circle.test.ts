import { describe, expect, it } from "vitest";
import { toFunctionSignature } from "viem";
import { approveRequest, CIRCLE_EVM_BLOCKCHAINS, claimRelayRequest, depositRequest, escrowCallBatch, payRequest, refundRelayRequest, walletCreateRequest } from "./circle";
import { escrowAbi } from "./escrow";

describe("walletCreateRequest", () => {
  it("provisions one unified EOA wallet across all EVM blockchains tagged with the user ID", () => {
    expect(walletCreateRequest("usr_1", "5b0c8a52-4c39-4a8e-9d1e-3f1d2b7c9a10", "ws_1")).toEqual({
      walletSetId: "ws_1",
      blockchains: CIRCLE_EVM_BLOCKCHAINS,
      count: 1,
      accountType: "EOA",
      metadata: [{ name: "dots-user", refId: "usr_1" }],
      idempotencyKey: "5b0c8a52-4c39-4a8e-9d1e-3f1d2b7c9a10",
    });
  });
});

describe("payment requests", () => {
  const ESCROW = "0x00000000000000000000000000000000000E5c20";
  const TO = "0x000000000000000000000000000000000000B0b0";
  const RECIPIENT = `0x${"ab".repeat(32)}` as const;
  const signatures = escrowAbi.filter((i) => i.type === "function").map((i) => toFunctionSignature(i));

  it("approves the escrow for exactly the payment total, as an integer amount", () => {
    expect(approveRequest({ walletId: "w1", escrow: ESCROW, totalUnits: 25_000_000n, idempotencyKey: "k1" })).toMatchObject({
      walletId: "w1",
      contractAddress: "0x3600000000000000000000000000000000000000",
      abiFunctionSignature: "approve(address,uint256)",
      abiParameters: [ESCROW, "25000000"],
      idempotencyKey: "k1",
    });
  });

  it("calls pay(token, to, total, fee) on the escrow, matching its ABI", () => {
    const req = payRequest({ walletId: "w1", escrow: ESCROW, to: TO, totalUnits: 25_000_000n, feeUnits: 200_000n, idempotencyKey: "k2" });
    expect(req).toMatchObject({
      contractAddress: ESCROW,
      abiFunctionSignature: "pay(address,address,uint256,uint256)",
      abiParameters: ["0x3600000000000000000000000000000000000000", TO, "25000000", "200000"],
      idempotencyKey: "k2",
    });
    expect(signatures).toContain(req.abiFunctionSignature);
  });

  it("calls deposit(token, total, fee, recipient) on the escrow, matching its ABI", () => {
    const req = depositRequest({ walletId: "w1", escrow: ESCROW, totalUnits: 25_000_000n, feeUnits: 200_000n, recipient: RECIPIENT, refundDelay: 604_800n, idempotencyKey: "k3" });
    expect(req).toMatchObject({
      contractAddress: ESCROW,
      abiFunctionSignature: "deposit(address,uint256,uint256,bytes32,uint256)",
      abiParameters: ["0x3600000000000000000000000000000000000000", "25000000", "200000", RECIPIENT, "604800"],
    });
    expect(signatures).toContain(req.abiFunctionSignature);
  });
});

describe("relayer requests", () => {
  const ESCROW = "0x00000000000000000000000000000000000E5c20";
  const signatures = escrowAbi.filter((i) => i.type === "function").map((i) => toFunctionSignature(i));

  it("calls claim(depositId, recipient, to, deadline, signature) from the relayer wallet", () => {
    const req = claimRelayRequest({
      walletId: "relayer",
      escrow: ESCROW,
      depositId: 7n,
      recipient: `0x${"ab".repeat(32)}`,
      to: "0x000000000000000000000000000000000000b0b0",
      deadline: 1_800_000_000n,
      signature: `0x${"cd".repeat(65)}`,
      idempotencyKey: "k",
    });
    expect(req).toMatchObject({
      walletId: "relayer",
      contractAddress: ESCROW,
      abiFunctionSignature: "claim(uint256,bytes32,address,uint256,bytes)",
      abiParameters: ["7", `0x${"ab".repeat(32)}`, "0x000000000000000000000000000000000000b0b0", "1800000000", `0x${"cd".repeat(65)}`],
      idempotencyKey: "k",
    });
    expect(signatures).toContain(req.abiFunctionSignature);
  });

  it("calls refund(depositId) from the relayer wallet", () => {
    const req = refundRelayRequest({ walletId: "relayer", escrow: ESCROW, depositId: 7n, idempotencyKey: "k" });
    expect(req).toMatchObject({ contractAddress: ESCROW, abiFunctionSignature: "refund(uint256)", abiParameters: ["7"] });
    expect(signatures).toContain(req.abiFunctionSignature);
  });
});

describe("escrowCallBatch (multi-asset deposit/pay calls)", () => {
  const ESCROW = "0x00000000000000000000000000000000000e5c20";
  const CALL = "0xdeadbeef" as const;

  it("approves the escrow for exactly the total then calls it, for an ERC-20 asset", () => {
    const token = "0xb20000000000000000000058b8c947e44011dfe6";
    const calls = escrowCallBatch({ escrow: ESCROW, token, units: 123_456_789n, calldata: CALL });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ to: token });
    // approve(escrow, 123456789)
    expect(calls[0].data).toContain(ESCROW.slice(2).toLowerCase());
    expect(calls[0].data).toContain((123_456_789n).toString(16).padStart(64, "0"));
    expect(calls[0].value).toBeUndefined();
    expect(calls[1]).toMatchObject({ to: ESCROW, data: CALL });
  });

  it("sends native ETH as the call value with no approve", () => {
    const calls = escrowCallBatch({ escrow: ESCROW, token: "0x0000000000000000000000000000000000000000", units: 500_000_000_000_000_000n, calldata: CALL });
    expect(calls).toEqual([{ to: ESCROW, value: 500_000_000_000_000_000n, data: CALL }]);
  });
});
