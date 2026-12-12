import { describe, expect, it } from "vitest";
import {
  NETWORK_PROTOCOL_CONSTANTS,
  resolveFazerNetwork,
  resolveIsolatedTreasuryAddress,
} from "./networks";

describe("networks & treasury isolation", () => {
  it("defaults cleanly to testnet and refuses mismatched GATEWAY_ENV", () => {
    expect(resolveFazerNetwork({})).toBe("testnet");
    expect(() => resolveFazerNetwork({ FAZER_NETWORK: "testnet", GATEWAY_ENV: "mainnet" })).toThrow(
      /Environment mismatch/,
    );
  });

  it("fails closed on mainnet unless FAZER_ALLOW_MAINNET and isolated treasuries are set", () => {
    expect(() => resolveFazerNetwork({ FAZER_NETWORK: "mainnet" })).toThrow(/Mainnet execution is locked/);
    expect(() =>
      resolveFazerNetwork({
        FAZER_NETWORK: "mainnet",
        FAZER_ALLOW_MAINNET: "true",
      }),
    ).toThrow(/TREASURY_ADDRESS|Mainnet fees are not configured/);
  });

  it("blocks hot-relayer commingling on mainnet while allowing fallback on testnet", () => {
    const hot = "0xe2ED006Dbb1726e0f577733F65d30a94D34bDD77";
    const cold = "0x1111111111111111111111111111111111111111";

    expect(
      resolveIsolatedTreasuryAddress({
        isSolana: false,
        hotRelayerAddress: hot,
        env: { FAZER_NETWORK: "testnet" },
      }),
    ).toBe(hot);

    const mainnetEnv = {
      FAZER_NETWORK: "mainnet",
      FAZER_ALLOW_MAINNET: "true",
      FAZER_TREASURY_EVM_ADDRESS: cold,
      FAZER_TREASURY_SOLANA_ADDRESS: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
    };

    expect(() =>
      resolveIsolatedTreasuryAddress({
        isSolana: false,
        configuredTreasury: hot,
        hotRelayerAddress: hot,
        env: mainnetEnv,
      }),
    ).toThrow(/isolated from the hot relayer/);

    expect(
      resolveIsolatedTreasuryAddress({
        isSolana: false,
        envTreasury: cold,
        hotRelayerAddress: hot,
        env: mainnetEnv,
      }),
    ).toBe(cold);
  });

  it("keeps distinct canonical TokenMessengerV2 and USDC addresses between testnet and mainnet", () => {
    expect(NETWORK_PROTOCOL_CONSTANTS.testnet.cctpTokenMessengerV2).not.toBe(
      NETWORK_PROTOCOL_CONSTANTS.mainnet.cctpTokenMessengerV2,
    );
    expect(NETWORK_PROTOCOL_CONSTANTS.testnet.usdcByChain.monad).toBe(
      "0x534b2f3A21130d7a60830c2Df862319e593943A3",
    );
    expect(NETWORK_PROTOCOL_CONSTANTS.mainnet.usdcByChain.monad).toBe(
      "0x754704Bc059F8C67012fEd69BC8A327a5aafb603",
    );
  });
});
