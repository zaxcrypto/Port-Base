import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mockMode: false,
  user: { id: "user-1", email: "u@example.com" } as { id: string; email: string } | Response,
  lockBlock: null as Response | null,
  resolveUserBaseAddress: vi.fn(),
  computeLiveGasPreflight: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("@/db/client", () => ({ db: vi.fn(() => ({})), ensureDbWarm: vi.fn(async () => undefined) }));
vi.mock("@/lib/api/mocks", () => ({ mockMode: () => mocks.mockMode }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(async () => mocks.user) }));
vi.mock("@/lib/app-lock", () => ({
  requireAppLockReadAccess: vi.fn(async () => mocks.lockBlock),
}));
vi.mock("@/lib/base-balances", () => ({
  resolveUserBaseAddress: (...args: unknown[]) => mocks.resolveUserBaseAddress(...args),
}));
vi.mock("@/lib/gas-preflight", () => ({
  computeLiveGasPreflight: (...args: unknown[]) => mocks.computeLiveGasPreflight(...args),
}));

import { POST } from "./route";

function makeReq(body: Record<string, unknown>, networkMode: "mainnet" | "testnet" = "mainnet") {
  return new Request("https://fazer.pro/api/gas/preflight", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-fazer-network-mode": networkMode,
    },
    body: JSON.stringify(body),
  });
}

describe("#189 (F-13): POST /api/gas/preflight fail-closed behavior", () => {
  beforeEach(() => {
    mocks.mockMode = false;
    mocks.user = { id: "user-1", email: "u@example.com" };
    mocks.lockBlock = null;
    mocks.resolveUserBaseAddress.mockReset();
    mocks.computeLiveGasPreflight.mockReset();
  });

  it("rejects testnet requests with 400 and never calls resolveUserBaseAddress", async () => {
    const res = await POST(makeReq({ actionType: "send", spentToken: "USDC", amount: "100" }, "testnet"));
    expect(res.status).toBe(400);
    expect(mocks.resolveUserBaseAddress).not.toHaveBeenCalled();
  });

  it("blocks locked sessions with 423 and never calls resolveUserBaseAddress", async () => {
    mocks.lockBlock = Response.json({ error: { code: "APP_LOCK_REQUIRED", message: "Locked" } }, { status: 423 });
    const res = await POST(makeReq({ actionType: "send", spentToken: "USDC", amount: "100" }, "mainnet"));
    expect(res.status).toBe(423);
    expect(mocks.resolveUserBaseAddress).not.toHaveBeenCalled();
  });

  it("returns 503 SERVICE_UNAVAILABLE when Base wallet lookup throws (never fake USER_NATIVE_ETH)", async () => {
    mocks.resolveUserBaseAddress.mockRejectedValueOnce(new Error("RPC connection refused"));
    const res = await POST(makeReq({ actionType: "send", spentToken: "USDC", amount: "1000" }, "mainnet"));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: { code?: string }; canExecute?: boolean };
    expect(body.error?.code).toBe("SERVICE_UNAVAILABLE");
    expect(body.canExecute).toBeUndefined();
  });

  it("fails closed on portfolio RPC failure after wallet resolution", async () => {
    mocks.resolveUserBaseAddress.mockResolvedValueOnce("0x1111111111111111111111111111111111111111");
    mocks.computeLiveGasPreflight.mockRejectedValueOnce(new Error("RPC unavailable"));
    const res = await POST(makeReq({ actionType: "send", spentToken: "USDC", amount: "100" }, "mainnet"));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({error:{code:"SERVICE_UNAVAILABLE"}});
  });

  it("returns non-executable INSUFFICIENT_GAS when Base wallet is absent", async () => {
    mocks.resolveUserBaseAddress.mockResolvedValueOnce(null);
    const res = await POST(makeReq({ actionType: "send", spentToken: "USDC", amount: "1000" }, "mainnet"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { route: string; canExecute: boolean };
    expect(body.route).toBe("INSUFFICIENT_GAS");
    expect(body.canExecute).toBe(false);
    expect(mocks.resolveUserBaseAddress).toHaveBeenCalledWith(expect.any(String), { readOnly: true });
    expect(mocks.computeLiveGasPreflight).not.toHaveBeenCalled();
  });

  it("passes userId and walletAddress to computeLiveGasPreflight on valid mainnet unlocked request", async () => {
    mocks.resolveUserBaseAddress.mockResolvedValueOnce("0x1111111111111111111111111111111111111111");
    mocks.computeLiveGasPreflight.mockResolvedValueOnce({
      route: "PAYMASTER_TOKEN_DEDUCT",
      canExecute: true,
      estimatedGasEth: "0.000008",
      estimatedGasUsd: "0.02",
      gasFeeTokenAmount: "0.02",
      gasFeeTokenUnits: "20000",
      gasFeeTokenSymbol: "USDC",
      displayFee: "~$0.02 (0.02 USDC)",
      message: null,
      treasuryAddress: "0x2222222222222222222222222222222222222222",
    });

    const res = await POST(makeReq({ actionType: "send", spentToken: "USDC", amount: "1000" }, "mainnet"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { route: string; canExecute: boolean };
    expect(body.route).toBe("PAYMASTER_TOKEN_DEDUCT");
    expect(body.canExecute).toBe(true);
    expect(mocks.computeLiveGasPreflight).toHaveBeenCalledWith({
      actionType: "send",
      spentTokenSymbol: "USDC",
      amount: "1000",
      walletAddress: "0x1111111111111111111111111111111111111111",
      userId: "user-1",
    });
  });
});
