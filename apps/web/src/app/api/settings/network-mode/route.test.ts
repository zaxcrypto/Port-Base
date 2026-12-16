import { beforeEach, describe, expect, it, vi } from "vitest";

const requireUserMock = vi.fn();
const requireMainnetBetaMock = vi.fn();
const ensureWalletMock = vi.fn();
const envConfigMock = vi.fn();
const cdpConfiguredMock = vi.fn();
let settingsRows: Record<string, unknown>[] = [];
let upsertedModes: string[] = [];

const selectChain = {
  from: () => ({
    where: () => ({
      limit: async () => settingsRows,
    }),
  }),
};
const dbMock = {
  select: () => selectChain,
  insert: () => ({
    values: (values: { selectedNetworkMode?: string }) => ({
      onConflictDoUpdate: async ({ set }: { set: { selectedNetworkMode: string } }) => {
        upsertedModes.push(set.selectedNetworkMode ?? values.selectedNetworkMode ?? "");
      },
    }),
  }),
};

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("@/db/client", () => ({
  db: () => dbMock,
  ensureDbWarm: vi.fn(async () => {}),
}));

vi.mock("@/lib/session", () => ({
  requireUser: () => requireUserMock(),
}));

vi.mock("@/lib/beta-access", () => ({
  requireMainnetBetaAccess: () => requireMainnetBetaMock(),
}));

vi.mock("@/lib/app-lock", () => ({
  requireAppLockReadAccess: vi.fn(async () => null),
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: vi.fn(async () => null),
}));

vi.mock("@/lib/circle", () => ({
  circleWalletProvider: {},
}));

vi.mock("@/lib/cdp", () => ({
  isCdpConfigured: () => cdpConfiguredMock(),
}));

vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  getCircleEnvironmentConfig: (mode: unknown) => envConfigMock(mode),
}));

vi.mock("@/lib/wallets", () => ({
  ensureWallet: (...args: unknown[]) => ensureWalletMock(...args),
}));

import { PUT } from "./route";

const req = (networkMode: unknown) =>
  new Request("https://fazer.pro/api/settings/network-mode", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ networkMode }),
  });

describe("/api/settings/network-mode PUT", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settingsRows = [];
    upsertedModes = [];
    requireUserMock.mockResolvedValue({ id: "user-1", email: "user@example.com" });
    requireMainnetBetaMock.mockResolvedValue(null);
    ensureWalletMock.mockResolvedValue({ circleWalletId: "cw-1", address: "0xabc" });
    envConfigMock.mockReturnValue({});
    cdpConfiguredMock.mockReturnValue(true);
  });

  it("rejects a mainnet switch with 403 MAINNET_BETA_ACCESS_REQUIRED for a gated user, before any provisioning or write", async () => {
    requireMainnetBetaMock.mockResolvedValue(
      Response.json(
        { error: { code: "MAINNET_BETA_ACCESS_REQUIRED", message: "Mainnet is in private beta." } },
        { status: 403 },
      ),
    );
    const res = await PUT(req("mainnet"));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("MAINNET_BETA_ACCESS_REQUIRED");
    expect(ensureWalletMock).not.toHaveBeenCalled();
    expect(upsertedModes).toEqual([]);
  });

  it("does not even consult the beta gate for a testnet switch", async () => {
    const res = await PUT(req("testnet"));
    expect(res.status).toBe(200);
    expect(requireMainnetBetaMock).not.toHaveBeenCalled();
    expect(upsertedModes).toEqual(["testnet"]);
  });

  it("provisions the testnet wallet when switching to testnet", async () => {
    await PUT(req("testnet"));
    expect(envConfigMock).toHaveBeenCalledWith("testnet");
    expect(ensureWalletMock).toHaveBeenCalledTimes(1);
    expect((ensureWalletMock.mock.calls[0][3] as { networkMode: string }).networkMode).toBe("testnet");
  });

  it("provisions the mainnet wallet on an approved mainnet switch, so first-time beta users land ready", async () => {
    const res = await PUT(req("mainnet"));
    expect(res.status).toBe(200);
    // Mainnet provisions CDP smart accounts, never Circle: the preflight probes CDP and must
    // not demand the legacy CIRCLE_LIVE_* credentials the architecture no longer uses.
    expect(cdpConfiguredMock).toHaveBeenCalled();
    expect(envConfigMock).not.toHaveBeenCalled();
    expect(ensureWalletMock).toHaveBeenCalledTimes(1);
    expect((ensureWalletMock.mock.calls[0][3] as { networkMode: string }).networkMode).toBe("mainnet");
    expect(upsertedModes).toEqual(["mainnet"]);
  });

  it("answers 503 for a mainnet switch when CDP is unconfigured, before any provisioning or write", async () => {
    cdpConfiguredMock.mockReturnValue(false);
    const res = await PUT(req("mainnet"));
    expect(res.status).toBe(503);
    expect(ensureWalletMock).not.toHaveBeenCalled();
    expect(upsertedModes).toEqual([]);
  });

  it("fails closed when mainnet provisioning fails: the mode never flips without a wallet", async () => {
    ensureWalletMock.mockRejectedValue(new Error("upstream exploded"));
    const res = await PUT(req("mainnet"));
    // The guarded wrapper turns the throw into a 500-class answer; the mode row must not move.
    expect(res.status).not.toBe(200);
    expect(upsertedModes).toEqual([]);
  });

  it("rejects malformed input and unauthenticated callers", async () => {
    const bad = await PUT(req(" sideways "));
    expect(bad.status).toBe(400);

    requireUserMock.mockResolvedValue(new Response(JSON.stringify({ error: { code: "UNAUTHORIZED" } }), { status: 401 }));
    const unauthed = await PUT(req("mainnet"));
    expect(unauthed.status).toBe(401);
    expect(upsertedModes).toEqual([]);
  });
});
