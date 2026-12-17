import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Payment } from "@/lib/api/contract";
import { describePayment } from "@/lib/payment-labels";

const SRC = join(__dirname, "..");
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8");

/**
 * Pins the Fazer On Base -> Fazerpay mainnet reconciliation: every flow that runs while
 * networkMode === "mainnet" settles on Base with Base assets, and none of it leaks Arc labels,
 * Arc chain ids, or testnet demo data, while the testnet rail keeps its Arc behavior.
 */
describe("base mainnet send", () => {
  const quote = read("app", "api", "send", "quote", "route.ts");
  const assetSend = read("lib", "base-asset-send.ts");
  const wizard = read("app", "(app)", "send", "send-wizard.tsx");

  it("quotes ETH and live B20 stocks on mainnet only, from the Base portfolio", () => {
    expect(quote).toContain('networkMode !== "mainnet"');
    expect(quote).toContain("readBaseEthBalance");
    expect(quote).toContain("readBaseCatalogStockBalances");
    // Catalog entries always carry their live contract; anything unresolvable (unknown
    // symbol, the contractless COINc placeholder) is a clean validation error, never a quote.
    expect(quote).toContain('apiError(400, "BAD_REQUEST", "Unsupported asset")');
    // Social quotes and the home wallet follow the mode's primary chain, never a hardcoded Arc.
    expect(quote).toContain("primaryChainIdForMode(networkMode)");
  });

  it("executes ETH and B20 sends from the CDP Smart Account with spend limits and gas pre-flight", () => {
    expect(assetSend).toContain('params.networkMode !== "mainnet"');
    expect(assetSend).toContain("authorizeAndReserveSpend");
    expect(assetSend).toContain("computeLiveGasPreflight");
    expect(assetSend).toContain("sendCdpSponsoredCalls");
    expect(assetSend).toContain("tokenSymbol: symbol");
    expect(assetSend).toContain("tokenDecimals: decimals");
    // Phase 2 locked routing: every live positive-supply B20 stock is catalog-resolved and
    // moves directly to raw 0x addresses exactly as to Fazer users, with issuer transfer
    // pauses enforced on the rail itself.
    expect(assetSend).toContain("catalogSeedShape(symbol)");
    expect(assetSend).toContain('apiError(409, "TRANSFER_PAUSED"');
    expect(assetSend).not.toContain("Tokenized stocks can only be sent to Fazer users");
    expect(read("app", "api", "send", "fazer", "route.ts")).toContain("executeBaseAssetSend");
    expect(read("app", "api", "send", "crypto", "route.ts")).toContain("executeBaseAssetSend");
  });

  it("shows the Base asset picker and a gas pre-flight gate on the mainnet wizard", () => {
    expect(wizard).toContain('step === "fazer-chain" && isMainnetSend && renderAssetSelector("amount")');
    expect(wizard).toContain('step === "crypto-chain" && isMainnetSend && renderAssetSelector("crypto-address")');
    expect(wizard).toContain("useGasPreflight(\"send\", selectedToken, amount, sendGasRequired");
    expect(wizard).toContain("CRYPTO_WALLET_TILE_LOGOS");
    expect(wizard).not.toContain("BASE_CRYPTO_LOGOS");
    expect(wizard).toContain('{ name: "Base", icon: "/brand/base.svg" }');
    expect(wizard.split("platformFeeBps: json.platformFeeBps ?? sendQuote?.platformFeeBps").length - 1).toBe(2);
  });
});

describe("base mainnet claim and refund", () => {
  it("claims to an external address on the payment's home chain, not Arc", () => {
    const dest = read("app", "claim", "claim-destination.tsx");
    expect(dest).toContain("chain: homeChain, destination");
    expect(dest).not.toContain('chain: "arc" as const');
  });

  it("labels linked claims with the payment's own network and asset", () => {
    const claims = read("lib", "claims.ts");
    expect(claims).toContain('network: p.networkMode === "mainnet" ? "Base" : "Arc"');
    expect(claims).toContain('token: p.tokenSymbol ?? "USDC"');
  });

  it("evaluates extension verify-intent and Telegram claim chains by mode", () => {
    expect(read("app", "api", "verify", "intents", "route.ts")).toContain("chain: primaryChainIdForMode(mode)");
    expect(read("app", "api", "verify", "intents", "[intentId]", "execute", "route.ts")).toContain("chain: primaryChainIdForMode(mode)");
    expect(read("app", "api", "claim", "telegram", "route.ts")).toContain("chain: primaryChainIdForMode(mode)");
  });

  it("links refunds to the active mode's explorer", () => {
    const refunds = read("app", "refunds", "refunds-view.tsx");
    expect(refunds).not.toContain('txUrl(hash, "arc")');
    expect(refunds).not.toContain('chainInfo("arc")');
    expect(refunds).toContain("txUrl(hash, homeChain, refundMode)");
  });

  it("emails Base claim and refund receipts only on mainnet", () => {
    expect(read("lib", "claim-bridge.ts")).toContain('before.networkMode === "mainnet"');
    expect(read("lib", "transactional-emails.ts")).toContain('row.networkMode !== "mainnet"');
  });
});

describe("base mainnet vaults", () => {
  const view = read("features", "vaults", "vaults-view.tsx");

  it("adds Borrow, Repay, and the net worth breakdown on mainnet only", () => {
    expect(read("features", "vaults", "components", "vaults-tabs-nav.tsx")).toContain('networkMode === "mainnet" ? [{ key: "borrow" as const');
    expect(view).toContain('activeTab === "borrow" && isMainnet');
    expect(view).toContain("<VaultBorrowDrawer");
    expect(view).toContain("<VaultRepayDrawer");
    expect(view).toContain("isMainnet ? <PortfolioBreakdown />");
    expect(read("features", "vaults", "vault-context.tsx")).toContain("netWorthUsd");
  });

  it("routes live Base vaults to the on-chain drawers and keeps demo copy off them", () => {
    expect(read("features", "vaults", "components", "vault-deposit-drawer.tsx")).toContain('props.vault?.network === "Base" ? <LiveVaultDepositDrawer');
    expect(read("features", "vaults", "components", "vault-withdraw-drawer.tsx")).toContain('props.vault?.network === "Base" ? <LiveVaultWithdrawDrawer');
    expect(read("features", "vaults", "components", "vault-deposit-drawer-live.tsx")).toContain("useGasPreflight");
    expect(read("features", "vaults", "components", "vault-details-drawer.tsx")).toContain('vault.network !== "Base" ? (');
  });

  it("keeps vault drafts user-scoped", () => {
    for (const f of ["vault-deposit-drawer-live.tsx", "vault-withdraw-drawer-live.tsx"]) {
      const src = read("features", "vaults", "components", f);
      expect(src).not.toMatch(/FlowState\(FLOW_KEYS\.vault/);
      expect(src).toContain("scopedFlowKey(FLOW_KEYS.vault)");
    }
  });
});

describe("cdp webhook", () => {
  const hook = read("app", "api", "webhooks", "cdp", "route.ts");
  it("verifies signatures and only matches mainnet wallets", () => {
    expect(hook).toContain("verifySignature");
    expect(read("lib", "cdp-webhook.ts")).toContain("timingSafeEqual");
    expect(hook).toContain('eq(wallets.networkMode, "mainnet")');
    expect(hook).toContain("/^\\d+$/.test(rawAmount)");
  });
});

describe("activity labels", () => {
  it("describes a Base swap by its sold and bought assets", () => {
    const swap = {
      id: "p1",
      route: "swap",
      direction: "sent",
      status: "completed",
      amount: "10",
      token: "USDC",
      fee: "0",
      chain: "base",
      buyToken: "NVDA",
      buyAmount: "0.05",
      counterparty: null,
      peer: null,
      createdAt: new Date().toISOString(),
      txHash: null,
    } as Payment;
    expect(describePayment(swap)).toMatchObject({ who: "USDC to NVDA", status: "Completed" });
  });
});
