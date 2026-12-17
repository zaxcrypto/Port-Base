import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const exists = (rel: string) => {
  try {
    read(rel);
    return true;
  } catch {
    return false;
  }
};

const LIST = "src/features/vaults/components/vault-activity-list.tsx";

describe("vault activity list source guards", () => {
  it("the collapsed row has no CompletedTick and no tx hash; the tick only lives in the details sheet", () => {
    const src = read(LIST);
    // The collapsed row is the stacked-deck <button> inside VaultActivityList; the details
    // (<dl> with the tick and explorer link) live in VaultTxDetailsSheet inside DrawerPortal.
    const sheet = src.slice(0, src.indexOf("export function VaultActivityList"));
    const list = src.slice(src.indexOf("export function VaultActivityList"));
    const collapsed = list.slice(list.indexOf("<button"), list.indexOf("Show more"));
    expect(collapsed).not.toContain("CompletedTick");
    expect(collapsed).not.toContain("demoRef");
    expect(collapsed).not.toContain("txHash");
    expect(collapsed).toContain("{tx.vaultName}</p>");
    expect(collapsed).not.toContain("ChevronDown");
    // Status row inside the sheet keeps the tick and the Transaction row/explorer link.
    expect(sheet).toContain("<dl");
    expect(sheet).toContain("CompletedTick");
    expect(sheet).toContain("hashLink");
    expect(sheet).toContain("DrawerPortal");
    expect(src).toContain("basescan.org/tx/");
  });

  it("borrow and repay pair the collateral stock logo with USDC", () => {
    const src = read(LIST);
    expect(src).toMatch(/case "borrow"[^}]*case "repay"[^}]*collateralLogoFor\(tx\.vaultName\)[^}]*front: usdc/s);
    expect(src).toContain('registryEntryBySymbol(symbol)');
    expect(src).toContain('/^([A-Za-z0-9]+)\\s+Collateral/i');
  });

  it("deposit and withdraw pair USDC with the resolved vault logo; claim pairs reward token with vault logo", () => {
    const src = read(LIST);
    expect(src).toContain("match.curator.logoUrl || getCuratorLogo(match.curator.name)");
    expect(src).toContain('"/brand/tokens/morpho.svg"');
    expect(src).toMatch(/case "claim":[\s\S]*getTokenLogo\(tx\.asset\)[\s\S]*front: vaultLogoFor/);
    expect(src).toContain('getTokenLogo("USDC")');
  });

  it("rows render in pages of 10 with a Show more reveal and no extra fetch", () => {
    const src = read(LIST);
    expect(src).toContain("const PAGE_SIZE = 10");
    expect(src).toContain("filteredTx.slice(0, visibleCount)");
    expect(src).toContain("Show more");
    expect(src).not.toContain("fetch(");
    expect(src).not.toContain("/api/vaults/history");
    // Data comes from the shared context only.
    expect(src).toContain("const { transactions, vaults } = useVaults()");
  });

  it("the Portfolio tab renders VaultActivityList and drops the old history tab", () => {
    const view = read("src/features/vaults/vaults-view.tsx");
    expect(view).toContain("./components/vault-activity-list");
    expect(view).toContain("<VaultActivityList />");
    expect(view).toContain("Vault Activity");
    expect(view).not.toContain("VaultHistoryTab");
    expect(view).not.toContain("Chronological History");
    expect(exists("src/features/vaults/components/vault-history-tab.tsx")).toBe(false);
    expect(exists("src/features/vaults/components/vault-history-drawer.tsx")).toBe(false);
  });

  it("the History entry points are gone from the page header and the vaults drawer", () => {
    const page = read("src/app/(app)/vaults/page.tsx");
    expect(page).not.toContain("VaultHistoryHeaderAction");
    expect(page).not.toContain("rightAction");
    const drawer = read("src/components/vaults-drawer.tsx");
    expect(drawer).not.toContain("VaultHistoryDrawer");
    expect(drawer).not.toContain("historyOpen");
    expect(drawer).not.toContain("History");
  });

  it("the state route attaches a real tx hash to live transaction rows", () => {
    const route = read("src/app/api/vaults/state/route.ts");
    expect(route).toContain("txHash: /^0x[0-9a-fA-F]{8,}$/.test(txHash) ? txHash : undefined");
  });
});
