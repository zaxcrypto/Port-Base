import { Keypair } from "@solana/web3.js";
import { afterEach, describe, expect, it } from "vitest";
import { resolveSolanaGatewayTreasuryAddress } from "./gateway";

const savedEnv = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

describe("resolveSolanaGatewayTreasuryAddress", () => {
  it("prefers valid SOLANA_TREASURY_ADDRESS over relayer key", () => {
    const treasury = Keypair.generate();
    const relayer = Keypair.generate();
    process.env.SOLANA_TREASURY_ADDRESS = treasury.publicKey.toBase58();
    process.env.SOLANA_BRIDGE_RELAYER_PRIVATE_KEY = JSON.stringify(Array.from(relayer.secretKey));

    expect(resolveSolanaGatewayTreasuryAddress("testnet")).toBe(treasury.publicKey.toBase58());
  });

  it("falls back to SOLANA_BRIDGE_RELAYER_PRIVATE_KEY pubkey when SOLANA_TREASURY_ADDRESS is unset or malformed", () => {
    const relayer = Keypair.generate();
    process.env.SOLANA_TREASURY_ADDRESS = "not-a-valid-solana-pubkey";
    process.env.SOLANA_BRIDGE_RELAYER_PRIVATE_KEY = JSON.stringify(Array.from(relayer.secretKey));

    expect(resolveSolanaGatewayTreasuryAddress("testnet")).toBe(relayer.publicKey.toBase58());
  });

  it("returns null when neither treasury nor relayer key is configured for the mode", () => {
    delete process.env.SOLANA_TREASURY_ADDRESS;
    delete process.env.SOLANA_BRIDGE_RELAYER_MAINNET_PRIVATE_KEY;
    delete process.env.SOLANA_BRIDGE_RELAYER_LIVE_PRIVATE_KEY;

    expect(resolveSolanaGatewayTreasuryAddress("mainnet")).toBeNull();
  });
});
