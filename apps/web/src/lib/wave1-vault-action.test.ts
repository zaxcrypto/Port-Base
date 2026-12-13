import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Wave 1 - vault drain regression locks (C-1): every live vault action requires a fresh
 * approval regardless of 2FA, vaultId is allowlisted, and approvals use exact amounts.
 */

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const authorizeMock = vi.fn();
const releaseMock = vi.fn(async () => {});
const isListedMock = vi.fn(async (): Promise<"listed" | "unlisted" | "unavailable"> => "listed");
const cooldownMock = vi.fn(async (): Promise<Date | null> => null);
const stepUpMock = vi.fn(async () => ({ ok: true as const, verified: false }));
const sendCallsMock = vi.fn(async () => ({ txHash: `0x${"ab".repeat(32)}` }));

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/db/client", () => ({ db: () => ({}), ensureDbWarm: vi.fn(async () => {}) }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(async () => ({ id: "user-1" })) }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: vi.fn(async () => null) }));
vi.mock("@/lib/api/mocks", () => ({ mockMode: () => false }));
vi.mock("@/lib/auth", () => ({ authEnv: () => ({ BETTER_AUTH_URL: "https://fazer.pro" }) }));
vi.mock("@/lib/step-up", () => ({ stepUpRp: () => "fazer.pro" }));
vi.mock("@/lib/mfa", () => ({ verifyTwoFactorStepUp: stepUpMock }));
vi.mock("@/lib/morpho-base", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/morpho-base")>();
  return { ...actual, isListedBaseUsdcVault: isListedMock };
});
vi.mock("@/lib/approval-password", () => ({ getActiveOutboundCooldown: cooldownMock }));
vi.mock("@/lib/outbound-spend", () => ({
  authorizeAndReserveSpend: authorizeMock,
  releaseReservedSpend: releaseMock,
  spendFailureResponse: (result: { reason: string }) =>
    result.reason === "approval_required"
      ? Response.json({ error: { code: "APPROVAL_REQUIRED", message: "Approve this payment" } }, { status: 403 })
      : result.reason === "outbound_cooldown"
        ? Response.json({ error: { code: "OUTBOUND_COOLDOWN", message: "cooldown" } }, { status: 403 })
        : Response.json({ error: { code: "BAD_REQUEST", message: "bad" } }, { status: 400 }),
}));
vi.mock("@/lib/cdp", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/cdp")>();
  return {
    ...actual,
    isCdpConfigured: () => true,
    getOrCreateCdpSmartAccount: async () => ({ smartAccountAddress: `0x${"22".repeat(20)}` }),
    sendCdpSponsoredCalls: sendCallsMock,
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

const LISTED_VAULT = "0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61";

function post(body: Record<string, unknown>) {
  return new Request("http://localhost/api/vaults/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/vaults/action approval enforcement (Wave 1 C-1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isListedMock.mockResolvedValue("listed");
    stepUpMock.mockResolvedValue({ ok: true, verified: false });
    cooldownMock.mockResolvedValue(null);
    authorizeMock.mockResolvedValue({ ok: false, reason: "approval_required" });
  });

  it("rejects a deposit with no approval for a user without 2FA", async () => {
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post({ action: "deposit", vaultId: LISTED_VAULT, vaultName: "Gauntlet USDC Prime", apy: 4, amount: 10 }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("APPROVAL_REQUIRED");
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("requires the approval even when scope is internal (requireApproval)", async () => {
    const { POST } = await import("@/app/api/vaults/action/route");
    await POST(post({ action: "deposit", vaultId: LISTED_VAULT, vaultName: "x", apy: 4, amount: 10 }));
    const args = authorizeMock.mock.calls[0]?.[1];
    expect(args).toMatchObject({ scope: "internal", kind: "vault", chain: "base", requireApproval: true });
  });

  it.each([
    [{ action: "withdraw", vaultId: LISTED_VAULT, amount: 5 }],
    [{ action: "borrow", market: { id: "0xb4b42dd66cef25614b94510a910d54b2c148e7621d22b4271566724beda63d13", symbol: "NVDA", name: "n", icon: "", network: "Base", priceUsd: 1, lltv: 0.8, borrowApy: 0.1, utilization: 0.5, liquidityUsd: 1, live: true }, collateralShares: 1, borrowUsdc: 5 }],
    [{ action: "repay", positionId: "0xb4b42dd66cef25614b94510a910d54b2c148e7621d22b4271566724beda63d13:NVDA", repayUsdc: 5 }],
  ])("rejects %o without approval before any transaction", async (body) => {
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(body));
    expect(res.status).toBe(403);
    expect(authorizeMock).toHaveBeenCalled();
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("rejects an unlisted vault before any spend reservation or transaction", async () => {
    isListedMock.mockResolvedValue("unlisted");
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post({ action: "deposit", vaultId: `0x${"99".repeat(20)}`, vaultName: "x", apy: 4, amount: 1 }));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("NO_ROUTE");
    expect(authorizeMock).not.toHaveBeenCalled();
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("fails closed when the vault directory cannot be read", async () => {
    isListedMock.mockResolvedValue("unavailable");
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post({ action: "deposit", vaultId: LISTED_VAULT, vaultName: "x", apy: 4, amount: 1 }));
    expect(res.status).toBe(503);
    expect(authorizeMock).not.toHaveBeenCalled();
  });

  it("honors the PIN-reset outbound cooldown on deposits", async () => {
    cooldownMock.mockResolvedValue(new Date(Date.now() + 60_000));
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post({ action: "deposit", vaultId: LISTED_VAULT, vaultName: "x", apy: 4, amount: 1 }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("OUTBOUND_COOLDOWN");
    expect(authorizeMock).not.toHaveBeenCalled();
  });
});

describe("vault route source pins", () => {
  const src = read("src/app/api/vaults/action/route.ts");

  it("never grants maxUint256 token approvals", () => {
    expect(src).not.toContain("maxUint256");
    expect(src).toContain("encodeErc20Approve(vaultAddress, amountUnits)");
    expect(src).toContain("encodeErc20Approve(MORPHO_BLUE_ADDRESS, collateralUnits)");
    expect(src).toContain("encodeErc20Approve(MORPHO_BLUE_ADDRESS, repayApprovalUnits)");
  });

  it("forces approval and releases reservations on failure", () => {
    expect(src).toContain("requireApproval: true");
    expect(src).toContain("releaseReservedSpend(db(), userId, amountUnits, spend.dayUtc");
  });

  it("sanitizes upstream errors for the client", () => {
    expect(src).toContain("publicErrorMessage(err, `The vault ${action} failed to execute.`)");
  });
});
