import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ensureWallet: vi.fn(),
  ensureCircleChainWallet: vi.fn(),
  networkModeFromRequest: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("@/db/client", () => ({ db: vi.fn(() => ({})), ensureDbWarm: vi.fn(async () => undefined) }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(async () => ({ id: "user-1" })) }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: vi.fn(async () => null) }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/network-mode", () => ({
  NETWORK_MODES: ["mainnet", "testnet"],
  parseNetworkMode: (value: unknown) => (value === "testnet" ? "testnet" : "mainnet"),
  networkModeFromRequest: mocks.networkModeFromRequest,
}));
vi.mock("@/lib/wallets", () => ({ ensureWallet: mocks.ensureWallet }));
vi.mock("@/lib/circle", () => ({ circleWalletProvider: {}, ensureCircleChainWallet: mocks.ensureCircleChainWallet }));
vi.mock("@/lib/cctp", () => ({ circleBlockchainForCctp: vi.fn((chain: string) => chain.toUpperCase()) }));
vi.mock("@/lib/log", () => ({ log: { warn: mocks.warn, error: mocks.error, info: vi.fn() } }));

import { POST } from "./route";

function request(body: unknown = { chains: [] }) {
  return new Request("https://fazer.pro/api/wallets/prewarm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/wallets/prewarm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of ["CIRCLE_LIVE_API_KEY", "CIRCLE_LIVE_ENTITY_SECRET", "CIRCLE_LIVE_WALLET_SET_ID", "CIRCLE_API_KEY", "CIRCLE_ENTITY_SECRET", "CIRCLE_WALLET_SET_ID", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET", "CDP_WALLET_SECRET"]) vi.stubEnv(key, "");
    vi.stubEnv("CIRCLE_TEST_API_KEY", "TEST_API_KEY:test");
    vi.stubEnv("CIRCLE_TEST_ENTITY_SECRET", "secret");
    vi.stubEnv("CIRCLE_TEST_WALLET_SET_ID", "wallet-set");
  });

  it("skips an unconfigured mainnet without touching Circle", async () => {
    mocks.networkModeFromRequest.mockReturnValue("mainnet");
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, warmed: [], skipped: "unconfigured_network_mode" });
    expect(mocks.ensureWallet).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("degrades cleanly when the base wallet ensure fails transiently", async () => {
    mocks.networkModeFromRequest.mockReturnValue("testnet");
    mocks.ensureWallet.mockRejectedValue(new Error("circle unavailable"));
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, warmed: [], degraded: true });
    expect(mocks.warn).toHaveBeenCalledWith("wallets/prewarm wallet ensure failed", expect.objectContaining({ mode: "testnet", error: "circle unavailable" }));
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("warms requested chain wallets when all calls succeed", async () => {
    mocks.networkModeFromRequest.mockReturnValue("testnet");
    mocks.ensureWallet.mockResolvedValue({ address: `0x${"ab".repeat(20)}` });
    mocks.ensureCircleChainWallet.mockResolvedValue({});
    const res = await POST(request({ chains: ["arc", "base", "solana"] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, warmed: ["base", "solana"] });
    expect(mocks.ensureCircleChainWallet).toHaveBeenCalledTimes(2);
  });
});
