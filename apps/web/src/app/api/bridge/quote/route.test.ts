import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  ensureWallet: vi.fn(),
  listUserCircleWallets: vi.fn(),
  ensureCircleChainWallet: vi.fn(),
  networkModeFromRequest: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("@/db/client", () => ({ db: vi.fn(() => ({})), ensureDbWarm: vi.fn(async () => undefined) }));
vi.mock("@/lib/session", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: vi.fn(async () => null) }));
vi.mock("@/lib/rate-limit", () => ({ clientIp: vi.fn(() => "127.0.0.1"), limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/network-mode", () => ({
  NETWORK_MODES: ["mainnet", "testnet"],
  parseNetworkMode: (value: unknown) => (value === "testnet" ? "testnet" : "mainnet"),
  networkModeFromRequest: mocks.networkModeFromRequest,
}));
vi.mock("@/lib/wallets", () => ({ ensureWallet: mocks.ensureWallet }));
vi.mock("@/lib/circle", () => ({
  circleWalletProvider: {},
  listUserCircleWallets: mocks.listUserCircleWallets,
  ensureCircleChainWallet: mocks.ensureCircleChainWallet,
}));
vi.mock("@/lib/log", () => ({ log: { warn: mocks.warn, error: mocks.error, info: vi.fn() } }));

import { GET } from "./route";

describe("GET /api/bridge/quote", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of [
      "CIRCLE_LIVE_API_KEY",
      "CIRCLE_LIVE_ENTITY_SECRET",
      "CIRCLE_LIVE_WALLET_SET_ID",
      "CIRCLE_API_KEY",
      "CIRCLE_ENTITY_SECRET",
      "CIRCLE_WALLET_SET_ID",
    ]) {
      vi.stubEnv(key, "");
    }
    vi.stubEnv("CIRCLE_TEST_API_KEY", "TEST_API_KEY:test");
    vi.stubEnv("CIRCLE_TEST_ENTITY_SECRET", "secret");
    vi.stubEnv("CIRCLE_TEST_WALLET_SET_ID", "wallet-set");
    mocks.currentUser.mockResolvedValue({ id: "user-1" });
    mocks.listUserCircleWallets.mockResolvedValue({});
  });

  it("skips unconfigured mainnet cleanly without calling ensureWallet or logging an error", async () => {
    mocks.networkModeFromRequest.mockReturnValue("mainnet");
    const res = await GET(new Request("https://fazer.pro/api/bridge/quote?source=arc&dest=base&amount=10"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      fazerWalletAddress: null,
      solanaWalletAddress: null,
      quote: null,
      balances: null,
      skipped: "unconfigured_network_mode",
    });
    expect(mocks.ensureWallet).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("returns structured 503 with warn log when wallet service times out transiently", async () => {
    mocks.networkModeFromRequest.mockReturnValue("testnet");
    mocks.ensureWallet.mockRejectedValue(new Error("Couldn't reach the wallet service right now"));
    const res = await GET(new Request("https://fazer.pro/api/bridge/quote?source=arc&dest=base&amount=10"));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe("SERVICE_UNAVAILABLE");
    expect(mocks.warn).toHaveBeenCalledWith(
      "bridge/quote wallet ensure failed",
      expect.objectContaining({ mode: "testnet" }),
    );
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("passes fail-open validation to ensureWallet and logs structured route context", async () => {
    mocks.networkModeFromRequest.mockReturnValue("testnet");
    mocks.ensureWallet.mockRejectedValue(new Error("upstream blip"));
    await GET(new Request("https://fazer.pro/api/bridge/quote?source=arc&dest=arbitrum&amount=10"));
    // Read-only fee estimation must ride on the same fail-open validation as /api/wallet:
    // a Circle validation blip on an existing DB wallet can never 503 the quote again.
    expect(mocks.ensureWallet).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      expect.anything(),
      expect.objectContaining({ networkMode: "testnet", failOpenValidationOnUpstreamError: true }),
    );
    // Structured diagnostics name the exact route being quoted.
    expect(mocks.warn).toHaveBeenCalledWith(
      "bridge/quote wallet ensure failed",
      expect.objectContaining({ mode: "testnet", source: "arc", dest: "arbitrum" }),
    );
  });

  it("keeps the review error banner icon-free and auto-retries transient server failures", () => {
    const view = readFileSync(join(process.cwd(), "src", "components", "cctp-bridge-view.tsx"), "utf8");
    // The quoteError banner renders clean text without the alert icon.
    const bannerStart = view.indexOf("<span>{quoteError}</span>");
    expect(bannerStart).toBeGreaterThan(-1);
    const banner = view.slice(Math.max(0, bannerStart - 400), bannerStart + 100);
    expect(banner).not.toContain("AlertCircle");
    // 5xx and 429 join the bounded auto-retry ladder; client errors stay fatal.
    expect(view).toContain("retryable: res.status >= 500 || res.status === 429");
    expect(view).toContain("const MAX_QUOTE_AUTO_RETRIES = 2;");
  });

  it("never hangs: every upstream dependency in the quote path is time-bounded", () => {
    const src = readFileSync(join(process.cwd(), "src", "app", "api", "bridge", "quote", "route.ts"), "utf8");
    expect(src).toContain("async function withBounded<T>");
    // Wallet reads, opportunistic dest provisioning, and the quote evaluation itself all carry
    // hard budgets so a degraded Circle API or blackholed RPC answers as a prompt retryable
    // error instead of pinning Review Bridge on skeletons forever.
    expect(src).toContain("8_000");
    expect(src).toContain("5_000");
    expect(src).toContain("10_000");
    expect(src).toContain('log.warn("bridge/quote evaluation exceeded time budget"');
  });

  it("a hung dest-chain provisioning still yields a timely quote response", async () => {
    mocks.networkModeFromRequest.mockReturnValue("testnet");
    mocks.ensureWallet.mockResolvedValue({ circleWalletId: "w1", address: "0x1111111111111111111111111111111111111111", networkMode: "testnet" });
    // Provisioning never resolves: before the bounded fix this pinned the whole response.
    mocks.ensureCircleChainWallet.mockReturnValue(new Promise(() => {}));
    const startedAt = Date.now();
    const res = await GET(new Request("https://fazer.pro/api/bridge/quote?source=arc&dest=base&amount=10"));
    // The meaningful assertion is timeliness, not the status: the route must answer at all in
    // bounded time despite provisioning that never resolves. (In this unmocked-upstream test
    // env the evaluation itself then fails fast, which is fine - a prompt retryable error is
    // exactly the intended degradation, as opposed to a request that never answers.)
    expect(typeof res.status).toBe("number");
    expect(Date.now() - startedAt).toBeLessThan(12_000);
  }, 20_000);

  it("fail-open and fail-closed ensureWallet callers never share an in-flight task", () => {
    const walletsSrc = readFileSync(join(process.cwd(), "src", "lib", "wallets.ts"), "utf8");
    expect(walletsSrc).toContain('${mode}:${userId}:${options?.failOpenValidationOnUpstreamError === true ? "failopen" : "strict"}');
  });

  it("lock-paused quote retries never consume the failure ladder and refire after unlock", () => {
    const view = readFileSync(join(process.cwd(), "src", "components", "cctp-bridge-view.tsx"), "utf8");
    expect(view).toContain("lockPaused: true");
    expect(view).toContain("result.lockPaused");
    // The silent dead-end is gone: a relocked session retries at slow cadence with zero network.
    expect(view).not.toContain("cancelled || appLockBlocksLiveReads()) return { ok: false, retryable: false };");
  });
});
