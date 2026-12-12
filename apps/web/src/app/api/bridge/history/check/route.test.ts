import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireUserMock, selectLimitMock, fetchIrisMock, ensureWalletMock } = vi.hoisted(() => ({
  requireUserMock: vi.fn(),
  selectLimitMock: vi.fn(),
  fetchIrisMock: vi.fn(),
  ensureWalletMock: vi.fn(),
}));

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
  after: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireUser: requireUserMock,
}));

// The fake DB answers every select with the same row, which App Lock's credential lookup would
// read as an enrolled passkey; this suite is not about App Lock, so the read gate is neutral here.
vi.mock("@/lib/app-lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-lock")>()),
  requireAppLockReadAccess: vi.fn(async () => null),
}));

vi.mock("@/db/client", () => ({
  ensureDbWarm: vi.fn(async () => {}),
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: selectLimitMock,
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/cctp", async () => {
  const actual = await vi.importActual<typeof import("@/lib/cctp")>("@/lib/cctp");
  return {
    ...actual,
    fetchIrisV2Message: fetchIrisMock,
  };
});

vi.mock("@/lib/wallets", () => ({
  ensureWallet: ensureWalletMock,
}));

vi.mock("@/lib/circle", () => ({
  circleWalletProvider: {},
}));

vi.mock("@/lib/bridge-reconcile", () => ({
  reconcileBridgeTransfer: vi.fn(async () => ({ minted: false, mintTxHash: null })),
}));

vi.mock("@/lib/bridge-sweeper", () => ({
  sweepPendingBridgeMints: vi.fn(async () => {}),
}));

import { GET } from "./route";

describe("GET /api/bridge/history/check ownership & cache headers", () => {
  const burnTxHash = "0x" + "a".repeat(64);

  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-b", email: "b@example.com" });
  });

  it("rejects cross-user bridge transfer lookup with 404 and never calls Iris", async () => {
    selectLimitMock.mockResolvedValue([
      {
        id: "tx-1",
        userId: "user-a",
        burnTxHash,
        sourceChain: "solana",
        destChain: "arc",
        amountUnits: "6849481694",
        recipient: "0x1111111111111111111111111111111111111111",
        status: "minted",
        mintTxHash: "0x" + "b".repeat(64),
        isManualClaim: false,
        forwarded: false,
      },
    ]);

    const res = await GET(
      new Request(`http://localhost/api/bridge/history/check?sourceChain=solana&burnTxHash=${burnTxHash}`),
    );

    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(fetchIrisMock).not.toHaveBeenCalled();
  });

  it("rejects unrecorded external transfer if mintRecipient does not belong to caller", async () => {
    selectLimitMock.mockResolvedValue([]);
    fetchIrisMock.mockResolvedValue({
      status: "complete",
      decodedMessage: {
        destinationDomain: 26,
        decodedMessageBody: {
          amount: "6849481694",
          mintRecipient: "0x0000000000000000000000001111111111111111111111111111111111111111",
        },
      },
    });
    ensureWalletMock.mockResolvedValue({
      address: "0x2222222222222222222222222222222222222222",
    });

    const res = await GET(
      new Request(`http://localhost/api/bridge/history/check?sourceChain=solana&burnTxHash=${burnTxHash}`),
    );

    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("returns transfer details with Cache-Control: private, no-store for the rightful owner", async () => {
    requireUserMock.mockResolvedValue({ id: "user-a", email: "a@example.com" });
    selectLimitMock.mockResolvedValue([
      {
        id: "tx-1",
        userId: "user-a",
        burnTxHash,
        sourceChain: "solana",
        destChain: "arc",
        amountUnits: "6849481694",
        recipient: "0x1111111111111111111111111111111111111111",
        status: "minted",
        mintTxHash: "0x" + "b".repeat(64),
        isManualClaim: false,
        forwarded: false,
      },
    ]);
    fetchIrisMock.mockResolvedValue({ status: "complete" });

    const res = await GET(
      new Request(`http://localhost/api/bridge/history/check?sourceChain=solana&burnTxHash=${burnTxHash}`),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const json = (await res.json()) as { amountUsdc: string; dbStatus: string };
    expect(json.amountUsdc).toBe("6849.481694");
    expect(json.dbStatus).toBe("minted");
  });
});
