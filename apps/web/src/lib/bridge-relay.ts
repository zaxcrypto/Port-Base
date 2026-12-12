import { encodeFunctionData, parseAbiItem, type Hex } from "viem";
import {
  cctpChainsForMode,
  cctpMessageTransmitterForMode,
  cctpPublicClient,
  getBridgeRelayerAccount,
  messageTransmitterV2Abi,
  type CctpChainId,
} from "./cctp";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { executeEvmRelayerTx } from "./relayer-engine";
/**
 * Finds the destination mint transaction for a CCTP V2 message by scanning MessageReceived logs
 * for the message nonce. Returns the tx hash when the nonce was already executed, null otherwise
 * (including on RPC failure, callers must not treat null as "definitely not minted" when the
 * query itself may have failed).
 */
export async function findCctpMintTxHash(
  destChainId: CctpChainId,
  message: Hex,
  inputMode: unknown = "mainnet",
): Promise<Hex | null> {
  const mode = parseNetworkMode(inputMode);
  try {
    const publicClient = cctpPublicClient(destChainId, mode);
    // CCTP V2 message layout: version(4B) + sourceDomain(4B) + destDomain(4B) + nonce(32B)
    const nonce = (`0x${message.slice(26, 90)}`) as Hex;
    const latest = await publicClient.getBlockNumber();
    const fromBlock = latest > 2_000n ? latest - 2_000n : 0n;
    const logs = await publicClient.getLogs({
      address: cctpMessageTransmitterForMode(mode),
      event: parseAbiItem(
        "event MessageReceived(address indexed caller, uint32 sourceDomain, bytes32 indexed nonce, bytes32 sender, uint32 indexed finalityThresholdExecuted, bytes messageBody)",
      ),
      args: { nonce },
      fromBlock,
      toBlock: latest,
    });
    return logs[0]?.transactionHash ?? null;
  } catch {
    return null;
  }
}

export async function relayMintOnDestination(
  destChainId: CctpChainId,
  message: Hex,
  attestation: Hex,
  inputMode: NetworkMode = "mainnet",
): Promise<{ txHash?: Hex; alreadyMinted?: boolean; costWei?: bigint }> {
  const mode = parseNetworkMode(inputMode);
  const relayer = getBridgeRelayerAccount(mode);
  if (!relayer) {
    throw new Error("Bridge relayer wallet is not configured");
  }
  const cfg = cctpChainsForMode(mode)[destChainId];
  if (cfg.isSolana || !cfg.chain) {
    throw new Error(`${destChainId} does not use EVM relayMintOnDestination`);
  }

  const lookupAlreadyMinted = async (): Promise<{ txHash?: Hex; alreadyMinted: true }> => {
    const txHash = await findCctpMintTxHash(destChainId, message, mode);
    return txHash ? { txHash, alreadyMinted: true } : { alreadyMinted: true };
  };

  const data = encodeFunctionData({
    abi: messageTransmitterV2Abi,
    functionName: "receiveMessage",
    args: [message, attestation],
  });

  try {
    const { txHash, costWei } = await executeEvmRelayerTx({
      chainId: destChainId,
      to: cctpMessageTransmitterForMode(mode),
      data,
      networkMode: mode,
    });
    return { txHash, costWei };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("Nonce already used")) {
      return lookupAlreadyMinted();
    }
    throw err;
  }
}
