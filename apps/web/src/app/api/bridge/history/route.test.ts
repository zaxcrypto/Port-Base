import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  requireUserMock,
  selectMock,
  whereMock,
  offsetMock,
} = vi.hoisted(() => {
  const offset = vi.fn();
  const limit = vi.fn(() => ({ offset }));
  const orderBy = vi.fn(() => ({ limit }));
  const where = vi.fn(() => ({ orderBy }));
  const from = vi.fn(() => ({ where }));
  const select = vi.fn(() => ({ from }));
  return {
    requireUserMock: vi.fn(),
    selectMock: select,
    whereMock: where,
    offsetMock: offset,
  };
});

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("drizzle-orm", async () => {
  const actual = await vi.importActual<typeof import("drizzle-orm")>("drizzle-orm");
  return {
    ...actual,
    and: (...conditions: unknown[]) => ({ operator: "and", conditions }),
    desc: (field: unknown) => ({ operator: "desc", field }),
    eq: (field: unknown, value: unknown) => ({ operator: "eq", field, value }),
  };
});

vi.mock("@/db/client", () => ({
  ensureDbWarm: vi.fn(async () => {}),
  db: () => ({
    select: selectMock,
  }),
}));

vi.mock("@/lib/session", () => ({
  requireUser: requireUserMock,
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: vi.fn(async () => null),
}));

vi.mock("@/lib/app-lock", () => ({
  requireAppLockReadAccess: vi.fn(async () => null),
}));

vi.mock("@/lib/bridge-policy", () => ({
  sanitizeBridgeErrorMessage: (message: string) => message,
}));

import { GET } from "./route";

describe("GET /api/bridge/history", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-a", email: "a@example.com" });
    offsetMock.mockResolvedValue([]);
  });

  it("filters by the request network mode and returns exact renderable transfer details", async () => {
    const burnTxHash = "0x" + "a".repeat(64);
    const mintTxHash = "0x" + "b".repeat(64);
    offsetMock.mockResolvedValue([
      {
        id: "transfer-1",
        userId: "user-a",
        networkMode: "testnet",
        burnTxHash,
        sourceChain: "arc",
        destChain: "base",
        amountUnits: 1_687_353_400n,
        recipient: "0x1111111111111111111111111111111111111111",
        isManualClaim: false,
        status: "minted",
        mintTxHash,
        feeUnits: 12_345n,
        gasFeeUnits: 8_000n,
        platformFeeUnits: 4_345n,
        forwarded: false,
        errorMessage: null,
        createdAt: new Date("2026-01-02T03:04:05.000Z"),
      },
    ]);

    const res = await GET(
      new Request("http://localhost/api/bridge/history?page=1&limit=10", {
        headers: { "x-fazer-network-mode": "testnet" },
      }),
    );

    expect(res.status).toBe(200);
    const whereCalls = whereMock.mock.calls as unknown as unknown[][];
    const where = whereCalls[0]?.[0] as {
      conditions: Array<{ field: unknown; value: unknown }>;
    };
    expect(where.conditions.some((condition) => condition.value === "user-a")).toBe(true);
    expect(where.conditions.some((condition) => condition.value === "testnet")).toBe(true);

    const json = (await res.json()) as {
      transfers: Array<{
        amountUsdc: string;
        feeUsdc: string;
        displayStatus: string;
        sourceChain: string;
        destChain: string;
        burnExplorerUrl: string | null;
        mintExplorerUrl: string | null;
        createdAt: string;
      }>;
    };
    expect(json.transfers).toHaveLength(1);
    expect(json.transfers[0]).toMatchObject({
      amountUsdc: "1687.3534",
      feeUsdc: "0.012345",
      displayStatus: "completed",
      sourceChain: "arc",
      destChain: "base",
      createdAt: "2026-01-02T03:04:05.000Z",
    });
    expect(json.transfers[0]?.burnExplorerUrl).toContain(burnTxHash);
    expect(json.transfers[0]?.mintExplorerUrl).toContain(mintTxHash);
  });
});
