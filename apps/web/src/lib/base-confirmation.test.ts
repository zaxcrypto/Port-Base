import { expect, it, vi } from "vitest";
import { BaseConfirmationPending, confirmBaseOperation } from "./base-confirmation";

const hash = "0x1234";
const account = "0xabc";
const tx = "0x" + "ab".repeat(32);
const completed = { status: "complete", transactionHash: tx, userOpHash: hash };
const unavailable = async (): Promise<never> => { throw new Error("timeout"); };

it("recovers a timed-out confirmation by reading the same Base operation once", async () => {
  const lookup = vi.fn(async () => ({ ...completed, network: "base" }));
  expect(await confirmBaseOperation(hash, account, unavailable, lookup)).toBe(tx);
  expect(lookup).toHaveBeenCalledTimes(1);
});

it("accepts a matching confirmation without another provider call", async () => {
  const lookup = vi.fn(unavailable);
  expect(await confirmBaseOperation(hash, account, async () => ({
    ...completed, smartAccountAddress: "0xABC",
  }), lookup)).toBe(tx);
  expect(lookup).not.toHaveBeenCalled();
});

it("keeps unavailable, malformed and mismatched observations pending", async () => {
  await expect(confirmBaseOperation(hash, account, unavailable, unavailable)).rejects.toBeInstanceOf(BaseConfirmationPending);
  for (const change of [{ network: "base-sepolia" }, { userOpHash: "0x9876" }, { transactionHash: "0x" }, { status: "pending" }]) {
    await expect(confirmBaseOperation(hash, account, unavailable, async () => ({
      ...completed, network: "base", ...change,
    }))).rejects.toBeInstanceOf(BaseConfirmationPending);
  }
  await expect(confirmBaseOperation(hash, account, async () => ({
    ...completed, smartAccountAddress: "0xdef",
  }), unavailable)).rejects.toBeInstanceOf(BaseConfirmationPending);
});

it("distinguishes confirmed failure from a timeout", async () => {
  await expect(confirmBaseOperation(hash, account, unavailable, async () => ({
    network: "base", userOpHash: hash, status: "failed",
  }))).rejects.toThrow("Base operation failed");
});
