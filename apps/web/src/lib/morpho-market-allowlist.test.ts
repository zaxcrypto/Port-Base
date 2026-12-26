import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, parseAbi, type Hex } from "viem";

/**
 * Morpho market-selection regression locks (Batch 2A critical): a borrow may only ever execute in
 * a server-side curated Morpho Blue market, with the exact params Morpho Blue itself records
 * on-chain for the approved market ID. An attacker-created market with more free liquidity and a
 * hostile oracle must never be selected - requests for one are rejected with 422 MARKET_NOT_ALLOWED
 * before any approval, gas or transaction work, and the Morpho API is never consulted for execution.
 */

const sendCallsMock = vi.fn<(params: { onUserOpHash: (hash: Hex) => Promise<void>; userId: string; calls: Array<{ to: string; data: Hex }> }) => Promise<{ txHash: Hex }>>()
  .mockResolvedValue({ txHash: `0x${"ab".repeat(32)}` });
const authorizeMock = vi.fn();
const multicallMock = vi.fn();
const readContractMock = vi.fn();
const fetchSpy = vi.spyOn(globalThis, "fetch");

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
const setGate = vi.fn(() => ({ where: async () => {} }));
vi.mock("@/db/client", () => ({ db: () => ({
  insert: () => ({ values: () => ({ onConflictDoNothing: () => ({ returning: async () => [{ id: "gate" }] }) }) }),
  update: () => ({ set: setGate }),
}), ensureDbWarm: vi.fn(async () => {}) }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(async () => ({ id: "user-1" })) }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: vi.fn(async () => null) }));
vi.mock("@/lib/api/mocks", () => ({ mockMode: () => false }));
vi.mock("@/lib/auth", () => ({ authEnv: () => ({ BETTER_AUTH_URL: "https://fazer.pro" }) }));
vi.mock("@/lib/step-up", () => ({ stepUpRp: () => "fazer.pro" }));
vi.mock("@/lib/mfa", () => ({ verifyTwoFactorStepUp: vi.fn(async () => ({ ok: true, verified: false })) }));
vi.mock("@/lib/morpho-base", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/morpho-base")>();
  return { ...actual, isListedBaseUsdcVault: vi.fn(async () => "listed") };
});
vi.mock("@/lib/approval-password", () => ({ getActiveOutboundCooldown: vi.fn(async () => null) }));
vi.mock("@/lib/outbound-spend", () => ({
  authorizeAndReserveSpend: authorizeMock,
  releaseReservedSpend: vi.fn(async () => {}),
  spendFailureResponse: () => Response.json({ error: { code: "APPROVAL_REQUIRED", message: "x" } }, { status: 403 }),
}));
vi.mock("@/lib/cdp", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/cdp")>();
  return {
    ...actual,
    isCdpConfigured: () => true,
    getOrCreateCdpSmartAccount: async () => ({ smartAccountAddress: `0x${"22".repeat(20)}` }),
    sendCdpSponsoredCalls: sendCallsMock,
    getBaseMainnetClient: () => ({ multicall: multicallMock, readContract: readContractMock }),
  };
});
vi.mock("@/lib/gas-preflight", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/gas-preflight")>();
  return {
    ...actual,
    computeLiveGasPreflight: async () => ({ route: "USER_NATIVE_ETH", canExecute: true }),
    isPaymasterSponsorshipLive: async () => false,
  };
});
vi.mock("@/lib/notifications", () => ({ notifySafe: vi.fn(async () => {}) }));
vi.mock("@/lib/wallet-events", () => ({ emitWalletBalanceEvent: vi.fn() }));
vi.mock("@/lib/vault-state-cache", () => ({ invalidateVaultStateCache: vi.fn() }));

// The canonical NVDA market and its exact immutable params as Morpho Blue records them on-chain.
const NVDA_MARKET_ID = "0xb4b42dd66cef25614b94510a910d54b2c148e7621d22b4271566724beda63d13";
const NVDA_COLLATERAL = "0xb20000000000000000000078ee7ce2fE4908108C";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const REAL_PARAMS = [
  BASE_USDC,
  NVDA_COLLATERAL,
  "0x4F698C04d01d9CebCDd9494c189aBdD6C5453f84",
  "0x46415998764C29aB2a25CbeA6254146D50D22687",
  625000000000000000n,
] as const;
// An attacker-created market ID: valid bytes32, not on the curated allowlist.
const ATTACKER_MARKET_ID = `0x${"dead".repeat(16)}`;
const ATTACKER_ORACLE = `0x${"6666".repeat(10)}`;

const morphoWriteAbi = parseAbi([
  "function supplyCollateral((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams, uint256 assets, address onBehalf, bytes data)",
  "function borrow((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams, uint256 assets, uint256 shares, address receiver, address onBehalf)",
]);

function borrowBody(marketId: string) {
  return {
    action: "borrow",
    market: {
      id: marketId,
      symbol: "NVDA",
      name: "NVIDIA",
      icon: "",
      network: "Base",
      priceUsd: 150,
      lltv: 0.625,
      borrowApy: 0.08,
      utilization: 0.5,
      liquidityUsd: 1_000_000,
      live: true,
    },
    collateralShares: 1,
    borrowUsdc: 5,
  };
}

function post(body: Record<string, unknown>) {
  return new Request("http://localhost/api/vaults/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Multicall answer for a market whose on-chain params are the real curated NVDA ones. */
function curatedMarketMulticall(liquidityUnits = 1_000_000_000_000n) {
  return [
    [...REAL_PARAMS],
    [liquidityUnits, 0n, 0n, 0n, 0n, 0n],
  ];
}

describe("Morpho market selection hardening (Batch 2A)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authorizeMock.mockResolvedValue({ ok: true, reserved: true, dayUtc: "2026-01-01" });
    multicallMock.mockResolvedValue(curatedMarketMulticall());
    readContractMock.mockImplementation(async ({ functionName }: { functionName: string }) => {
      if (functionName === "balanceOf") return 200_000_000n; // 2 tokenized shares (8 decimals)
      if (functionName === "allowance") return 2n ** 200n; // already approved
      throw new Error(`unexpected readContract ${functionName}`);
    });
  });

  it("rejects a borrow for a non-allowlisted attacker market before any approval or transaction", async () => {
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(borrowBody(ATTACKER_MARKET_ID)));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("MARKET_NOT_ALLOWED");
    expect(authorizeMock).not.toHaveBeenCalled();
    expect(multicallMock).not.toHaveBeenCalled();
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("rejects a borrow whose on-chain params do not match the approved curated market", async () => {
    // Chain answers with a hostile oracle and the attacker's collateral swap: hash no longer matches.
    multicallMock.mockResolvedValue([
      [BASE_USDC, NVDA_COLLATERAL, ATTACKER_ORACLE, REAL_PARAMS[3], REAL_PARAMS[4]],
      [1_000_000_000_000n, 0n, 0n, 0n, 0n, 0n],
    ]);
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(borrowBody(NVDA_MARKET_ID)));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("MARKET_NOT_ALLOWED");
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("rejects a borrow when the on-chain collateral differs from the seed contract", async () => {
    multicallMock.mockResolvedValue([
      [BASE_USDC, `0x${"9999".repeat(10)}`, REAL_PARAMS[2], REAL_PARAMS[3], REAL_PARAMS[4]],
      [1_000_000_000_000n, 0n, 0n, 0n, 0n, 0n],
    ]);
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(borrowBody(NVDA_MARKET_ID)));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("MARKET_NOT_ALLOWED");
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it.each(["borrow", "repay", "collateralOnlyWithdraw"])("persists %s before the confirmation timeout", async (action) => {
    const { POST } = await import("@/app/api/vaults/action/route");
    const { BaseConfirmationPending } = await import("./base-confirmation");
    const hash = `0x${"cd".repeat(32)}` as Hex;
    if (action !== "borrow") readContractMock.mockResolvedValueOnce([0n, action === "repay" ? 100n : 0n, 100n]);
    sendCallsMock.mockImplementationOnce(async ({ onUserOpHash }) => {
      await onUserOpHash(hash);
      expect(setGate).toHaveBeenCalledWith({ txHash: hash });
      throw new BaseConfirmationPending(hash);
    });
    const response = await POST(post(action === "borrow" ? borrowBody(NVDA_MARKET_ID) : {
      action: "repay", positionId: `${NVDA_MARKET_ID}:NVDA`, repayUsdc: 5,
    }));
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ userOpHash: hash, pending: true, txHash: null });
    expect(setGate).toHaveBeenLastCalledWith({ txHash: hash, requestFingerprint: expect.stringMatching(/:confirm:vault:/) });
  });

  it("executes an approved borrow with exactly the curated on-chain params, never an API pick", async () => {
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(borrowBody(NVDA_MARKET_ID)));
    expect(res.status).toBe(200);
    expect(sendCallsMock).toHaveBeenCalledTimes(1);

    const calls = sendCallsMock.mock.calls[0]?.[0]?.calls as Array<{ to: string; data: Hex }>;
    const supply = decodeFunctionData({ abi: morphoWriteAbi, data: calls[0].data });
    const borrow = decodeFunctionData({ abi: morphoWriteAbi, data: calls[1].data });
    for (const decoded of [supply, borrow]) {
      const params = decoded.args[0] as { loanToken: string; collateralToken: string; oracle: string; irm: string; lltv: bigint };
      expect(params.loanToken.toLowerCase()).toBe(BASE_USDC.toLowerCase());
      expect(params.collateralToken.toLowerCase()).toBe(NVDA_COLLATERAL.toLowerCase());
      expect(params.oracle.toLowerCase()).toBe(REAL_PARAMS[2].toLowerCase());
      expect(params.irm.toLowerCase()).toBe(REAL_PARAMS[3].toLowerCase());
      expect(params.lltv).toBe(REAL_PARAMS[4]);
    }

    // Execution never consults the Morpho API: market selection cannot be influenced by it at all.
    const morphoApiCalls = fetchSpy.mock.calls.filter((call) => String(call[0]).includes("morpho.org"));
    expect(morphoApiCalls).toHaveLength(0);
  });

  it("rejects a repay whose position id carries no valid market id before approval work", async () => {
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post({ action: "repay", positionId: "NVDA-1", repayUsdc: 5 }));
    expect(res.status).toBe(400);
    expect(authorizeMock).not.toHaveBeenCalled();
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("lets a repay target the exact market embedded in the position id even off the allowlist", async () => {
    // The position id embeds a non-curated market id (a position opened before the allowlist):
    // repayment is the rescue path and must not be blocked by MARKET_NOT_ALLOWED pre-validation.
    const { POST } = await import("@/app/api/vaults/action/route");
    const positionId = `${`0x${"beef".repeat(16)}`}:NVDA`;
    authorizeMock.mockResolvedValue({ ok: false, reason: "approval_required" });
    const res = await POST(post({ action: "repay", positionId, repayUsdc: 5 }));
    // Reaches the approval stage instead of dying on market validation - the rescue path is open.
    expect(res.status).toBe(403);
    expect(authorizeMock).toHaveBeenCalled();
  });
});
