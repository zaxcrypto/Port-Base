import { isAddress, type Address } from "viem";
import { mainnetTreasuryAddress } from "./treasury";
import type { CctpChainId } from "./cctp";

export type FazerNetworkEnv = "testnet" | "mainnet";

/** Canonical Circle CCTP V2, Gateway, and USDC addresses separated cleanly by network environment. */
export const NETWORK_PROTOCOL_CONSTANTS = {
  testnet: {
    cctpTokenMessengerV2: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA" as Address,
    cctpMessageTransmitterV2: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275" as Address,
    irisBaseUrl: "https://iris-api-sandbox.circle.com",
    gatewayApiBaseUrl: "https://gateway-api-testnet.circle.com/v1",
    gatewayWallet: "0x0077777d7EBA4688BDeF3E311b846F25870A19B9" as Address,
    gatewayMinter: "0x0022222ABE238Cc2C7Bb1f21003F0a260052475B" as Address,
    solanaGatewayMinterProgram: "GATEmKK2ECL1brEngQZWCgMWPbvrEYqsV6u29dAaHavr",
    solanaUsdcMint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    usdcByChain: {
      arc: "0x3600000000000000000000000000000000000000",
      base: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      arbitrum: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
      optimism: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7",
      avalanche: "0x5425890298aed601595a70AB815c96711a31Bc65",
      polygon: "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582",
      unichain: "0x31d0220469e10c4E71834a79b1f276d740d3768F",
      monad: "0x534b2f3A21130d7a60830c2Df862319e593943A3",
      solana: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    } satisfies Record<CctpChainId, string>,
  },
  mainnet: {
    cctpTokenMessengerV2: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d" as Address,
    cctpMessageTransmitterV2: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64" as Address,
    irisBaseUrl: "https://iris-api.circle.com",
    gatewayApiBaseUrl: "https://gateway-api.circle.com/v1",
    gatewayWallet: "0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE" as Address,
    gatewayMinter: "0x2222222d7164433c4C09B0b0D809a9b52C04C205" as Address,
    solanaGatewayMinterProgram: "GATEm5SoBJiSw1v2Pz1iPBgUYkXzCUJ27XSXhDfSyzVZ",
    solanaUsdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    usdcByChain: {
      arc: "0x3600000000000000000000000000000000000000",
      base: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      arbitrum: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      optimism: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
      avalanche: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E",
      polygon: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
      unichain: "0x078D782b760474a361dDA0AF3839290b0EF57AD6",
      monad: "0x754704Bc059F8C67012fEd69BC8A327a5aafb603",
      solana: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    } satisfies Record<CctpChainId, string>,
  },
} as const;

/**
 * Resolves the active Fazer network environment (`FAZER_NETWORK`), failing closed if an unknown value
 * or mixed `GATEWAY_ENV` is configured, or if `mainnet` is enabled before mainnet routers & isolated
 * treasuries are configured.
 */
export function resolveFazerNetwork(env: Record<string, string | undefined> = process.env): FazerNetworkEnv {
  const raw = (env.FAZER_NETWORK ?? "testnet").trim().toLowerCase();
  if (raw !== "testnet" && raw !== "mainnet") {
    throw new Error(`Invalid FAZER_NETWORK="${raw}" (expected "testnet" or "mainnet")`);
  }
  const gwRaw = env.GATEWAY_ENV?.trim().toLowerCase();
  if (gwRaw && gwRaw !== raw) {
    throw new Error(`Environment mismatch: FAZER_NETWORK="${raw}" does not match GATEWAY_ENV="${gwRaw}"`);
  }
  if (raw === "mainnet") {
    if (env.FAZER_ALLOW_MAINNET !== "true") {
      throw new Error("Mainnet execution is locked until FAZER_ALLOW_MAINNET=true and mainnet routers are verified");
    }
    // Resolves TREASURY_ADDRESS (or the legacy FAZER_GAS_TREASURY / FAZER_TREASURY_EVM_ADDRESS
    // aliases) and fails closed on missing, invalid, or conflicting values.
    const evmTreasury = mainnetTreasuryAddress(env);
    const solTreasury = env.FAZER_TREASURY_SOLANA_ADDRESS?.trim();
    if (!evmTreasury || !isAddress(evmTreasury)) {
      throw new Error("Mainnet requires an explicit TREASURY_ADDRESS (or FAZER_TREASURY_EVM_ADDRESS) isolated from hot relayers");
    }
    if (!solTreasury) {
      throw new Error("Mainnet requires an explicit FAZER_TREASURY_SOLANA_ADDRESS isolated from hot relayers");
    }
  }
  return raw;
}

/**
 * Resolves the protocol fee & gas-recovery treasury address with strict hot-key isolation on mainnet:
 * - On `testnet`: uses explicit treasury setting/env first, falling back to the relayer wallet.
 * - On `mainnet`: NEVER falls back to the hot relayer wallet, and refuses if treasury == hot relayer!
 */
export function resolveIsolatedTreasuryAddress(params: {
  isSolana: boolean;
  configuredTreasury?: string | null;
  envTreasury?: string | null;
  hotRelayerAddress?: string | null;
  env?: Record<string, string | undefined>;
}): string | null {
  const network = resolveFazerNetwork(params.env);
  const explicit = params.configuredTreasury?.trim() || params.envTreasury?.trim() || null;

  if (network === "mainnet") {
    if (!explicit) return null;
    if (
      params.hotRelayerAddress &&
      explicit.toLowerCase() === params.hotRelayerAddress.toLowerCase()
    ) {
      throw new Error("Mainnet treasury address must be isolated from the hot relayer signing wallet");
    }
    return explicit;
  }

  return explicit || params.hotRelayerAddress?.trim() || null;
}
