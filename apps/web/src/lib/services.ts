import { erc20Abi, zeroAddress, type Address, type Hex } from "viem";
import { publicClientForMode, usdcAddressForMode } from "./chain";
import { chainEnv, getEscrowEnvironmentConfig } from "./env";
import { escrowAbi } from "./escrow";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { createFarcasterLookup } from "./farcaster";
import { createDiscordLookup, discordBotToken } from "./discord";
import { createGitHubLookup, githubLookupToken } from "./github";
import { createTelegramLookup, telegramBotToken } from "./telegram";
import type { EscrowChain, IndexedLog } from "./indexer";
import { getLogsChunked } from "./rpc";
import type { TrackingDeps } from "./tracking";
import type { UsdcReader } from "./wallets";
import { xBearerToken } from "./x";
import { createXUserLookup } from "./x-users";

/** Process-wide clients, created on first use so `next build` needs no secrets. */

const readers = new Map<NetworkMode, UsdcReader>();
let lookup: ReturnType<typeof createXUserLookup> | undefined;

/** Reads USDC on the Arc chain for exactly one isolated network mode. */
export function usdcReader(input: unknown = "mainnet"): UsdcReader {
  const mode = parseNetworkMode(input);
  const cached = readers.get(mode);
  if (cached) return cached;
  const env = chainEnv();
  const rpcUrl = mode === "testnet" ? env.ARC_RPC_URL : undefined;
  const client = publicClientForMode(mode, rpcUrl);
  const created = { readContract: (args) => client.readContract(args as Parameters<typeof client.readContract>[0]) } satisfies UsdcReader;
  readers.set(mode, created);
  return created;
}

/** X handle lookups, shared by the send preview and the send route so they share one cache. */
export function xLookup() {
  lookup ??= createXUserLookup({ bearer: xBearerToken() });
  return lookup;
}

/** The real dependencies for payment tracking: Circle for state, the chain for the final word. */
export function trackingDeps(input: unknown = "mainnet"): TrackingDeps {
  const mode = parseNetworkMode(input);
  const chainSettings = chainEnv();
  const client = publicClientForMode(mode, mode === "testnet" ? chainSettings.ARC_RPC_URL : undefined);
  const env = getEscrowEnvironmentConfig(mode);
  return {
    escrow: env.address as Address,
    previousEscrow: env.previousAddress as Address | undefined,
    circleTx: async (id) => (await import("./circle")).circleTransaction(id, mode),
    async receipt(hash: Hex) {
      try {
        const r = await client.getTransactionReceipt({ hash });
        return { status: r.status, logs: r.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data })), blockNumber: r.blockNumber };
      } catch (error) {
        if (error instanceof Error && error.name === "TransactionReceiptNotFoundError") return null;
        throw error;
      }
    },
    async blockTime(blockNumber: bigint) {
      const block = await client.getBlock({ blockNumber });
      return new Date(Number(block.timestamp) * 1000);
    },
  };
}

/**
 * The real chain view for the escrow indexer and reconciliation. `escrowAddress` selects which
 * escrow contract to read (the multi-asset V2 on mainnet by default; the legacy pass reads the
 * previous one explicitly).
 */
export function escrowChain(input: unknown = "mainnet", escrowAddress?: Address): EscrowChain {
  const mode = parseNetworkMode(input);
  const chainSettings = chainEnv();
  const client = publicClientForMode(mode, mode === "testnet" ? chainSettings.ARC_RPC_URL : undefined);
  const escrow = (escrowAddress ?? getEscrowEnvironmentConfig(mode).address) as Address;
  return {
    latestBlock: () => client.getBlockNumber(),
    async logs(fromBlock, toBlock) {
      // Ranges beyond every provider's eth_getLogs cap are halved down to leaves all tiers answer.
      const logs = await getLogsChunked(
        (fromBlock, toBlock) => client.getLogs({ address: escrow, fromBlock, toBlock }),
        fromBlock,
        toBlock,
      );
      return logs
        .filter((l) => l.transactionHash && l.logIndex !== null && l.blockNumber !== null)
        .map(
          (l): IndexedLog => ({
            address: l.address,
            topics: l.topics as Hex[],
            data: l.data,
            txHash: l.transactionHash!,
            logIndex: l.logIndex!,
            blockNumber: l.blockNumber!,
          }),
        );
    },
    escrowBalance: () => client.readContract({ address: usdcAddressForMode(mode), abi: erc20Abi, functionName: "balanceOf", args: [escrow] }),
    async escrowAssetBalance(token: Address) {
      if (token.toLowerCase() === zeroAddress) return client.getBalance({ address: escrow });
      return client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [escrow] });
    },
    // Only the multi-asset escrow has heldTotal; a revert here means a legacy contract, so callers
    // treat it as "not available" rather than a failure.
    async heldTotal(token: Address) {
      try {
        return await client.readContract({ address: escrow, abi: escrowAbi, functionName: "heldTotal", args: [token] });
      } catch {
        return null;
      }
    },
  };
}

let farcaster: ReturnType<typeof createFarcasterLookup> | undefined;

/** Farcaster username lookups, shared by the send preview and the send route so they share one cache. */
export function farcasterLookup() {
  farcaster ??= createFarcasterLookup();
  return farcaster;
}

let github: ReturnType<typeof createGitHubLookup> | undefined;

/** GitHub username lookups, shared by the send preview and the send route so they share one cache. */
export function githubLookup() {
  github ??= createGitHubLookup({ token: githubLookupToken() });
  return github;
}

let discord: ReturnType<typeof createDiscordLookup> | undefined;

/** Discord user lookups by ID, shared by the send preview and the send route so they share one cache. */
export function discordLookup() {
  discord ??= createDiscordLookup({ botToken: () => discordBotToken() });
  return discord;
}

let telegram: ReturnType<typeof createTelegramLookup> | undefined;

/** Telegram user lookups by ID, shared by the send preview and the send route so they share one cache. */
export function telegramLookup() {
  telegram ??= createTelegramLookup({ botToken: () => telegramBotToken() });
  return telegram;
}
