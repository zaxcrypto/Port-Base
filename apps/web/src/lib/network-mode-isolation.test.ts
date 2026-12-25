import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const useApiSrc = readFileSync(join(__dirname, "api", "use-api.ts"), "utf8");
const liveWalletSrc = readFileSync(join(__dirname, "use-live-wallet.ts"), "utf8");
const sharedFetchSrc = readFileSync(join(__dirname, "api", "shared-fetch.ts"), "utf8");
const networkModeRouteSrc = readFileSync(
  join(__dirname, "..", "app", "api", "settings", "network-mode", "route.ts"),
  "utf8",
);

/**
 * Pins the testnet <-> mainnet isolation contract: cross-mode data must never render,
 * in-flight responses from the previous mode must never apply, and the toggle itself
 * must survive transient upstream validation blips.
 */
describe("network mode isolation", () => {
  it("useApi stamps the network mode into state so the data's origin mode is known", () => {
    expect(useApiSrc).toContain("useState<{ version: number; mode: NetworkMode; remote: Remote<z.infer<S>> }>");
    expect(useApiSrc).toContain("setState({ version, mode, remote:");
  });

  it("mode-isolated readers never carry another mode's data over the toggle", () => {
    expect(useApiSrc).toContain("if (modeIsolated && state.mode !== mode) {");
    // The mismatch branch yields a fresh loading state instead of the stale ready payload.
    const branch = useApiSrc.slice(useApiSrc.indexOf("if (modeIsolated && state.mode !== mode)"));
    expect(branch.slice(0, 400)).toContain('remote = { status: "loading" }');
  });

  it("every settle path only keeps prior data when it belongs to the same mode", () => {
    // One guard per settle path: the stale-read drop branch, the failure branch, and the
    // stale-while-revalidate instant-serve branch. Any new path that applies or keeps wallet
    // data must carry the same isolation or cross-mode balances could render.
    const matches = useApiSrc.match(/s\.remote\.status === "ready" && \(!modeIsolated \|\| s\.mode === mode\)/g);
    expect(matches?.length).toBe(3);
  });

  it("the wallet hook opts into strict mode isolation", () => {
    expect(liveWalletSrc).toContain("modeIsolated: true");
  });

  it("switching modes clears every subscriber's chain rows immediately", () => {
    const handler = liveWalletSrc.slice(liveWalletSrc.indexOf("subscribeNetworkMode(() => {"));
    expect(handler.slice(0, 900)).toContain("for (const sub of subscribers) sub.onMultiChain({});");
  });

  it("late SSE balance events tagged for another mode are dropped", () => {
    expect(liveWalletSrc).toContain("export function isWalletPayloadForMode(");
    expect(liveWalletSrc).toContain("if (!isWalletPayloadForMode(data, readNetworkMode())) return;");
    expect(liveWalletSrc).toContain("if (!isWalletPayloadForMode(parsed.data, readNetworkMode())) return;");
  });

  it("a balance refresh that started before the toggle cannot apply after it", () => {
    expect(liveWalletSrc).toContain("const refreshMode = readNetworkMode();");
    expect(liveWalletSrc).toContain("if (readNetworkMode() !== refreshMode) {");
  });

  it("forceReload validates the response mode before applying it", () => {
    expect(liveWalletSrc).toContain("isWalletPayloadForMode(parsed.data, readNetworkMode())");
  });

  it("the shared fetch layer partitions cache and in-flight keys by network mode", () => {
    expect(sharedFetchSrc).toContain("const mode = opts?.mode ?? readNetworkMode();");
    expect(sharedFetchSrc).toContain("return `${userScope}\\0${mode}\\0${probeTag}\\0${url}`;");
  });

  it("the mode toggle survives transient Circle validation blips for existing wallets", () => {
    expect(networkModeRouteSrc).toContain("failOpenValidationOnUpstreamError: true");
  });
});

describe("wallet data consumers all opt into mode isolation", () => {
  it.each([
    "app/receive/page.tsx",
  ])("%s passes modeIsolated", (rel) => {
    const src = readFileSync(join(__dirname, "..", ...rel.split("/")), "utf8");
    const callSites = src.match(/useApi\("\/api\/wallet", walletResponse, \{[^}]*\}\)/g) ?? [];
    expect(callSites.length).toBeGreaterThan(0);
    for (const call of callSites) expect(call).toContain("modeIsolated: true");
  });

  it("setup flow provisions both rails via /api/wallet/provision and never renders a raw address", () => {
    const src = readFileSync(join(__dirname, "..", "app/setup/setup-flow.tsx"), "utf8");
    expect(src).toContain('"/api/wallet/provision"');
    expect(src).not.toContain("shortAddress");
    expect(src).not.toMatch(/0x[0-9a-fA-F]/);
  });
});

describe("notification write paths carry the row's own networkMode", () => {
  it("notifySenderRefunded forwards row.networkMode", () => {
    const src = readFileSync(join(__dirname, "telegram-claim.ts"), "utf8");
    expect(src).toContain('"id" | "senderUserId" | "networkMode" | "amountUnits"');
    expect(src).toMatch(/notifySafe\(db, \{\s*userId: row\.senderUserId,\s*networkMode: row\.networkMode,\s*type: "payment",\s*title: "Payment Refunded"/);
  });

  it("tracking.ts forwards row.networkMode on Sent (escrow & direct), Waiting and Received", () => {
    const src = readFileSync(join(__dirname, "tracking.ts"), "utf8");
    expect(src.match(/networkMode: row\.networkMode,/g)?.length).toBe(5);
  });

  it("vault action notifications are pinned to mainnet", () => {
    const src = readFileSync(join(__dirname, "..", "app", "api", "vaults", "action", "route.ts"), "utf8");
    expect(src).toMatch(/notifySafe\(database, \{\s*userId,\s*networkMode: "mainnet",/);
  });
});

describe("notification read paths never cross modes", () => {
  it("asset-activity only fetches vault history in mainnet", () => {
    const src = readFileSync(join(__dirname, "..", "app", "api", "asset-activity", "route.ts"), "utf8");
    expect(src).toContain('const withVault = mode === "mainnet" && (morpho || asset.symbol === "USDC")');
  });

  it("vaults/history returns an empty page for testnet before any DB read", () => {
    const src = readFileSync(join(__dirname, "..", "app", "api", "vaults", "history", "route.ts"), "utf8");
    const modeCheck = src.indexOf('networkModeFromRequest(request) === "testnet"');
    const dbCheck = src.indexOf("const database = db()");
    expect(modeCheck).toBeGreaterThan(-1);
    expect(dbCheck).toBeGreaterThan(modeCheck);
  });

  it("the wallet SSE stream drops notification events stamped with the other mode", () => {
    const src = readFileSync(join(__dirname, "..", "app", "api", "wallet", "stream", "route.ts"), "utf8");
    expect(src).toContain("payload.networkMode && payload.networkMode !== mode");
  });

  it("notification events are stamped with the mode that wrote them", () => {
    const src = readFileSync(join(__dirname, "notifications.ts"), "utf8");
    expect(src).toMatch(/category: metadata\?\.category,\s*networkMode: mode,/);
    expect(src).toContain("emitWalletNotificationEvent(userId, { unreadCount: 0, networkMode: mode, cleared: true })");
    expect(src).toContain("emitWalletNotificationEvent(p.userId, { unreadCount, networkMode: mode })");
  });

  it("the shared unread snapshot is per-mode and drops cross-mode events", () => {
    const src = liveWalletSrc;
    expect(src).toContain("Record<NetworkMode, number | null>");
    expect(src).toContain("msg.payload.networkMode && msg.payload.networkMode !== readNetworkMode()");
    expect(src).toContain("eventMode && eventMode !== readNetworkMode()");
    expect(src).toContain("lastUnreadNotificationsSnapshot[eventMode ?? readNetworkMode()]");
  });

  it("use-notifications scopes shared unread reads and writes to its mode", () => {
    const src = readFileSync(join(__dirname, "use-notifications.ts"), "utf8");
    expect(src).toContain("getSharedUnreadNotifications(networkMode)");
    expect(src).toContain("payload.networkMode && payload.networkMode !== networkMode");
    expect(src).not.toMatch(/setSharedUnreadNotifications\([^,]+\);/);
  });
});

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/session")>();
  return { ...original, requireUser: vi.fn(async () => ({ id: "u1" })) };
});
vi.mock("@/db/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/db/client")>();
  return {
    ...original,
    db: () => {
      throw new Error("testnet vault history must never reach the database");
    },
  };
});

// The session module's auth env must parse even when mocked.
process.env.BETTER_AUTH_SECRET ??= "mode-isolation-test-secret-0123456789";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
process.env.GOOGLE_CLIENT_ID ??= "test-google-client-id";
process.env.GOOGLE_CLIENT_SECRET ??= "test-google-client-secret";

describe("GET /api/vaults/history", () => {
  it("answers an empty ledger for testnet without touching the database", async () => {
    const { GET } = await import("../app/api/vaults/history/route");
    const res = await GET(new Request("https://fazer.pro/api/vaults/history?page=1", { headers: { "x-fazer-network-mode": "testnet" } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], page: 1, limit: 10, total: 0, hasMore: false });
  });
});

describe("useApi mode hydration", () => {
  it("reads mode through useSyncExternalStore so SSR hydration snaps to the live client mode", () => {
    // The old useState(() => readNetworkMode()) held the server default until a notify landed:
    // hydration could leave the hook fetching the previous mode's data indefinitely.
    expect(useApiSrc).toContain("useSyncExternalStore(subscribeNetworkMode, readNetworkMode, readNetworkMode)");
    expect(useApiSrc).not.toContain("useState(() => readNetworkMode())");
    expect(useApiSrc).not.toContain("setMode(");
    // A genuine mid-session switch still invalidates with a fresh fetch.
    expect(useApiSrc).toContain("prevModeRef.current = mode");
    expect(useApiSrc).toContain("setVersion((v) => v + 1)");
  });
});
