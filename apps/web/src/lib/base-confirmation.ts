import type { Hex } from "viem";

export class BaseConfirmationPending extends Error {
  constructor(readonly userOpHash: Hex) {
    super("Base confirmation pending");
  }
}

type Operation = { status: string; userOpHash: string; transactionHash?: string };

/** Recheck the same accepted operation once. Neither callback can submit a new payment. */
export async function confirmBaseOperation(
  hash: Hex,
  account: string,
  wait: () => Promise<Operation & { smartAccountAddress: string }>,
  lookup: () => Promise<Operation & { network: string }>,
): Promise<Hex> {
  const first = await wait().catch(() => null);
  const result = first ?? await lookup().catch(() => null);
  if (!result || result.userOpHash !== hash ||
      ("network" in result ? result.network !== "base" : result.smartAccountAddress?.toLowerCase() !== account.toLowerCase())) {
    throw new BaseConfirmationPending(hash);
  }
  if (result.status === "failed") throw new Error("Base operation failed");
  if (result.status !== "complete" || !result.transactionHash || !/^0x[0-9a-f]{64}$/i.test(result.transactionHash)) {
    throw new BaseConfirmationPending(hash);
  }
  return result.transactionHash as Hex;
}
