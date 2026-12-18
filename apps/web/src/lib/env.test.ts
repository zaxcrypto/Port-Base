import { describe, expect, it } from "vitest";
import {
  chainEnv,
  circleEnv,
  claimLinkSecret,
  claimPolicy,
  escrowDeployBlock,
  escrowEnv,
  getCircleEnvironmentConfig,
  getEscrowEnvironmentConfig,
  isCircleEnvironmentConfigured,
  isEscrowEnvironmentConfigured,
  relayerWalletId,
  relayerWalletIdForMode,
} from "./env";

describe("env groups", () => {
  it("reads Circle settings without needing the escrow ones", () => {
    const env = { CIRCLE_API_KEY: "k", CIRCLE_ENTITY_SECRET: "s", CIRCLE_WALLET_SET_ID: "w" };
    expect(circleEnv(env)).toEqual(env);
    for (const key of Object.keys(env)) expect(() => circleEnv({ ...env, [key]: "" }), key).toThrow();
  });

  it("reads the escrow settings and rejects malformed values", () => {
    const env = { ESCROW_ADDRESS: `0x${"ab".repeat(20)}`, CLAIM_SIGNER_PRIVATE_KEY: `0x${"cd".repeat(32)}` };
    expect(escrowEnv(env)).toEqual(env);
    expect(() => escrowEnv({ ...env, ESCROW_ADDRESS: "0x12" })).toThrow();
    expect(() => escrowEnv({ ...env, CLAIM_SIGNER_PRIVATE_KEY: "nope" })).toThrow();
  });

  it("makes the RPC override optional", () => {
    expect(chainEnv({})).toEqual({});
    expect(chainEnv({ ARC_RPC_URL: "https://rpc.example" })).toEqual({ ARC_RPC_URL: "https://rpc.example" });
    expect(() => chainEnv({ ARC_RPC_URL: "not a url" })).toThrow();
  });

  it("reads the claim-link secret on its own, so showing payments never needs the signer key", () => {
    expect(claimLinkSecret({ CLAIM_LINK_SECRET: "a-claim-link-secret-of-at-least-32-chars" })).toBe("a-claim-link-secret-of-at-least-32-chars");
    expect(() => claimLinkSecret({ CLAIM_LINK_SECRET: "short" })).toThrow();
    expect(() => claimLinkSecret({})).toThrow();
  });

  it("requires the relayer's Circle wallet ID", () => {
    expect(relayerWalletId({ RELAYER_WALLET_ID: "w-1" })).toBe("w-1");
    expect(() => relayerWalletId({})).toThrow(/RELAYER_WALLET_ID/);
  });

  it("reads the escrow's deployment block for the indexer", () => {
    expect(escrowDeployBlock({ ESCROW_DEPLOY_BLOCK: "12345" })).toBe(12345n);
    expect(() => escrowDeployBlock({ ESCROW_DEPLOY_BLOCK: "-1" })).toThrow();
    expect(() => escrowDeployBlock({ ESCROW_DEPLOY_BLOCK: "1.5" })).toThrow();
    expect(() => escrowDeployBlock({})).toThrow(/ESCROW_DEPLOY_BLOCK/);
  });

  it("reads the claim abuse policy, defaulting to 7 days and 10 claims a day", () => {
    expect(claimPolicy({})).toEqual({ minAccountAgeDays: 7, maxClaimsPerDay: 10 });
    expect(claimPolicy({ CLAIM_MIN_X_ACCOUNT_AGE_DAYS: "0", CLAIM_MAX_PER_DAY: "3" })).toEqual({ minAccountAgeDays: 0, maxClaimsPerDay: 3 });
    expect(() => claimPolicy({ CLAIM_MAX_PER_DAY: "0" })).toThrow();
    expect(() => claimPolicy({ CLAIM_MIN_X_ACCOUNT_AGE_DAYS: "-1" })).toThrow();
  });

  it("uses api.circle.com for W3S testnet and isolates legacy credentials by key prefix", () => {
    expect(
      getCircleEnvironmentConfig("testnet", {
        CIRCLE_TEST_API_KEY: "TEST_API_KEY:1",
        CIRCLE_TEST_ENTITY_SECRET: "secret",
        CIRCLE_TEST_WALLET_SET_ID: "ws-1",
      }),
    ).toEqual({
      mode: "testnet",
      apiKey: "TEST_API_KEY:1",
      entitySecret: "secret",
      walletSetId: "ws-1",
      apiBaseUrl: "https://api.circle.com",
    });

    const legacyTestEnv = {
      CIRCLE_API_KEY: "TEST_API_KEY:legacy",
      CIRCLE_ENTITY_SECRET: "test-secret",
      CIRCLE_WALLET_SET_ID: "test-ws",
    };
    expect(getCircleEnvironmentConfig("testnet", legacyTestEnv)).toEqual({
      mode: "testnet",
      apiKey: "TEST_API_KEY:legacy",
      entitySecret: "test-secret",
      walletSetId: "test-ws",
      apiBaseUrl: "https://api.circle.com",
    });
    expect(() => getCircleEnvironmentConfig("mainnet", legacyTestEnv)).toThrow(
      /Circle mainnet configuration missing CIRCLE_LIVE_API_KEY, CIRCLE_LIVE_ENTITY_SECRET, CIRCLE_LIVE_WALLET_SET_ID/,
    );
    expect(() =>
      getCircleEnvironmentConfig("mainnet", {
        ...legacyTestEnv,
        CIRCLE_LIVE_API_KEY: "LIVE_API_KEY:1",
      }),
    ).toThrow(/Circle mainnet configuration missing CIRCLE_LIVE_ENTITY_SECRET, CIRCLE_LIVE_WALLET_SET_ID/);

    const legacyLiveEnv = {
      CIRCLE_API_KEY: "LIVE_API_KEY:legacy",
      CIRCLE_ENTITY_SECRET: "live-secret",
      CIRCLE_WALLET_SET_ID: "live-ws",
    };
    expect(getCircleEnvironmentConfig("mainnet", legacyLiveEnv)).toEqual({
      mode: "mainnet",
      apiKey: "LIVE_API_KEY:legacy",
      entitySecret: "live-secret",
      walletSetId: "live-ws",
      apiBaseUrl: "https://api.circle.com",
    });
    expect(() => getCircleEnvironmentConfig("testnet", legacyLiveEnv)).toThrow(
      /Circle testnet configuration missing CIRCLE_TEST_API_KEY, CIRCLE_TEST_ENTITY_SECRET, CIRCLE_TEST_WALLET_SET_ID/,
    );

    expect(() =>
      getCircleEnvironmentConfig("testnet", {
        CIRCLE_TEST_API_KEY: "LIVE_API_KEY:wrong",
        CIRCLE_TEST_ENTITY_SECRET: "s",
        CIRCLE_TEST_WALLET_SET_ID: "w",
      }),
    ).toThrow(/rejected LIVE_API_KEY/);
    expect(() =>
      getCircleEnvironmentConfig("mainnet", {
        CIRCLE_LIVE_API_KEY: "TEST_API_KEY:wrong",
        CIRCLE_LIVE_ENTITY_SECRET: "s",
        CIRCLE_LIVE_WALLET_SET_ID: "w",
      }),
    ).toThrow(/rejected TEST_API_KEY/);
  });

  it("isolates legacy escrow and relayer fallbacks by CIRCLE_API_KEY prefix", () => {
    const addr = `0x${"ab".repeat(20)}`;
    const signer = `0x${"cd".repeat(32)}`;
    const testEnv = {
      CIRCLE_API_KEY: "TEST_API_KEY:1",
      ESCROW_ADDRESS: addr,
      CLAIM_SIGNER_PRIVATE_KEY: signer,
      ESCROW_DEPLOY_BLOCK: "42",
      RELAYER_WALLET_ID: "relayer-test",
    };

    expect(getEscrowEnvironmentConfig("testnet", testEnv)).toEqual({
      mode: "testnet",
      address: addr,
      previousAddress: undefined,
      claimSignerPrivateKey: signer,
      deployBlock: 42n,
    });
    expect(relayerWalletIdForMode("testnet", testEnv)).toBe("relayer-test");
    expect(() => getEscrowEnvironmentConfig("mainnet", testEnv)).toThrow(/ESCROW_LIVE_ADDRESS/);
    expect(() => relayerWalletIdForMode("mainnet", testEnv)).toThrow(/RELAYER_LIVE_WALLET_ID/);

    const liveEnv = {
      CIRCLE_API_KEY: "LIVE_API_KEY:1",
      ESCROW_ADDRESS: addr,
      CLAIM_SIGNER_PRIVATE_KEY: signer,
      ESCROW_DEPLOY_BLOCK: "99",
      RELAYER_WALLET_ID: "relayer-live",
    };
    expect(getEscrowEnvironmentConfig("mainnet", liveEnv).deployBlock).toBe(99n);
    expect(relayerWalletIdForMode("mainnet", liveEnv)).toBe("relayer-live");
    expect(() => getEscrowEnvironmentConfig("testnet", liveEnv)).toThrow(/ESCROW_TESTNET_ADDRESS/);
    expect(() => relayerWalletIdForMode("testnet", liveEnv)).toThrow(/RELAYER_TESTNET_WALLET_ID/);
  });

  it("routes mainnet deposits to the multi-asset escrow only when both V2 vars are set", () => {
    const legacy = `0x${"ab".repeat(20)}`;
    const v2 = `0x${"ef".repeat(20)}`;
    const signer = `0x${"cd".repeat(32)}`;
    const base = {
      CIRCLE_API_KEY: "LIVE_API_KEY:1",
      ESCROW_LIVE_ADDRESS: legacy,
      ESCROW_LIVE_DEPLOY_BLOCK: "99",
      ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY: signer,
      RELAYER_LIVE_WALLET_ID: "relayer-live",
    };

    // Unset: identical legacy-only behaviour.
    expect(getEscrowEnvironmentConfig("mainnet", base)).toEqual({
      mode: "mainnet",
      address: legacy,
      previousAddress: undefined,
      claimSignerPrivateKey: signer,
      deployBlock: 99n,
      legacyDeployBlock: undefined,
    });

    // Only one var set: still legacy-only.
    expect(getEscrowEnvironmentConfig("mainnet", { ...base, ESCROW_V2_LIVE_ADDRESS: v2 }).address).toBe(legacy);
    expect(getEscrowEnvironmentConfig("mainnet", { ...base, ESCROW_V2_LIVE_DEPLOY_BLOCK: "123" }).address).toBe(legacy);

    // Both set: V2 becomes current, the legacy escrow becomes the previous one with its own block.
    expect(getEscrowEnvironmentConfig("mainnet", { ...base, ESCROW_V2_LIVE_ADDRESS: v2, ESCROW_V2_LIVE_DEPLOY_BLOCK: "123" })).toEqual({
      mode: "mainnet",
      address: v2,
      previousAddress: legacy,
      claimSignerPrivateKey: signer,
      deployBlock: 123n,
      legacyDeployBlock: 99n,
    });
  });

  it("ignores the V2 vars on testnet", () => {
    const legacy = `0x${"ab".repeat(20)}`;
    const v2 = `0x${"ef".repeat(20)}`;
    const signer = `0x${"cd".repeat(32)}`;
    const env = {
      CIRCLE_API_KEY: "TEST_API_KEY:1",
      ESCROW_ADDRESS: legacy,
      CLAIM_SIGNER_PRIVATE_KEY: signer,
      ESCROW_DEPLOY_BLOCK: "42",
      RELAYER_WALLET_ID: "relayer-test",
      ESCROW_V2_LIVE_ADDRESS: v2,
      ESCROW_V2_LIVE_DEPLOY_BLOCK: "123",
    };
    const cfg = getEscrowEnvironmentConfig("testnet", env);
    expect(cfg.address).toBe(legacy);
    expect(cfg.previousAddress).toBeUndefined();
    expect(cfg.deployBlock).toBe(42n);
  });

  it("honors ESCROW_V2_TESTNET_* symmetrically on testnet", () => {
    const legacy = `0x${"ab".repeat(20)}`;
    const v2 = `0x${"ef".repeat(20)}`;
    const signer = `0x${"cd".repeat(32)}`;
    const base = {
      CIRCLE_API_KEY: "TEST_API_KEY:1",
      ESCROW_ADDRESS: legacy,
      CLAIM_SIGNER_PRIVATE_KEY: signer,
      ESCROW_DEPLOY_BLOCK: "42",
      RELAYER_WALLET_ID: "relayer-test",
    };

    // Only one var set: still legacy-only.
    expect(getEscrowEnvironmentConfig("testnet", { ...base, ESCROW_V2_TESTNET_ADDRESS: v2 }).address).toBe(legacy);
    expect(getEscrowEnvironmentConfig("testnet", { ...base, ESCROW_V2_TESTNET_DEPLOY_BLOCK: "7" }).address).toBe(legacy);

    // Both set: V2 becomes current, the legacy escrow becomes the previous one.
    expect(getEscrowEnvironmentConfig("testnet", { ...base, ESCROW_V2_TESTNET_ADDRESS: v2, ESCROW_V2_TESTNET_DEPLOY_BLOCK: "7" })).toEqual({
      mode: "testnet",
      address: v2,
      previousAddress: legacy,
      claimSignerPrivateKey: signer,
      deployBlock: 7n,
      legacyDeployBlock: 42n,
    });
  });
});

describe("environment configured probes", () => {
  it("reports Circle mainnet false when unset and testnet true when set", () => {
    expect(isCircleEnvironmentConfigured("mainnet", {})).toBe(false);
    expect(isCircleEnvironmentConfigured("testnet", {
      CIRCLE_TEST_API_KEY: "TEST_API_KEY:test",
      CIRCLE_TEST_ENTITY_SECRET: "secret",
      CIRCLE_TEST_WALLET_SET_ID: "wallet-set",
    })).toBe(true);
  });

  it("reports escrow mainnet false when unset and testnet true when set", () => {
    expect(isEscrowEnvironmentConfigured("mainnet", {})).toBe(false);
    expect(isEscrowEnvironmentConfigured("testnet", {
      ESCROW_TESTNET_ADDRESS: `0x${"ab".repeat(20)}`,
      ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY: `0x${"cd".repeat(32)}`,
      ESCROW_TESTNET_DEPLOY_BLOCK: "1",
    })).toBe(true);
  });
});
