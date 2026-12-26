import { decodeEventLog, erc20Abi, parseAbi, type TransactionReceipt } from "viem";

const entryPoint = "0x0000000071727de22e5e9d8baf0edac6f37da032";
const events = parseAbi([
  "event BeforeExecution()",
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
]);

// A bundler transaction may contain multiple operations, even for the same account.
// Accept exactly one positive credit in our execution interval. A split fill or
// an unfamiliar EntryPoint is safe to leave in USDC for manual review.
export function verifiedSwapProceeds(
  receipt: Pick<TransactionReceipt, "status" | "transactionHash" | "logs">,
  leg: { txHash: string; userOpHash: string },
  account: string,
  usdc: string,
): bigint {
  if (receipt.status !== "success" || receipt.transactionHash !== leg.txHash) return 0n;
  const wallet = account.toLowerCase();
  let executing = false;
  let credit = 0n;
  let debit = 0n;
  let ambiguous = false;
  for (const log of receipt.logs) {
    if (log.removed) return 0n;
    if (log.address.toLowerCase() === entryPoint) {
      const event = decodeEventLogSafe(log, events);
      if (!event) continue;
      if (event.eventName === "BeforeExecution") executing = true;
      else if (event.args.userOpHash === leg.userOpHash) {
        return executing && event.args.success && event.args.sender.toLowerCase() === wallet &&
          !ambiguous && credit > debit ? credit - debit : 0n;
      }
      credit = debit = 0n;
      ambiguous = false;
    } else if (executing && log.address.toLowerCase() === usdc.toLowerCase()) {
      const transfer = decodeEventLogSafe(log, erc20Abi);
      if (transfer?.eventName !== "Transfer") continue;
      const { from, to, value } = transfer.args;
      if (from.toLowerCase() === wallet) debit += value;
      if (to.toLowerCase() === wallet && value > 0n) {
        if (credit) ambiguous = true;
        credit += value;
      }
    }
  }
  return 0n;
}

function decodeEventLogSafe<const T extends typeof events | typeof erc20Abi>(log: TransactionReceipt["logs"][number], abi: T) {
  try {
    return decodeEventLog({ abi, data: log.data, topics: log.topics });
  } catch {
    return null;
  }
}
