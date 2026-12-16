import { beforeEach, describe, expect, it, vi } from "vitest";

const isConfiguredMock = vi.fn();
const ensureWalletMock = vi.fn();
const logWarnMock = vi.fn();
const requireUserAllowingSetupMock = vi.fn();
const mainnetGateMock = vi.fn();
let existingRows: { networkMode: "mainnet" | "testnet"; blockchain: string }[] = [];

const dbMock = vi.fn(() => ({
  select: () => ({
    from: () => ({
      where: async () => existingRows,
    }),
  }),
}));

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: vi.fn() })),
}));

vi.mock("@/db/client", () => ({
  db: () => dbMock(),
}));

vi.mock("@/lib/api/mocks", () => ({
  mockMode: () => false,
}));

vi.mock("@/lib/env", () => ({
  isWalletEnvironmentConfigured: (...args: unknown[]) => isConfiguredMock(...args),
}));

vi.mock("@/lib/session", () => ({
  requireUserAllowingSetup: () => requireUserAllowingSetupMock(),
}));

vi.mock("@/lib/beta-access", () => ({
  mainnetBetaGateRequired: () => mainnetGateMock(),
}));

vi.mock("@/lib/app-lock", () => ({
  requireAppLockReadAccess: vi.fn(async () => null),
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: vi.fn(async () => null),
}));

vi.mock("@/lib/log", () => ({
  log: {
    error: vi.fn(),
    warn: (...args: unknown[]) => logWarnMock(...args),
    info: vi.fn(),
  },
}));

vi.mock("@/lib/circle", () => ({
  circleWalletProvider: {},
}));

vi.mock("@/lib/wallets", () => ({
  LegacyScaWalletError: class LegacyScaWalletError extends Error {},
  ensureWallet: (...args: unknown[]) => ensureWalletMock(...args),
}));

import { POST } from "./route";

const req = () => new Request("https://fazer.pro/api/wallet/provision", { method: "POST" });

describe("/api/wallet/provision route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    existingRows = [];
    isConfiguredMock.mockReturnValue(true);
    ensureWalletMock.mockResolvedValue({ circleWalletId: "cw-1", address: "0xabc" });
    requireUserAllowingSetupMock.mockResolvedValue({ id: "user-1" });
    mainnetGateMock.mockResolvedValue(false);
  });

  it("provisions both rails idempotently in parallel for a user with mainnet access", async () => {
    const res = await POST(req());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ready: true,
      rails: {
        testnet: { status: "ready", blockchain: "ARC-TESTNET", alreadyExisted: false },
        mainnet: { status: "ready", blockchain: "BASE", alreadyExisted: false },
      },
    });
    expect(ensureWalletMock).toHaveBeenCalledTimes(2);
    const modes = ensureWalletMock.mock.calls.map((c) => (c[3] as { networkMode: string }).networkMode);
    expect(modes.sort()).toEqual(["mainnet", "testnet"]);

    existingRows = [
      { networkMode: "testnet", blockchain: "ARC-TESTNET" },
      { networkMode: "mainnet", blockchain: "BASE" },
    ];
    const again = await POST(req());
    await expect(again.json()).resolves.toEqual({
      ready: true,
      rails: {
        testnet: { status: "ready", blockchain: "ARC-TESTNET", alreadyExisted: true },
        mainnet: { status: "ready", blockchain: "BASE", alreadyExisted: true },
      },
    });
  });

  it("provisions only testnet for a gated user: mainnet reports locked, never fails, never blocks readiness", async () => {
    mainnetGateMock.mockResolvedValue(true);
    const res = await POST(req());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ready: true,
      rails: {
        testnet: { status: "ready", blockchain: "ARC-TESTNET", alreadyExisted: false },
        mainnet: { status: "locked", blockchain: "BASE", alreadyExisted: false },
      },
    });
    // The hard invariant: not even one mainnet wallet creation attempt fires for a gated user.
    const modes = ensureWalletMock.mock.calls.map((c) => (c[3] as { networkMode: string }).networkMode);
    expect(modes).toEqual(["testnet"]);
  });

  it("returns ready:false with a sanitized error when one rail fails, then retries idempotently", async () => {
    ensureWalletMock.mockImplementation(async (_db: unknown, _uid: unknown, _p: unknown, opts: { networkMode: string }) => {
      if (opts.networkMode === "mainnet") throw new Error("upstream exploded");
      return { circleWalletId: "cw-1", address: "0xabc" };
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ready).toBe(false);
    expect(body.rails.testnet).toEqual({ status: "ready", blockchain: "ARC-TESTNET", alreadyExisted: false });
    expect(body.rails.mainnet.status).toBe("failed");
    expect(body.rails.mainnet.blockchain).toBe("BASE");
    expect(body.rails.mainnet.error).toBe("Couldn't set up your Base wallet. Try again.");
    expect(logWarnMock).toHaveBeenCalled();

    ensureWalletMock.mockResolvedValue({ circleWalletId: "cw-1", address: "0xabc" });
    existingRows = [{ networkMode: "testnet", blockchain: "ARC-TESTNET" }];
    const retry = await POST(req());
    await expect(retry.json()).resolves.toEqual({
      ready: true,
      rails: {
        testnet: { status: "ready", blockchain: "ARC-TESTNET", alreadyExisted: true },
        mainnet: { status: "ready", blockchain: "BASE", alreadyExisted: false },
      },
    });
  });

  it("reports an unconfigured rail as failed without throwing", async () => {
    isConfiguredMock.mockImplementation((mode: string) => mode !== "mainnet");

    const res = await POST(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ready).toBe(false);
    expect(body.rails.testnet.status).toBe("ready");
    expect(body.rails.mainnet).toEqual({
      status: "failed",
      blockchain: "BASE",
      alreadyExisted: false,
      error: "Base wallet service is not configured.",
    });
    const modes = ensureWalletMock.mock.calls.map((c) => (c[3] as { networkMode: string }).networkMode);
    expect(modes).toEqual(["testnet"]);
  });

  it("rejects unauthenticated requests", async () => {
    requireUserAllowingSetupMock.mockResolvedValue(
      Response.json({ error: { code: "UNAUTHORIZED", message: "Sign in" } }, { status: 401 }),
    );
    const res = await POST(req());
    expect(res.status).toBe(401);
    expect(ensureWalletMock).not.toHaveBeenCalled();
  });
});
