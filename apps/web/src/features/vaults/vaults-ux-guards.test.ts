import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

describe("vault UX source guards", () => {
  it("every active borrow position card exposes a Repay action", () => {
    const positionsTab = read("src/features/vaults/components/my-positions-tab.tsx");
    const borrowTab = read("src/features/vaults/components/borrow-tab.tsx");
    const view = read("src/features/vaults/vaults-view.tsx");
    // My Positions: one Repay button per active borrow card, wired to the shared drawer.
    expect(positionsTab).toContain("onRepay(pos)");
    expect(positionsTab).toContain("<span>Repay</span>");
    // Borrow tab: the market card with an active borrow shows Borrow + Repay.
    expect(borrowTab).toContain("onRepay(activeBorrow)");
    expect(borrowTab).toMatch(/>\s*Repay\s*<\//);
    // Both surfaces open the same VaultRepayDrawer (no duplicated repay logic).
    expect(view).toContain("VaultRepayDrawer");
    expect(view).toContain("position={repayPosition}");
    expect(view).toContain("onRepay={setRepayPosition}");
  });


  it("live repay fails closed with exact figures instead of reverting when the wallet is interest-dust short", () => {
    const route = read("src/app/api/vaults/action/route.ts");
    // Regression: debt accrues interest every second while the UI rounds to 2 decimals, so a
    // full repay pulled more USDC than the wallet held and the whole batch reverted on-chain
    // with only "could not be confirmed" as the signal.
    expect(route).toContain("balanceOf");
    expect(route).toContain("walletUsdcUnits !== null && walletUsdcUnits < totalUsdcNeeded");
    expect(route).toContain("it grows with interest");
    expect(route).toContain("(repayShares * totalBorrowAssets + totalBorrowShares - 1n) / totalBorrowShares");
    // The batched USDC gas fee counts toward the balance requirement, and a failed balance
    // read skips the check instead of false-blocking every repay.
    expect(route).toContain("exactDebtUnits + gasFeeUsdcUnits");
    expect(route).toContain(".catch(() => null)");
  });

  it("renders skeleton placeholders, never blank cards, while data is absent", () => {
    const view = read("src/features/vaults/vaults-view.tsx");
    const positionsTab = read("src/features/vaults/components/my-positions-tab.tsx");
    // Vault list skeletons whenever there is nothing to render (not only while loading):
    // cold first visit, network-mode switch reload and per-row absence are all the same
    // data-driven branch - no cache and no data yet.
    expect(view).toContain("vaults.length === 0 && !marketsUnavailable");
    expect(positionsTab).toContain("!stateReady");
  });

  it("vault loading branches render the structured card skeletons, never empty card shells", () => {
    const view = read("src/features/vaults/vaults-view.tsx");
    const positionsTab = read("src/features/vaults/components/my-positions-tab.tsx");
    const borrowTab = read("src/features/vaults/components/borrow-tab.tsx");
    // Every loading path mounts the dedicated skeleton components.
    expect(view).toContain('import { VaultCardSkeleton } from "./components/vault-card-skeleton"');
    expect(view).toContain("<VaultCardSkeleton");
    expect(positionsTab).toContain("<VaultPositionCardSkeleton");
    expect(borrowTab).toContain("<BorrowMarketCardSkeleton");
    // The monolithic blank-box anti-pattern (an empty white outlined shell with no inner
    // structure, which read as a large empty white box in light mode) never comes back.
    expect(view).not.toMatch(/Skeleton[^>]*h-40/);
    expect(positionsTab).not.toMatch(/Skeleton[^>]*h-44/);
    expect(borrowTab).not.toMatch(/Skeleton[^>]*h-28/);
    // Borrow skeletons key off the unfiltered markets list, so a search with no matches
    // never flashes loading placeholders.
    expect(borrowTab).toContain("borrowMarkets.length === 0");
  });

  it("keeps vault search and sort controls in one horizontal toolbar row", () => {
    const filters = read("src/features/vaults/components/vault-filters-bar.tsx");
    // The search field owns all flexible space while the compact sort menu stays fixed at the
    // row's right edge; both controls share the same responsive height and never wrap.
    expect(filters).toContain("flex items-center gap-2 overflow-visible");
    expect(filters).toContain("relative min-w-0 flex-1");
    expect(filters).toContain("relative shrink-0");
    expect(filters).toContain("h-9 sm:h-10 inline-flex items-center");
    expect(filters).toContain("whitespace-nowrap");
    expect(filters).toContain('hidden sm:inline">Sort: ');
    expect(filters).not.toContain("relative shrink-0 ml-auto");
    // The testnet network segmented control remains available below the main toolbar row.
    expect(filters).toContain("active-vault-network-filter");
  });

  it("vault card skeleton mirrors the real card geometry: rows, pills and shell parity", () => {
    const skeleton = read("src/features/vaults/components/vault-card-skeleton.tsx");
    const card = read("src/features/vaults/components/vault-card.tsx");
    // Same outer shell as VaultCard so the placeholder is the same size and shape.
    const shell = "rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs";
    expect(skeleton).toContain(shell);
    expect(card).toContain(shell);
    // Header placeholders: token circle, vault name bar, curator bar, Net APY column.
    expect(skeleton).toContain("size-10 rounded-full");
    expect(skeleton).toContain("h-4 w-32 sm:w-36 rounded-full");
    expect(skeleton).toContain("h-3 w-24 sm:w-28 rounded-full");
    expect(skeleton).toContain("h-6 w-16 rounded-full");
    // Mobile row list and desktop 4-column metric row mirror the responsive real layout.
    expect(skeleton).toContain("sm:hidden space-y-2.5 py-3 border-t fazer-hairline");
    expect(skeleton).toContain("hidden sm:flex items-start justify-between py-3.5");
    // Exposure rows use overlapping circle placeholders like the real stacked token logos.
    expect(skeleton).toContain("-space-x-1.5");
    // Action control placeholders are pills matching the real button geometry.
    expect(skeleton).toContain("h-11 w-full rounded-full");
    expect(skeleton).toContain("hidden sm:grid sm:grid-cols-2 gap-2 pt-1 border-t fazer-hairline");
    expect(skeleton).toContain("h-10 w-full rounded-full");
    // Shimmering canonical primitive, visible in both light and dark themes.
    expect(skeleton).toContain('from "@/components/ui/skeleton"');
    expect(skeleton).toContain('data-testid="vault-card-skeleton"');
  });

  it("persists a last-known-good live snapshot per user and mode, hydrated on mount", () => {
    const context = read("src/features/vaults/vault-context.tsx");
    expect(context).toContain("readUserScopedJson<PersistedVaultState>(uid, storageSuffix)");
    expect(context).toContain("LIVE_SNAPSHOT_TTL_MS");
    expect(context).toContain("savedAt: Date.now()");
    // Live-rail fields are persisted: positions, borrow positions, markets, balances.
    expect(context).toContain("borrowPositions: liveState.borrowPositions");
    expect(context).toContain("liveVaults,");
    expect(context).toContain("liveBorrowMarkets,");
    // Persisted only after a real read landed - empty state can never clobber the cache.
    expect(context).toContain("if (!liveStateLoaded) return;");
    // Failures never overwrite last-known-good state.
    expect(context).toContain("if (status >= 200 && status < 300 && data) applyLiveState(data)");
  });

  it("post-action refresh is a bounded retry that stops on change or refusal", () => {
    const context = read("src/features/vaults/vault-context.tsx");
    expect(context).toContain("liveStateSignature(liveStateRef.current)");
    expect(context).toContain("attempt < 3");
    expect(context).toContain("vaultReadGate.blocked()) break");
    expect(context).toContain("sleep(1_500)");
  });

  it("state route serves borrow positions from on-chain Morpho reads and fails closed", () => {
    const route = read("src/app/api/vaults/state/route.ts");
    expect(route).toContain("readMorphoBlueBorrowPositions(");
    expect(route).toContain("canonicalBorrowMarketRefs().map((ref) => borrowMarkets.find((m) => m.id === ref.id) ?? ref)");
    expect(route).toContain("borrowPositions,");
    expect(route).not.toContain("borrowPositions: [],");
    expect(route).toContain('apiError(503, "SERVICE_UNAVAILABLE"');
    expect(route).toContain("cachedVaultState(user.id");
  });

  it("vault actions invalidate the per-user state cache after a confirmed transaction", () => {
    const action = read("src/app/api/vaults/action/route.ts");
    const invalidations = action.match(/invalidateVaultStateCache\(userId\)/g) ?? [];
    // deposit + withdraw + borrow + collateral-only withdraw + repay
    expect(invalidations.length).toBe(5);
  });

  it("every vault processing sheet uses the shared paired asset and Morpho logo visual", () => {
    const visual = read("src/features/vaults/components/safe-logo.tsx");
    expect(visual).toContain("export function VaultProcessingState");
    expect(visual).toContain('data-testid="vault-processing-state"');
    expect(visual).toContain("swapAssetIcon(assetSymbol)");
    expect(visual).toContain("getInlineTokenIcon(assetSymbol, canonicalAssetIcon)");
    expect(visual).toContain('getTokenLogo("MORPHO")');
    expect(visual).toContain("vault-processing-shuttle");
    expect(visual).toContain('direction === "out-of-protocol"');

    const sheets = [
      "src/features/vaults/components/vault-deposit-drawer-live.tsx",
      "src/features/vaults/components/vault-deposit-drawer.tsx",
      "src/features/vaults/components/vault-withdraw-drawer-live.tsx",
      "src/features/vaults/components/vault-withdraw-drawer.tsx",
      "src/features/vaults/components/vault-borrow-drawer.tsx",
      "src/features/vaults/components/vault-repay-drawer.tsx",
    ].map(read);
    for (const sheet of sheets) {
      expect(sheet).toContain("<VaultProcessingState");
      expect(sheet).not.toContain('RotateCw className="size-6 animate-spin"');
      expect(sheet).not.toContain("bg-primary/10 text-primary flex items-center justify-center mx-auto");
      expect(sheet).not.toContain("bg-success/80 animate-pulse");
    }
  });

  it("live vault processing keeps only the bottom Do not close note and directional asset flow", () => {
    const liveDeposit = read("src/features/vaults/components/vault-deposit-drawer-live.tsx");
    const liveWithdraw = read("src/features/vaults/components/vault-withdraw-drawer-live.tsx");
    const borrow = read("src/features/vaults/components/vault-borrow-drawer.tsx");
    const repay = read("src/features/vaults/components/vault-repay-drawer.tsx");
    for (const sheet of [liveDeposit, liveWithdraw, borrow, repay]) {
      expect(sheet).not.toContain("networkLine");
      expect(sheet).not.toContain("Live on Base Mainnet");
    }
    const processing = read("src/features/vaults/components/safe-logo.tsx");
    expect(processing).not.toContain("networkLine");
    expect(processing).toContain("Do not close");
    expect(liveDeposit).toContain('assetSymbol="USDC"');
    expect(liveWithdraw).toContain('direction="out-of-protocol"');
    expect(borrow).toContain("assetSymbol={market.symbol}");
    expect(repay).toContain("assetSymbol={position.collateralSymbol}");
    expect(repay).toContain('direction="out-of-protocol"');
    // Demo deposit keeps its real two-step progress copy instead of faking on-chain stages.
    const demoDeposit = read("src/features/vaults/components/vault-deposit-drawer.tsx");
    expect(demoDeposit).toContain("Step ${executingStep} of 2 - Demo Simulation");
  });

  it("vault processing motion is CSS-driven and reduced-motion safe", () => {
    const css = read("src/app/globals.css");
    const visual = read("src/features/vaults/components/safe-logo.tsx");
    expect(css).toContain("@keyframes vault-processing-shuttle");
    expect(css).toContain("@media (prefers-reduced-motion: no-preference)");
    expect(css).toContain("animation: vault-processing-shuttle 1.35s ease-in-out infinite");
    expect(visual).not.toContain("setInterval");
    expect(visual).not.toContain("setTimeout");
    expect(visual).not.toContain("repeat: Infinity");
    expect(visual).not.toContain("animate=");
  });
});

describe("vault list chrome", () => {
  it("mobile cards carry Details next to Deposit, like desktop", () => {
    const card = read("src/features/vaults/components/vault-card.tsx");
    const mobile = card.slice(card.indexOf("Mobile Action Buttons"), card.indexOf("Desktop Action Buttons"));
    expect(mobile).toContain("onViewDetails(vault)");
    expect(mobile).toContain("Details");
    expect(mobile).toContain("grid-cols-2");
  });

  it("centers the vault section tabs over the card column", () => {
    expect(read("src/features/vaults/components/vaults-tabs-nav.tsx")).toContain('className="justify-center"');
  });
});

describe("vault context network mode hydration", () => {
  it("reads networkMode through useNetworkMode so hydration never sticks on the server default", () => {
    const context = read("src/features/vaults/vault-context.tsx");
    expect(context).toContain("const [networkMode] = useNetworkMode();");
    expect(context).not.toContain("useState(() => readNetworkMode())");
    // A mid-session switch lifts the refusal cooldown and re-reads the new mode's data.
    expect(context).toContain("prevNetworkModeRef.current = networkMode");
    expect(context).toContain("vaultReadGate.reset()");
    expect(context).toContain("setReadEpoch((n) => n + 1)");
    // Actions always send the mode explicitly via Headers helper, never object-spread.
    expect(context).toContain('networkModeHeaders({ "content-type": "application/json" }, networkMode)');
    expect(context).not.toContain("...networkModeHeaders");
  });
});

describe("vault receipt post-tx position snapshots", () => {
  it("snapshots post-tx position totals before calling deposit, withdraw, or repay", () => {
    const depLive = read("src/features/vaults/components/vault-deposit-drawer-live.tsx");
    const wdLive = read("src/features/vaults/components/vault-withdraw-drawer-live.tsx");
    const repay = read("src/features/vaults/components/vault-repay-drawer.tsx");
    expect(depLive).toContain("const projectedTotal = currentPosValue + parsedAmount;");
    expect(depLive).toContain("txResult.newTotalPosition ?? currentPosValue");
    expect(wdLive).toContain("const projectedRemaining = Math.max(0, currentPosValue - parsedAmount);");
    expect(wdLive).toContain("txResult.remainingPosition ?? currentPosValue");
    expect(repay).toContain("const projectedRemainingDebt = isFull ? 0 : Math.max(0, borrowedUsdc - actualRepay);");
    expect(repay).toContain("repaidTx.remainingDebt.toFixed(2)");
  });
});

describe("live vault liquidity and accrued yield", () => {
  it("computes real withdrawable liquidity from Morpho allocations and falls back only when empty", async () => {
    const { computeVaultAvailableLiquidityUsd } = await import("@/lib/morpho-base");
    expect(
      computeVaultAvailableLiquidityUsd(
        [
          { supplyAssetsUsd: 100_000, market: { collateralAsset: { symbol: "cbBTC" }, state: { liquidityAssetsUsd: 40_000 } } },
          { supplyAssetsUsd: 25_000, market: { collateralAsset: { symbol: "wstETH" }, state: { liquidityAssetsUsd: 80_000 } } },
          { supplyAssetsUsd: 10_000, market: null },
        ],
        200_000,
      ),
    ).toBe(75_000);
    // Clamps to TVL and uses 35% estimate only when allocation breakdown is absent.
    expect(computeVaultAvailableLiquidityUsd([], 100_000)).toBe(35_000);
    expect(
      computeVaultAvailableLiquidityUsd(
        [{ supplyAssetsUsd: 150_000, market: null }],
        100_000,
      ),
    ).toBe(100_000);
  });

  it("derives cost basis and unrealizedProfitUsdc from recorded deposit/withdraw history", () => {
    const stateRoute = read("src/app/api/vaults/state/route.ts");
    expect(stateRoute).toContain("const netCostBasis = Math.max(0, totalDeposited - totalWithdrawn);");
    expect(stateRoute).toContain("position.unrealizedProfitUsdc = Number(Math.max(0, position.currentValueUsdc - netCostBasis).toFixed(6));");
  });

  it("reads on-chain ERC-4626 share decimals instead of hardcoding USDC's 6 decimals", () => {
    const stateRoute = read("src/app/api/vaults/state/route.ts");
    expect(stateRoute).toContain('functionName: "decimals"');
    expect(stateRoute).toContain("formatUnits(shareBalances[vaultIndex], shareDecimals)");
    expect(stateRoute).not.toContain("formatUnits(shareBalances[vaultIndex], 6)");
  });
});

describe("vault mobile single-line alignment and marquee guards", () => {
  it("uses shared MarqueeText instead of ellipsis truncation on positions, borrow, and vault cards", () => {
    const marquee = read("src/components/marquee-text.tsx");
    const positionsTab = read("src/features/vaults/components/my-positions-tab.tsx");
    const borrowTab = read("src/features/vaults/components/borrow-tab.tsx");
    const vaultCard = read("src/features/vaults/components/vault-card.tsx");
    const activity = read("src/components/activity.tsx");
    const css = read("src/app/globals.css");

    expect(marquee).toContain("export function MarqueeText");
    expect(marquee).toContain("fazer-marquee");
    expect(activity).toContain('from "@/components/marquee-text"');
    expect(css).toContain("@media (prefers-reduced-motion: no-preference)");

    for (const file of [positionsTab, borrowTab, vaultCard]) {
      expect(file).toContain("<MarqueeText");
      expect(file).toContain("whitespace-nowrap");
    }
    // Collateral and balance amounts glide instead of showing ellipsis truncation ("G...").
    expect(positionsTab).not.toContain('font-semibold text-foreground mt-0.5 truncate');
    expect(borrowTab).not.toContain('font-semibold text-foreground mt-0.5 fazer-num truncate');
    // Middle column in 3-column grids stays centered per Fazer Design System section 13.2.
    expect(positionsTab).toContain("min-w-0 text-center");
    expect(borrowTab).toContain("min-w-0 text-center");
  });

  it("formatCompactShares formats large ERC-4626 share counts cleanly without multi-line wrap", async () => {
    const { formatCompactShares } = await import("./components/my-positions-tab");
    expect(formatCompactShares(5320929211172.44)).toBe("5.32T");
    expect(formatCompactShares(2500000000)).toBe("2.50B");
    expect(formatCompactShares(1250000)).toBe("1.25M");
    expect(formatCompactShares(12500)).toBe("12.50K");
    expect(formatCompactShares(42.5)).toBe("42.50");
    expect(formatCompactShares(Number.NaN)).toBe("0.00");
  });

  it("keeps vault and receipt action buttons single-line with whitespace-nowrap", () => {
    const files = [
      "src/features/vaults/components/vault-details-drawer.tsx",
      "src/features/vaults/components/vault-deposit-drawer-live.tsx",
      "src/features/vaults/components/vault-deposit-drawer.tsx",
      "src/features/vaults/components/vault-withdraw-drawer-live.tsx",
      "src/features/vaults/components/vault-withdraw-drawer.tsx",
      "src/features/vaults/components/vault-borrow-drawer.tsx",
      "src/features/vaults/components/vault-card.tsx",
      "src/components/fazer-receipt.tsx",
    ];
    for (const rel of files) {
      expect(read(rel), `${rel} must guard buttons with whitespace-nowrap`).toContain("whitespace-nowrap");
    }
    const details = read("src/features/vaults/components/vault-details-drawer.tsx");
    expect(details).toContain("More Info");
    expect(details).toContain("Deposit USDC");
    expect(details).toMatch(/Deposit USDC[\s\S]{0,120}|whitespace-nowrap[\s\S]{0,120}Deposit USDC/);
  });
});
