import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const component = (name: string) =>
  readFileSync(join(__dirname, "..", "components", name), "utf8");
const feature = (name: string) =>
  readFileSync(join(__dirname, "..", "features", "vaults", name), "utf8");

const appNavSrc = component("app-nav.tsx");
const promoSrc = component("wallet-promo-banner.tsx");
const receiveSrc = component("receive-drawer.tsx");
const filtersSrc = feature(join("components", "vault-filters-bar.tsx"));
const vaultContextSrc = feature("vault-context.tsx");
const vaultsViewSrc = feature("vaults-view.tsx");

const appRoute = (name: string) =>
  readFileSync(join(__dirname, "..", "app", "(app)", name), "utf8");
const swapPageSrc = appRoute(join("swap", "page.tsx"));
const tokenChainListSrc = component("token-chain-list.tsx");
const walletOverviewSrc = appRoute(join("wallet", "wallet-overview.tsx"));
const networkModeSectionSrc = appRoute(join("settings", "network-mode-section.tsx"));

/**
 * Pins the mainnet parity contract: whenever networkMode is "mainnet" the app mirrors the
 * Base-only experience (Swap instead of Bridge/Gateway, Base promo, Base-only receive QR,
 * live Morpho vaults) while testnet keeps Arc Testnet + Circle wallets intact.
 */
describe("mainnet parity", () => {
  it("app-nav swaps Bridge/Gateway for Swap on mainnet and keeps testnet items intact", () => {
    expect(appNavSrc).toContain("MAINNET_ITEMS");
    expect(appNavSrc).toContain("TESTNET_ITEMS");
    const mainnetBlock = appNavSrc.slice(appNavSrc.indexOf("MAINNET_ITEMS"), appNavSrc.indexOf("TESTNET_ITEMS"));
    expect(mainnetBlock).toContain('"/swap"');
    expect(mainnetBlock).not.toContain('"/bridge"');
    expect(mainnetBlock).not.toContain('"/gateway"');
    const testnetBlock = appNavSrc.slice(appNavSrc.indexOf("TESTNET_ITEMS"), appNavSrc.indexOf("APP_SHELL_ROUTE_PREFIXES"));
    expect(testnetBlock).toContain('"/bridge"');
    expect(testnetBlock).toContain('"/gateway"');
    expect(appNavSrc).toContain('"/swap"');
    expect(appNavSrc).toContain('networkMode === "mainnet" ? MAINNET_ITEMS : TESTNET_ITEMS');
    expect(appNavSrc).toContain("mainnetRightMobileItems");
  });

  it("promo banner sells Base swaps on mainnet and Arc bridging on testnet", () => {
    expect(promoSrc).toContain("Swap USDC & Tokenized Stocks on Base");
    expect(promoSrc).toContain('href="/swap"');
    expect(promoSrc).toContain("Bridge USDC 1:1 on Fazer with Zero Gas Fees on Arc");
    expect(promoSrc).toContain('href="/bridge"');
    expect(promoSrc).toContain("getInlineTokenIcon");
    expect(promoSrc).toContain("SWAP_LOGOS");
  });

  it("promo banner pairs live asset logos with the official Morpho mark, never a static tile", () => {
    expect(promoSrc).toContain("VAULT_LOGOS");
    expect(promoSrc).toContain('"/brand/tokens/morpho.svg"');
    expect(promoSrc).not.toContain("banners/morpho-vault-banner");
    // Vault deposits cover USDC vaults and tokenized stock markets, so both rotate.
    expect(promoSrc).toContain('getInlineTokenIcon("USDC")');
    expect(promoSrc).toContain('getInlineTokenIcon("NVDA")');
  });

  it("receive drawer renders the clean Base-only QR view on mainnet", () => {
    expect(receiveSrc).toContain('networkMode === "mainnet"');
    expect(receiveSrc).toContain("/brand/base.svg");
    expect(receiveSrc).toContain("Send only USDC, ETH, or tokenized stocks on Base.");
    // Mainnet branch (up to its own closing DrawerPortal) has no EVM/Solana picker.
    const start = receiveSrc.indexOf('networkMode === "mainnet"');
    const end = receiveSrc.indexOf("</DrawerPortal>", start);
    const mainnetBlock = receiveSrc.slice(start, end);
    expect(mainnetBlock).not.toContain("selectedNetwork");
    expect(mainnetBlock).not.toContain("solana");
  });

  it("vault-filters-bar hides the Arc network pills on mainnet", () => {
    expect(filtersSrc).toContain('networkMode === "mainnet"');
    expect(filtersSrc).toContain("{!isMainnet ? (");
  });

  it("vault context uses live Base Morpho markets on mainnet and demo state on testnet", () => {
    expect(vaultContextSrc).toContain('"/api/vaults/markets"');
    expect(vaultContextSrc).toContain('"/api/vaults/state"');
    expect(vaultContextSrc).toContain('"/api/vaults/action"');
    expect(vaultContextSrc).toContain("isMainnet ? liveVaults : MOCK_VAULTS");
    expect(vaultContextSrc).toContain("marketsUnavailable");
    expect(vaultContextSrc).toContain("retryMarkets");
    expect(vaultsViewSrc).toContain("vaults.length === 0 && !marketsUnavailable");
    expect(vaultsViewSrc).toContain("marketsUnavailable");
    expect(vaultsViewSrc).toContain("retryMarkets");
  });

  it("swap page mounts instantly with a RouteSkeleton fallback, never the boot screen", () => {
    expect(swapPageSrc).not.toContain("instant = false");
    expect(swapPageSrc).toContain("RouteSkeleton");
    expect(swapPageSrc).toContain("<Suspense fallback={<RouteSkeleton");
  });

  it("token chain list builds the Base list from the validated B20 catalog with live hydration", () => {
    // The rows iterate the catalog's visible entries (Tier 1 default-on plus user-shown rest)
    // and hydrate prices through useTokenizedStocks; the catalog nav seeds the pre-live price.
    expect(tokenChainListSrc).toContain("useTokenizedStockCatalog");
    expect(tokenChainListSrc).toContain("visibleStocks");
    expect(tokenChainListSrc).toContain("entry.navPrice");
    expect(tokenChainListSrc).toContain("stocksLoading");
  });

  it("wallet overview moves the syncing signal to the floating toast, not the hero card", () => {
    expect(walletOverviewSrc).toContain('toast.loading("Syncing balance..."');
    expect(walletOverviewSrc).toContain('"wallet-balance-sync"');
    // The hero card's inline pill only remains for terminal failures with Retry.
    expect(walletOverviewSrc).toContain('display.kind === "snapshot" && syncBannerFailed && !isAutoRetrying');
    expect(walletOverviewSrc).toContain("Offline - showing last balance");
    expect(walletOverviewSrc).toContain("Couldn&apos;t sync wallet");
  });

  it("network mode switch shows a floating switching toast and reverts on failure", () => {
    expect(networkModeSectionSrc).toContain('"network-mode-switch"');
    expect(networkModeSectionSrc).toContain("Switching to Mainnet...");
    expect(networkModeSectionSrc).toContain("Switching to Testnet...");
    expect(networkModeSectionSrc).toContain("writeNetworkMode(previous)");
  });
});
