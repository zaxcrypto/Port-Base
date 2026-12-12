import { beforeEach, describe, expect, it, vi } from "vitest";

const syncRelaysMock = vi.hoisted(() => vi.fn());
const logErrorMock = vi.hoisted(() => vi.fn());

vi.mock("./relay", () => ({
  submitClaim: vi.fn(),
  submitRefunds: vi.fn(),
  syncRelays: syncRelaysMock,
}));
vi.mock("./services", () => ({ trackingDeps: vi.fn((mode: string) => ({ mode })) }));
vi.mock("./log", () => ({ log: { error: logErrorMock, warn: vi.fn(), info: vi.fn() } }));

import { nudgeClaimSettlement } from "./claim-bridge";

describe("nudgeClaimSettlement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of [
      "ESCROW_LIVE_ADDRESS",
      "ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY",
      "ESCROW_LIVE_DEPLOY_BLOCK",
      "ESCROW_ADDRESS",
      "ESCROW_CLAIM_SIGNER_PRIVATE_KEY",
      "CLAIM_SIGNER_PRIVATE_KEY",
      "ESCROW_DEPLOY_BLOCK",
    ]) vi.stubEnv(key, "");
    vi.stubEnv("CIRCLE_API_KEY", "TEST_API_KEY:test");
    vi.stubEnv("ESCROW_TESTNET_ADDRESS", `0x${"ab".repeat(20)}`);
    vi.stubEnv("ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY", `0x${"cd".repeat(32)}`);
    vi.stubEnv("ESCROW_TESTNET_DEPLOY_BLOCK", "1");
    syncRelaysMock.mockResolvedValue(undefined);
  });

  it("syncs only configured network modes without logging an error", async () => {
    await nudgeClaimSettlement({} as never);
    expect(syncRelaysMock).toHaveBeenCalledTimes(1);
    expect(syncRelaysMock.mock.calls[0]?.[2]).toBe("testnet");
    expect(syncRelaysMock.mock.calls.some((call) => call[2] === "mainnet")).toBe(false);
    expect(logErrorMock).not.toHaveBeenCalled();
  });
});
