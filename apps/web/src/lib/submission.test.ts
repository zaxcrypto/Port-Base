import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, erc20Abi, parseAbi, type Hex, type TransactionReceipt } from "viem";
import { extensionWallet } from "./extension-wallet";
import { pendingFingerprint, pendingSubmission, isConfirming, settlement } from "./submission";
import { verifiedSwapProceeds } from "./swap-proceeds";

const hash = `0x${"ab".repeat(32)}` as Hex;
const tx = `0x${"cd".repeat(32)}` as Hex;
const wallet = `0x${"12".repeat(20)}` as Hex;
const usdc = `0x${"34".repeat(20)}` as Hex;
const other = `0x${"56".repeat(20)}` as Hex;
const entry = "0x0000000071727de22e5e9d8baf0edac6f37da032";
const abi = parseAbi(["event BeforeExecution()", "event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)"]);
const start = { address: entry, topics: encodeEventTopics({ abi, eventName: "BeforeExecution" }), data: "0x" };
const end = (userOpHash: Hex, success = true) => ({
  address: entry, topics: encodeEventTopics({ abi, eventName: "UserOperationEvent", args: { userOpHash, sender: wallet, paymaster: other } }),
  data: encodeAbiParameters([{type:"uint256"},{type:"bool"},{type:"uint256"},{type:"uint256"}], [1n, success, 0n, 0n]),
});
const transfer = (value: bigint, from = other, to = wallet) => ({
  address: usdc, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }),
  data: encodeAbiParameters([{ type: "uint256" }], [value]),
});
function proceeds(...logs: unknown[]) {
  return verifiedSwapProceeds({ status: "success", transactionHash: tx, logs: logs as TransactionReceipt["logs"] }, { userOpHash: hash, txHash: tx }, wallet, usdc);
}

describe("Base settlement", () => {
  it("excludes unrelated credits, other operations and concurrent withdrawals", () => {
    expect(proceeds(start, transfer(50n), end(tx), transfer(100n), transfer(2n, wallet, other), end(hash), transfer(40n, wallet, other))).toBe(98n);
  });
  it("stops without a unique verified credit", () => {
    expect(proceeds(start, end(hash))).toBe(0n);
    expect(proceeds(start, transfer(100n), transfer(50n), end(hash))).toBe(0n);
    expect(proceeds(start, transfer(100n), end(hash, false))).toBe(0n);
    expect(proceeds(start, transfer(100n), end(tx))).toBe(0n);
    expect(proceeds(start, { ...transfer(100n), address: other }, end(hash))).toBe(0n);
  });
  it("never presents a submitted operation as a transaction", () => {
    expect(pendingSubmission(hash)).toEqual({ userOpHash: hash, pending: true, txHash: null, status: "pending_confirmation" });
    expect(isConfirming(202, { txHash: hash })).toBe(true);
    expect(isConfirming(200, { status: "pending_confirmation" })).toBe(true);
    expect(isConfirming(200, { pending: true })).toBe(true);
    expect(isConfirming(200, { txHash: tx })).toBe(false);
  });
  it.each(["approval", "vault", "swap", "leg1", "leg2"] as const)("reconciles only a matching terminal %s", (stage) => {
    const key = pendingFingerprint("gate", stage, { reserved: true, dayUtc: "2026-12-26" }, 99n);
    const result = { network: "base", userOpHash: hash, status: "complete", transactionHash: tx };
    expect(settlement(key, tx, result)).toBeNull();
    expect(settlement(key, hash, { ...result, status: "pending" })).toBeNull();
    expect(settlement(key, hash, result)?.outcome).toBe(stage === "approval" ? "approval_only" : stage === "leg1" ? "partial" : "confirmed");
    expect(settlement(key, hash, { ...result, status: "failed" })?.release).toBe(stage === "leg2" ? 0n : 99n);
  });
  it("serializes only the verified chain", () => {
    const base = { address: wallet, blockchain: "BASE", balance: "4.50" };
    expect(extensionWallet("mainnet", base)).toMatchObject({ defaultChain: "base", balancesByChain: { base: 4.5 } });
    expect(extensionWallet("testnet", base)).toBeNull();
    expect(extensionWallet("testnet", { ...base, blockchain: "ARC-TESTNET" })).toMatchObject({ defaultChain: "arc", balancesByChain: { arc: 4.5 } });
  });
});
