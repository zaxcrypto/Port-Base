import { cctpChainsForMode } from "./cctp-chains";
import { primaryChainIdForMode } from "./chain";
import { parseNetworkMode } from "./network-mode";

type ExplorerChainInfo = { name: string; icon: string; explorerTxPrefix: string; explorerTxSuffix?: string };

/** Extra supported chains beyond the CCTP list, keyed by network mode. */
const EXTRA_CHAINS: Record<"mainnet" | "testnet", Record<string, ExplorerChainInfo>> = {
  mainnet: {
    ethereum: {
      name: "Ethereum",
      icon: "/brand/ethereum.svg",
      explorerTxPrefix: "https://etherscan.io/tx/",
    },
  },
  testnet: {
    ethereum: {
      name: "Ethereum Sepolia",
      icon: "/brand/ethereum.svg",
      explorerTxPrefix: "https://sepolia.etherscan.io/tx/",
    },
  },
};

function chains(inputMode: unknown) {
  return cctpChainsForMode(parseNetworkMode(inputMode)) as Record<string, ExplorerChainInfo>;
}

/** Display name / logo / explorer for every chain a payment row can show, keyed by chain id. */
export function chainInfo(chain: string, inputMode: unknown = "mainnet"): ExplorerChainInfo {
  const mode = parseNetworkMode(inputMode);
  const cctp = chains(mode)[chain];
  return cctp ?? EXTRA_CHAINS[mode][chain] ?? chains(mode)[primaryChainIdForMode(mode)];
}

/** The block explorer's site name for a chain, for "View on X" links. */
export function explorerName(chain: string): string {
  switch (chain) {
    case "arc":
      return "ArcScan";
    case "base":
      return "BaseScan";
    case "arbitrum":
      return "Arbiscan";
    case "optimism":
      return "Optimism Etherscan";
    case "polygon":
      return "Polygonscan";
    case "avalanche":
      return "Snowtrace";
    case "unichain":
      return "Uniscan";
    case "monad":
      return "Monad Explorer";
    case "solana":
      return "Solana Explorer";
    default:
      return "Etherscan";
  }
}

function primaryExplorerBase(inputMode: unknown): string {
  const mode = parseNetworkMode(inputMode);
  return chains(mode)[primaryChainIdForMode(mode)].explorerTxPrefix.replace(/\/tx\/$/, "");
}

export function addressUrl(address: string, inputMode: unknown = "mainnet"): string {
  return `${primaryExplorerBase(inputMode)}/address/${address}`;
}

/** Transaction link on the explorer for `chain` (the mode's primary chain when the chain is unknown). */
export function txUrl(hash: string, chain?: string, inputMode: unknown = "mainnet"): string {
  const resolvedChain = chain ?? primaryChainIdForMode(inputMode);
  const info = chainInfo(resolvedChain, inputMode);
  return `${info.explorerTxPrefix}${hash}${info.explorerTxSuffix ?? ""}`;
}
