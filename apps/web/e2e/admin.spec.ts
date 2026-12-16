import { expect, test, type Page } from "@playwright/test";
import { json, signedIn } from "./fakes";

/**
 * The /admin dashboard end to end: the left-sidebar tab isolation (each section fetches only when
 * first opened), the runtime Access & Network toggles, and the beta invite code lifecycle. The
 * admin APIs have no mock-mode fixtures, so they are faked per test with page.route exactly like
 * the other fixtureless routes; the routes' own unit tests pin the real backend behavior.
 */

interface AccessState {
  defaultNetworkMode: "testnet" | "mainnet";
  mainnetAccessMode: "private" | "public";
  codes: { code: string; maxUses: number; usedCount: number; expiresAt: string | null; createdAt: string }[];
}

function accessBody(state: AccessState) {
  return {
    config: {
      defaultNetworkMode: state.defaultNetworkMode,
      mainnetAccessMode: state.mainnetAccessMode,
      updatedAt: "2026-12-16T00:00:00.000Z",
    },
    effective: {
      defaultNetworkMode: state.defaultNetworkMode,
      mainnetAccessMode: state.mainnetAccessMode,
      envDefaultNetworkMode: "testnet",
      envMainnetAccessMode: "private",
    },
    codes: state.codes,
  };
}

async function fakeAdminApi(page: Page) {
  const hits = { access: 0, accessPuts: [] as Record<string, unknown>[], bridge: 0, history: 0, codePosts: [] as Record<string, unknown>[], codeDeletes: [] as string[] };
  const state: AccessState = { defaultNetworkMode: "testnet", mainnetAccessMode: "private", codes: [] };

  await page.route("**/api/admin/access", async (route) => {
    const method = route.request().method();
    if (method === "PUT") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      hits.accessPuts.push(body);
      if (typeof body.defaultNetworkMode === "string") state.defaultNetworkMode = body.defaultNetworkMode as AccessState["defaultNetworkMode"];
      if (typeof body.mainnetAccessMode === "string") state.mainnetAccessMode = body.mainnetAccessMode as AccessState["mainnetAccessMode"];
      return json(route, 200, { config: accessBody(state).config });
    }
    hits.access += 1;
    return json(route, 200, accessBody(state));
  });

  await page.route("**/api/admin/access/codes", async (route) => {
    const body = route.request().postDataJSON() as { code?: string; maxUses?: number };
    hits.codePosts.push(body);
    const code = body.code?.trim().toLowerCase() || "fazer-generated1";
    state.codes.push({ code, maxUses: body.maxUses ?? 1, usedCount: 0, expiresAt: null, createdAt: "2026-12-16T00:00:00.000Z" });
    return json(route, 201, { code, maxUses: body.maxUses ?? 1, expiresAt: null });
  });

  await page.route(/\/api\/admin\/access\/codes\/[^/]+$/, async (route) => {
    const code = decodeURIComponent(route.request().url().split("/").pop() ?? "");
    hits.codeDeletes.push(code);
    state.codes = state.codes.filter((c) => c.code !== code);
    return json(route, 200, { ok: true });
  });

  await page.route("**/api/admin/bridge", async (route) => {
    hits.bridge += 1;
    return json(route, 200, {
      dayUtc: "2026-12-16",
      settings: {
        bridgeEnabled: true,
        autoMintEnabled: true,
        minAutoMintUsdc: 1,
        maxDailyUserAutoMints: 5,
        sponsorSolanaAtaRent: true,
        gasBufferPct: 15,
        treasuryEvmAddress: null,
        treasurySolanaAddress: null,
      },
      chains: [],
    });
  });

  await page.route(/\/api\/admin\/history/, async (route) => {
    hits.history += 1;
    const url = new URL(route.request().url());
    const transfersOffset = Number(url.searchParams.get("transfersOffset") ?? "0");
    const auditsOffset = Number(url.searchParams.get("auditsOffset") ?? "0");
    const allTransfers = Array.from({ length: 30 }, (_, i) => ({
      id: `tx-${i}`,
      userId: "usr_mock",
      burnTxHash: `0x${"ab".repeat(32)}`,
      sourceChain: "base",
      destChain: "arc",
      amountUsdc: "10.00",
      recipient: `0x${"11".repeat(20)}`,
      isManualClaim: false,
      status: "minted",
      mintTxHash: `0x${"cd".repeat(32)}`,
      sponsoredGasUsd: "0.01",
      errorMessage: null,
      createdAt: "2026-12-16T00:00:00.000Z",
    }));
    return json(route, 200, {
      pageSize: 25,
      transfers: allTransfers.slice(transfersOffset, transfersOffset + 25),
      transfersTotal: allTransfers.length,
      audits: auditsOffset === 0
        ? [{ id: "audit-1", adminEmail: "admin@example.com", action: "runtime_config.update", details: { mainnetAccessMode: "public" }, createdAt: "2026-12-16T00:00:00.000Z" }]
        : [],
      auditsTotal: 1,
    });
  });

  return { hits, state };
}

test.describe("Admin dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  test("tabs fetch lazily: only Access & Network loads upfront, others load on first click @phone", async ({ page }) => {
    const { hits } = await fakeAdminApi(page);
    await page.goto("/admin");

    // The default tab renders its controls, and no other section's endpoint has been touched.
    // (The active tab's own count is only bounded because dev StrictMode double-fires mount
    // effects; the invariant that matters is the strict zero on unvisited tabs.)
    await expect(page.getByText("Default Login Network")).toBeVisible();
    await expect(page.getByText("Beta Invite Codes")).toBeVisible();
    expect(hits.access).toBeGreaterThanOrEqual(1);
    expect(hits.bridge).toBe(0);
    expect(hits.history).toBe(0);

    const accessHitsBefore = hits.access;
    await page.getByRole("button", { name: "Bridge & Chains" }).first().click();
    await expect(page.getByText("Global Bridge Controls")).toBeVisible();
    await expect(page.getByText("CCTP Bridge Enabled")).toBeVisible();
    expect(hits.bridge).toBeGreaterThanOrEqual(1);
    expect(hits.history).toBe(0);

    await page.getByRole("button", { name: "History" }).first().click();
    await expect(page.getByText("Admin Audit Log")).toBeVisible();
    const bridgeHitsAfter = hits.bridge;
    const historyHitsAfter = hits.history;
    expect(historyHitsAfter).toBeGreaterThanOrEqual(1);

    // Returning to a visited tab never refetches: it stayed mounted with its data.
    await page.getByRole("button", { name: "Access & Network" }).first().click();
    await expect(page.getByText("Default Login Network")).toBeVisible();
    expect(hits.access).toBe(accessHitsBefore);

    // Switching back and forth between already-visited tabs fetches nothing at all.
    await page.getByRole("button", { name: "Bridge & Chains" }).first().click();
    await expect(page.getByText("Global Bridge Controls")).toBeVisible();
    await page.getByRole("button", { name: "History" }).first().click();
    await expect(page.getByText("Admin Audit Log")).toBeVisible();
    expect(hits.bridge).toBe(bridgeHitsAfter);
    expect(hits.history).toBe(historyHitsAfter);
  });

  test("runtime toggles write instantly and beta codes run their full lifecycle @phone", async ({ page }) => {
    const { hits } = await fakeAdminApi(page);
    await page.goto("/admin");
    await expect(page.getByText("Default Login Network")).toBeVisible();

    // Default Login Network: Testnet is active initially; picking Mainnet writes at once.
    const networkGroup = page.getByRole("group", { name: "Default Login Network" });
    await expect(networkGroup.getByRole("button", { name: "Testnet" })).toHaveAttribute("aria-pressed", "true");
    await networkGroup.getByRole("button", { name: "Mainnet" }).click();
    await expect.poll(() => hits.accessPuts.length).toBe(1);
    expect(hits.accessPuts[0]).toEqual({ defaultNetworkMode: "mainnet" });
    await expect(networkGroup.getByRole("button", { name: "Mainnet" })).toHaveAttribute("aria-pressed", "true");

    // Mainnet Access: opening it to everyone writes the public mode.
    const accessGroup = page.getByRole("group", { name: "Mainnet Access" });
    await expect(accessGroup.getByRole("button", { name: "Private" })).toHaveAttribute("aria-pressed", "true");
    await accessGroup.getByRole("button", { name: "Public" }).click();
    await expect.poll(() => hits.accessPuts.length).toBe(2);
    expect(hits.accessPuts[1]).toEqual({ mainnetAccessMode: "public" });

    // Create a custom invite code through the expandable form.
    await page.getByText("Create Invite Code").click();
    await page.getByLabel("Custom invite code").fill("Fazer-Team-2026");
    await page.getByLabel("Max uses").fill("25");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect.poll(() => hits.codePosts.length).toBe(1);
    expect(hits.codePosts[0]).toMatchObject({ code: "Fazer-Team-2026", maxUses: 25 });
    await expect(page.getByText("fazer-team-2026")).toBeVisible();
    await expect(page.getByText("0/25")).toBeVisible();

    // Revoke asks for the inline confirm, then deletes; the row disappears.
    await page.getByRole("button", { name: "Revoke invite code fazer-team-2026" }).click();
    await page.getByRole("button", { name: "Confirm revoke invite code fazer-team-2026" }).click();
    await expect.poll(() => hits.codeDeletes.length).toBe(1);
    expect(hits.codeDeletes[0]).toBe("fazer-team-2026");
    await expect(page.getByText("fazer-team-2026")).toBeHidden();
  });

  test("history paginates transfers with Load more windows", async ({ page }) => {
    const { hits } = await fakeAdminApi(page);
    await page.goto("/admin");
    await page.getByRole("button", { name: "History" }).first().click();

    await expect(page.getByText("Recent & Stuck Bridge Transfers")).toBeVisible();
    await expect(page.getByText("Load more (25 of 30)")).toBeVisible();
    const hitsBeforeLoadMore = hits.history;

    await page.getByText("Load more (25 of 30)").click();
    await expect.poll(() => hits.history).toBe(hitsBeforeLoadMore + 1);
    await expect(page.getByText("Load more", { exact: false })).toBeHidden();
  });
});
