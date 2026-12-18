import { defineChain, type Address, type Chain } from "viem";
import {
  arbitrum,
  arbitrumSepolia,
  arcTestnet,
  avalanche,
  avalancheFuji,
  base,
  baseSepolia,
  optimism,
  optimismSepolia,
  polygon,
  polygonAmoy,
  monad,
  unichain,
} from "viem/chains";
import { parseNetworkMode } from "./network-mode";

const unichainSepolia = defineChain({
  id: 1301,
  name: "Unichain Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://sepolia.unichain.org"] },
  },
  blockExplorers: {
    default: { name: "Uniscan", url: "https://sepolia.uniscan.xyz" },
  },
  testnet: true,
});

const monadTestnet = defineChain({
  id: 10143,
  name: "Monad Testnet",
  nativeCurrency: { name: "Monad", symbol: "MON", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://testnet-rpc.monad.xyz"] },
  },
  blockExplorers: {
    default: { name: "Monad Explorer", url: "https://testnet.monadexplorer.com" },
  },
  testnet: true,
});

const arcMainnet = defineChain({
  id: 5042,
  name: "Arc",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc.mainnet.arc.io"] },
  },
});

export type CctpChainId =
  | "arc"
  | "base"
  | "arbitrum"
  | "optimism"
  | "avalanche"
  | "polygon"
  | "unichain"
  | "monad"
  | "solana";

export interface CctpChainConfig {
  id: CctpChainId;
  name: string;
  shortName: string;
  icon: string;
  speed: "Speed" | "Slow";
  gasSymbol: string;
  coingeckoId: string | null;
  fallbackUsdPrice: number;
  domainId: number;
  isSolana?: boolean;
  chain?: Chain;
  usdcAddress: string;
  bridgeRouter?: Address;
  gaslessRouter?: Address;
  explorerTxPrefix: string;
  explorerTxSuffix?: string;
}

export const CCTP_TESTNET_CHAINS: Record<CctpChainId, CctpChainConfig> = {
  arc: {
    id: "arc",
    name: "Arc Testnet",
    shortName: "Arc",
    icon: "/brand/arc-network.svg",
    speed: "Speed",
    gasSymbol: "USDC",
    coingeckoId: null,
    fallbackUsdPrice: 1,
    domainId: 26,
    chain: arcTestnet,
    usdcAddress: "0x3600000000000000000000000000000000000000",
    bridgeRouter: "0x506380859234a77d707bD09640774de3a18e454a",
    gaslessRouter: "0x506380859234a77d707bD09640774de3a18e454a",
    explorerTxPrefix: `${arcTestnet.blockExplorers.default.url}/tx/`,
  },
  base: {
    id: "base",
    name: "Base Sepolia",
    shortName: "Base",
    icon: "/brand/base.svg",
    speed: "Speed",
    gasSymbol: "ETH",
    coingeckoId: "ethereum",
    fallbackUsdPrice: 2500,
    domainId: 6,
    chain: baseSepolia,
    usdcAddress: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    bridgeRouter: "0x6cb02793efdeb2C91322625D3F819Ac2c60f3804",
    gaslessRouter: "0x6cb02793efdeb2C91322625D3F819Ac2c60f3804",
    explorerTxPrefix: "https://sepolia.basescan.org/tx/",
  },
  arbitrum: {
    id: "arbitrum",
    name: "Arbitrum Sepolia",
    shortName: "Arbitrum",
    icon: "/brand/arbitrum.svg",
    speed: "Speed",
    gasSymbol: "ETH",
    coingeckoId: "ethereum",
    fallbackUsdPrice: 2500,
    domainId: 3,
    chain: arbitrumSepolia,
    usdcAddress: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    bridgeRouter: "0xAAd047A831301B15473b332a533F4a051B2E451f",
    gaslessRouter: "0xAAd047A831301B15473b332a533F4a051B2E451f",
    explorerTxPrefix: "https://sepolia.arbiscan.io/tx/",
  },
  optimism: {
    id: "optimism",
    name: "OP Sepolia",
    shortName: "Optimism",
    icon: "/brand/optimism.svg",
    speed: "Speed",
    gasSymbol: "ETH",
    coingeckoId: "ethereum",
    fallbackUsdPrice: 2500,
    domainId: 2,
    chain: optimismSepolia,
    usdcAddress: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7",
    bridgeRouter: "0xCc8A77471135bC2Aa8Ac5427a78e7A159DCeB73E",
    gaslessRouter: "0xCc8A77471135bC2Aa8Ac5427a78e7A159DCeB73E",
    explorerTxPrefix: "https://sepolia-optimism.etherscan.io/tx/",
  },
  avalanche: {
    id: "avalanche",
    name: "Avalanche Fuji",
    shortName: "Avalanche",
    icon: "/brand/avalanche.svg",
    speed: "Speed",
    gasSymbol: "AVAX",
    coingeckoId: "avalanche-2",
    fallbackUsdPrice: 20,
    domainId: 1,
    chain: avalancheFuji,
    usdcAddress: "0x5425890298aed601595a70AB815c96711a31Bc65",
    bridgeRouter: "0x1D6e042aaD9c0C2A887c98519f367eFC03B6c5A0",
    gaslessRouter: "0x1D6e042aaD9c0C2A887c98519f367eFC03B6c5A0",
    explorerTxPrefix: "https://testnet.snowtrace.io/tx/",
  },
  polygon: {
    id: "polygon",
    name: "Polygon Amoy",
    shortName: "Polygon",
    icon: "/brand/polygon.svg",
    speed: "Speed",
    gasSymbol: "POL",
    coingeckoId: "polygon-ecosystem-token",
    fallbackUsdPrice: 0.25,
    domainId: 7,
    chain: polygonAmoy,
    usdcAddress: "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582",
    bridgeRouter: "0x1E125Da78b8AC9eCbdA814B94f6BB2572E4b7D50",
    gaslessRouter: "0x1E125Da78b8AC9eCbdA814B94f6BB2572E4b7D50",
    explorerTxPrefix: "https://amoy.polygonscan.com/tx/",
  },
  unichain: {
    id: "unichain",
    name: "Unichain Sepolia",
    shortName: "Unichain",
    icon: "/brand/unichain.svg",
    speed: "Speed",
    gasSymbol: "ETH",
    coingeckoId: "ethereum",
    fallbackUsdPrice: 2500,
    domainId: 10,
    chain: unichainSepolia,
    usdcAddress: "0x31d0220469e10c4E71834a79b1f276d740d3768F",
    bridgeRouter: "0x1144a27B27f8435dA1665E49d17A4e5d6dF93283",
    gaslessRouter: "0x1144a27B27f8435dA1665E49d17A4e5d6dF93283",
    explorerTxPrefix: "https://sepolia.uniscan.xyz/tx/",
  },
  monad: {
    id: "monad",
    name: "Monad Testnet",
    shortName: "Monad",
    icon: "/brand/monad.svg",
    speed: "Speed",
    gasSymbol: "MON",
    coingeckoId: "monad",
    fallbackUsdPrice: 0.05,
    domainId: 15,
    chain: monadTestnet,
    usdcAddress: "0x534b2f3A21130d7a60830c2Df862319e593943A3",
    bridgeRouter: "0x8591E377f193B6Ff503647087568793C33F36b01",
    gaslessRouter: "0x8591E377f193B6Ff503647087568793C33F36b01",
    explorerTxPrefix: "https://testnet.monadexplorer.com/tx/",
  },
  solana: {
    id: "solana",
    name: "Solana Devnet",
    shortName: "Solana",
    icon: "/brand/solana.svg",
    speed: "Speed",
    gasSymbol: "SOL",
    coingeckoId: "solana",
    fallbackUsdPrice: 150,
    domainId: 5,
    isSolana: true,
    usdcAddress: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    explorerTxPrefix: "https://explorer.solana.com/tx/",
    explorerTxSuffix: "?cluster=devnet",
  },
};

/** Mainnet CCTP chain topology. FazerBridgeRouter addresses are intentionally absent until deployed. */
export const CCTP_MAINNET_CHAINS: Record<CctpChainId, CctpChainConfig> = {
  arc: {
    id: "arc",
    name: "Arc",
    shortName: "Arc",
    icon: "/brand/arc-network.svg",
    speed: "Speed",
    gasSymbol: "USDC",
    coingeckoId: null,
    fallbackUsdPrice: 1,
    domainId: 26,
    chain: arcMainnet,
    usdcAddress: "0x3600000000000000000000000000000000000000",
    explorerTxPrefix: "https://scan.arc.io/tx/",
  },
  base: {
    id: "base",
    name: "Base",
    shortName: "Base",
    icon: "/brand/base.svg",
    speed: "Speed",
    gasSymbol: "ETH",
    coingeckoId: "ethereum",
    fallbackUsdPrice: 2500,
    domainId: 6,
    chain: base,
    usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    explorerTxPrefix: "https://basescan.org/tx/",
  },
  arbitrum: {
    id: "arbitrum",
    name: "Arbitrum",
    shortName: "Arbitrum",
    icon: "/brand/arbitrum.svg",
    speed: "Speed",
    gasSymbol: "ETH",
    coingeckoId: "ethereum",
    fallbackUsdPrice: 2500,
    domainId: 3,
    chain: arbitrum,
    usdcAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    explorerTxPrefix: "https://arbiscan.io/tx/",
  },
  optimism: {
    id: "optimism",
    name: "Optimism",
    shortName: "Optimism",
    icon: "/brand/optimism.svg",
    speed: "Speed",
    gasSymbol: "ETH",
    coingeckoId: "ethereum",
    fallbackUsdPrice: 2500,
    domainId: 2,
    chain: optimism,
    usdcAddress: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
    explorerTxPrefix: "https://optimistic.etherscan.io/tx/",
  },
  avalanche: {
    id: "avalanche",
    name: "Avalanche",
    shortName: "Avalanche",
    icon: "/brand/avalanche.svg",
    speed: "Speed",
    gasSymbol: "AVAX",
    coingeckoId: "avalanche-2",
    fallbackUsdPrice: 20,
    domainId: 1,
    chain: avalanche,
    usdcAddress: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E",
    explorerTxPrefix: "https://snowtrace.io/tx/",
  },
  polygon: {
    id: "polygon",
    name: "Polygon",
    shortName: "Polygon",
    icon: "/brand/polygon.svg",
    speed: "Speed",
    gasSymbol: "POL",
    coingeckoId: "polygon-ecosystem-token",
    fallbackUsdPrice: 0.25,
    domainId: 7,
    chain: polygon,
    usdcAddress: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
    explorerTxPrefix: "https://polygonscan.com/tx/",
  },
  unichain: {
    id: "unichain",
    name: "Unichain",
    shortName: "Unichain",
    icon: "/brand/unichain.svg",
    speed: "Speed",
    gasSymbol: "ETH",
    coingeckoId: "ethereum",
    fallbackUsdPrice: 2500,
    domainId: 10,
    chain: unichain,
    usdcAddress: "0x078D782b760474a361dDA0AF3839290b0EF57AD6",
    explorerTxPrefix: "https://uniscan.xyz/tx/",
  },
  monad: {
    id: "monad",
    name: "Monad",
    shortName: "Monad",
    icon: "/brand/monad.svg",
    speed: "Speed",
    gasSymbol: "MON",
    coingeckoId: "monad",
    fallbackUsdPrice: 0.05,
    domainId: 15,
    chain: monad,
    usdcAddress: "0x754704Bc059F8C67012fEd69BC8A327a5aafb603",
    explorerTxPrefix: "https://monadexplorer.com/tx/",
  },
  solana: {
    id: "solana",
    name: "Solana",
    shortName: "Solana",
    icon: "/brand/solana.svg",
    speed: "Speed",
    gasSymbol: "SOL",
    coingeckoId: "solana",
    fallbackUsdPrice: 150,
    domainId: 5,
    isSolana: true,
    usdcAddress: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    explorerTxPrefix: "https://explorer.solana.com/tx/",
  },
};

export function cctpChainsForMode(input: unknown = "mainnet"): Record<CctpChainId, CctpChainConfig> {
  return parseNetworkMode(input) === "testnet" ? CCTP_TESTNET_CHAINS : CCTP_MAINNET_CHAINS;
}

export function cctpChainListForMode(input: unknown = "mainnet"): CctpChainConfig[] {
  return Object.values(cctpChainsForMode(input));
}

/** Testnet list kept for legacy display callers; server money paths must pass an explicit mode. */
export const CCTP_CHAIN_LIST: CctpChainConfig[] = Object.values(CCTP_TESTNET_CHAINS);

export function explorerTxUrl(chainId: CctpChainId, txHash: string, inputMode: unknown = "mainnet"): string {
  const cfg = cctpChainsForMode(inputMode)[chainId];
  return `${cfg.explorerTxPrefix}${txHash}${cfg.explorerTxSuffix ?? ""}`;
}
