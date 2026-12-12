import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BASE_MAINNET_USDC_ADDRESS,
  chainForMode,
  circleBlockchainForMode,
  primaryChainIdForMode,
  USDC_ADDRESS,
  usdcAddressForMode,
} from "./chain";
import { walletSchema } from "./api/contract";
import { getEscrowEnvironmentConfig, isWalletEnvironmentConfigured, relayerWalletIdForMode } from "./env";
import { addressUrl, txUrl } from "./explorer";
import { signActionQuoteToken, verifyActionQuoteToken } from "./gas-oracle";
import { resolveWalletLiveTotal } from "./wallet-display-state";
import { baseMainnetRpcEndpoints } from "./chain";

describe("Base mainnet chain wiring", () => {
  it("resolves Base for mainnet and Arc testnet for testnet", () => {
    expect(chainForMode("mainnet").id).toBe(8453);
    expect(chainForMode("testnet").id).toBe(5042002);
    expect(circleBlockchainForMode("mainnet")).toBe("BASE");
    expect(circleBlockchainForMode("testnet")).toBe("ARC-TESTNET");
    expect(primaryChainIdForMode("mainnet")).toBe("base");
    expect(primaryChainIdForMode("testnet")).toBe("arc");
  });

  it("resolves the Base mainnet USDC contract on mainnet only", () => {
    expect(usdcAddressForMode("mainnet")).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(usdcAddressForMode("mainnet")).toBe(BASE_MAINNET_USDC_ADDRESS);
    expect(usdcAddressForMode("testnet")).toBe(USDC_ADDRESS);
  });

  it("walletResponse accepts BASE and BASE-SEPOLIA blockchains", () => {
    const addr = `0x${"ab".repeat(20)}`;
    expect(walletSchema.parse({ address: addr, blockchain: "BASE", balance: "1.5" }).blockchain).toBe("BASE");
    expect(walletSchema.parse({ address: addr, blockchain: "BASE-SEPOLIA", balance: "0" }).blockchain).toBe("BASE-SEPOLIA");
    expect(walletSchema.parse({ address: addr, blockchain: "ARC", balance: "0" }).blockchain).toBe("ARC");
  });
});

describe("escrow env legacy fallback gate", () => {
  it("mainnet refuses unprefixed legacy ESCROW_ADDRESS when CIRCLE_API_KEY is unset", () => {
    const env = {
      CIRCLE_LIVE_API_KEY: "LIVE_API_KEY:1",
      ESCROW_ADDRESS: `0x${"ab".repeat(20)}`,
      CLAIM_SIGNER_PRIVATE_KEY: `0x${"cd".repeat(32)}`,
      ESCROW_DEPLOY_BLOCK: "7",
    };
    expect(() => getEscrowEnvironmentConfig("mainnet", env)).toThrow(/ESCROW_LIVE_ADDRESS/);
  });

  it("mainnet still honors legacy ESCROW_ADDRESS when CIRCLE_API_KEY is a live key", () => {
    const addr = `0x${"ab".repeat(20)}`;
    const env = {
      CIRCLE_API_KEY: "LIVE_API_KEY:1",
      ESCROW_ADDRESS: addr,
      CLAIM_SIGNER_PRIVATE_KEY: `0x${"cd".repeat(32)}`,
      ESCROW_DEPLOY_BLOCK: "7",
    };
    expect(getEscrowEnvironmentConfig("mainnet", env).address).toBe(addr);
  });
});

describe("expired quote tokens expose the quoted fee", () => {
  const secret = "test-quote-secret-32-characters-minimum!!";

  it("returns quotedFeeUnits on a valid-but-expired token", () => {
    const now = 1_750_000_000_000;
    const token = signActionQuoteToken(
      {
        userId: "usr_1",
        networkMode: "testnet",
        action: "send",
        sourceChain: "arc",
        destChain: "arc",
        inputAmountUnits: "5000000",
        walletDebitUnits: "5000000",
        recipientReceiveUnits: "4998000",
        fazerTotalFeeUnits: "2000",
        sourceGasFeeUnits: "2000",
        destGasFeeUnits: "0",
        platformFeeUnits: "0",
        feeMode: "deducted_from_amount",
      },
      { secret, now, ttlMs: 1_000 },
    );
    const expired = verifyActionQuoteToken(
      token,
      {
        userId: "usr_1",
        networkMode: "testnet",
        action: "send",
        sourceChain: "arc",
        destChain: "arc",
        inputAmountUnits: 5_000_000n,
      },
      { secret, now: now + 60_000 },
    );
    expect(expired.ok).toBe(false);
    if (!expired.ok) {
      expect(expired.code).toBe("QUOTE_EXPIRED");
      expect(expired.quotedFeeUnits).toBe(2_000n);
    }
  });
});

describe("Phase 2 mainnet toggle reconciliation", () => {
  it("relayerWalletIdForMode fails closed on mainnet when CIRCLE_API_KEY is unset", () => {
    const env = {
      CIRCLE_LIVE_API_KEY: "LIVE_API_KEY:1",
      RELAYER_WALLET_ID: "legacy-testnet-wallet-id",
    };
    expect(() => relayerWalletIdForMode("mainnet", env)).toThrow(/RELAYER_LIVE_WALLET_ID/);
  });

  it("relayerWalletIdForMode still honors the legacy id when CIRCLE_API_KEY is live", () => {
    const env = {
      CIRCLE_API_KEY: "LIVE_API_KEY:1",
      RELAYER_WALLET_ID: "legacy-live-wallet-id",
    };
    expect(relayerWalletIdForMode("mainnet", env)).toBe("legacy-live-wallet-id");
  });

  it("baseMainnetRpcEndpoints falls through empty env strings to BASE_PAID_RPC_URL then BASE_RPC_URL", () => {
    const paid = baseMainnetRpcEndpoints({
      env: { BASE_MAINNET_RPC_URL: "", BASE_PAID_RPC_URL: "https://paid.example/rpc" },
    });
    expect(paid[0]?.url).toBe("https://paid.example/rpc");
    const legacy = baseMainnetRpcEndpoints({
      env: { BASE_MAINNET_RPC_URL: "  ", BASE_PAID_RPC_URL: "", BASE_RPC_URL: "https://legacy.example/rpc" },
    });
    expect(legacy[0]?.url).toBe("https://legacy.example/rpc");
  });

  it("addressUrl and txUrl resolve basescan.org on mainnet and testnet.arcscan.app on testnet", () => {
    const addr = `0x${"ab".repeat(20)}`;
    const hash = `0x${"ab".repeat(32)}`;
    expect(addressUrl(addr, "mainnet")).toBe(`https://basescan.org/address/${addr}`);
    expect(txUrl(hash, undefined, "mainnet")).toBe(`https://basescan.org/tx/${hash}`);
    expect(txUrl(hash, "base", "mainnet")).toBe(`https://basescan.org/tx/${hash}`);
    expect(addressUrl(addr, "testnet")).toBe(`https://testnet.arcscan.app/address/${addr}`);
    expect(txUrl(hash, undefined, "testnet")).toBe(`https://testnet.arcscan.app/tx/${hash}`);
  });

  it("resolveWalletLiveTotal does not double-count the mainnet Base row", () => {
    const total = resolveWalletLiveTotal({
      remoteStatus: "ready",
      walletBalance: 100,
      multiChainBalances: { base: { usdc: 100 }, ethereum: { usdc: 5 } },
      primaryChainId: "base",
    });
    expect(total).toBe(105);
    const arcTotal = resolveWalletLiveTotal({
      remoteStatus: "ready",
      walletBalance: 100,
      multiChainBalances: { arc: { usdc: 100 }, base: { usdc: 5 } },
      primaryChainId: "arc",
    });
    expect(arcTotal).toBe(105);
  });

  it("telegram awaiting_address defaults the chain to the payment's own network mode", () => {
    const bot = readFileSync(join(__dirname, "telegram-bot.ts"), "utf8");
    expect(bot).toContain("session.payload.chain ?? primaryChainIdForMode(payment.networkMode)");
  });
});

describe("dual-rail wallet environment", () => {
  it("mainnet is configured by CDP keys alone, never CIRCLE_LIVE_*", () => {
    const cdpEnv = {
      CDP_API_KEY_ID: "k".repeat(8),
      CDP_API_KEY_SECRET: "s".repeat(16),
      CDP_WALLET_SECRET: "w".repeat(16),
    };
    expect(isWalletEnvironmentConfigured("mainnet", cdpEnv)).toBe(true);
    expect(isWalletEnvironmentConfigured("mainnet", {})).toBe(false);
    expect(
      isWalletEnvironmentConfigured("mainnet", {
        CIRCLE_LIVE_API_KEY: "LIVE_API_KEY:1",
        CIRCLE_LIVE_ENTITY_SECRET: "e",
        CIRCLE_LIVE_WALLET_SET_ID: "w",
      }),
    ).toBe(false);
  });

  it("testnet still requires Circle testnet keys", () => {
    expect(isWalletEnvironmentConfigured("testnet", {})).toBe(false);
    expect(
      isWalletEnvironmentConfigured("testnet", {
        CIRCLE_TEST_API_KEY: "TEST_API_KEY:1",
        CIRCLE_TEST_ENTITY_SECRET: "e".repeat(16),
        CIRCLE_TEST_WALLET_SET_ID: "w",
      }),
    ).toBe(true);
  });

  it("Telegram bot fails closed on mainnet", () => {
    const bot = readFileSync(join(__dirname, "telegram-bot.ts"), "utf8");
    expect(bot).toContain("TELEGRAM_MAINNET_DISABLED_MSG");
    expect(bot).toContain('parseNetworkMode(userSettings.selectedNetworkMode) === "mainnet"');
    // The Mini App claim route must NOT hard-block mainnet: the row's own network mode drives the
    // claim (signer, escrow env, wallet rail), exactly like the bot's DM flow.
    const route = readFileSync(join(__dirname, "..", "app", "api", "claim", "telegram", "route.ts"), "utf8");
    expect(route).not.toContain("Telegram bot claims are disabled on Mainnet");
    expect(route).toContain("parseNetworkMode(row.networkMode)");
  });
});

describe("Phase A/B route hardening, source assertions", () => {
  const src = (rel: string) => readFileSync(join(__dirname, rel), "utf8");

  it("claims sign with the payment row's own chain id", () => {
    expect(src("claims.ts")).toContain("signClaim(deps.signer, escrow, message, chainForMode(row.networkMode).id)");
  });

  it("GET and POST /api/claim/linked enforce requireAppLockReadAccess", () => {
    const route = src(join("..", "app", "api", "claim", "linked", "route.ts"));
    const occurrences = route.split("await requireAppLockReadAccess(db(), request, user.id)").length - 1;
    expect(occurrences).toBe(2);
  });

  it("/api/chat/stream and /api/bridge/stream close on wallet lock events", () => {
    expect(src(join("..", "app", "api", "chat", "stream", "route.ts"))).toContain("subscribeWalletLockEvents(user.id");
    expect(src(join("..", "app", "api", "bridge", "stream", "route.ts"))).toContain("subscribeWalletLockEvents(user.id");
  });

  it("/api/gateway/balance ignores ?depositor= and never flashes a silent zero", () => {
    const route = src(join("..", "app", "api", "gateway", "balance", "route.ts"));
    expect(route).not.toContain('searchParams.get("depositor")');
    expect(route).toContain('apiError(503, "SERVICE_UNAVAILABLE"');
    expect(route).toContain("const depositor = wallet.address");
  });

  it("send/fazer and send/crypto reject expired quotes whose live fee increased", () => {
    for (const file of [
      join("..", "app", "api", "send", "fazer", "route.ts"),
      join("..", "app", "api", "send", "crypto", "route.ts"),
    ]) {
      const route = src(file);
      expect(route).toContain('verified.code === "QUOTE_EXPIRED"');
      expect(route).toContain("> expiredQuoteFeeUnits");
      expect(route).toContain('"QUOTE_EXPIRED"');
    }
  });

  it("public wallet reads are mode-scoped", () => {
    const pw = src("public-wallet.ts");
    expect(pw).toContain("eq(wallets.networkMode, mode)");
    expect(pw).toContain("eq(chainWallets.networkMode, mode)");
    expect(pw).toContain("cctpChainListForMode(mode)");
  });
});
