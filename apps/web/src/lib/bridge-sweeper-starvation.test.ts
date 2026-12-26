import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rows: [] as Array<{
    id: string;
    userId: string;
    networkMode: string;
    sourceChain: string;
    destChain: string;
    burnTxHash: string;
    recipient: string;
    status: string;
    isManualClaim: boolean;
    forwarded: boolean;
    amountUnits: bigint;
    reservedGasWei: string;
    nextAttemptAt: Date | null;
    createdAt: Date;
    errorMessage: string | null;
  }>,
  fetchIrisV2Message: vi.fn(),
  relayMintOnDestination: vi.fn(),
  getBridgeGasQuote: vi.fn(),
  deferMintAttempt: vi.fn(),
  markBridgeMintedByUser: vi.fn(),
  recordSponsoredMint: vi.fn(),
}));

vi.mock("@/db/client", () => ({
  db: () => ({
    update: () => ({
      set: (patch: Record<string, unknown>) => ({
        where: async () => {
          // Simulates abandoned pending:% placeholder recovery (>15m old)
          const cutoff = Date.now() - 15 * 60_000;
          for (const row of mocks.rows) {
            if (row.status === "burned" && row.burnTxHash.startsWith("pending:") && row.createdAt.getTime() < cutoff) {
              row.status = String(patch.status ?? "failed");
              row.errorMessage = String(patch.errorMessage ?? "");
            }
          }
        },
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async (lim: number) => {
              const now = Date.now();
              return mocks.rows
                .filter(
                  (r) =>
                    r.status === "burned" &&
                    !r.isManualClaim &&
                    !r.burnTxHash.startsWith("pending:") &&
                    (r.nextAttemptAt === null || r.nextAttemptAt.getTime() <= now),
                )
                .sort(
                  (a, b) =>
                    (a.nextAttemptAt?.getTime() ?? a.createdAt.getTime()) -
                    (b.nextAttemptAt?.getTime() ?? b.createdAt.getTime()),
                )
                .slice(0, lim);
            },
          }),
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/alerts", () => ({ sendAlerts: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications", () => ({ notifySafe: vi.fn(async () => undefined) }));
vi.mock("@/lib/wallet-events", () => ({ emitWalletBalanceEvent: vi.fn() }));
vi.mock("@/lib/relayer-engine", () => ({
  executeEvmRelayerTx: async (p: unknown) => {
    void p;
    return mocks.relayMintOnDestination();
  },
}));
vi.mock("@/lib/bridge-policy", () => ({
  deferMintAttempt: async (burnTxHash: string, delayMs: number) => {
    mocks.deferMintAttempt(burnTxHash, delayMs);
    const row = mocks.rows.find((r) => r.burnTxHash === burnTxHash);
    if (row) row.nextAttemptAt = new Date(Date.now() + delayMs);
  },
  markBridgeMintedByUser: async (burnTxHash: string) => {
    mocks.markBridgeMintedByUser(burnTxHash);
    const row = mocks.rows.find((r) => r.burnTxHash === burnTxHash);
    if (row) row.status = "minted";
  },
  recordMintAttemptError: vi.fn(async () => undefined),
  recordSponsoredMint: async (p: { burnTxHash: string }) => {
    mocks.recordSponsoredMint(p);
    const row = mocks.rows.find((r) => r.burnTxHash === p.burnTxHash);
    if (row) row.status = "minted";
  },
  reservedRelayerGasWei: vi.fn(async () => 0n),
  unreservedRelayerGasForRow: vi.fn(({ relayerWei }: { relayerWei: bigint }) => relayerWei),
}));
vi.mock("@/lib/cctp", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/cctp")>();
  return {
    ...real,
    attestationLikelyExpired: () => false,
    cctpChainsForMode: () => ({
      base: { domainId: 6, name: "Base", isSolana: false, chain: { id: 8453 }, usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      arbitrum: { domainId: 3, name: "Arbitrum", isSolana: false, chain: { id: 42161 }, usdcAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" },
    }),
    fetchIrisV2Message: (...args: unknown[]) => mocks.fetchIrisV2Message(...args),
    getBridgeGasQuote: (...args: unknown[]) => mocks.getBridgeGasQuote(...args),
    getBridgeRelayerAccount: () => ({ address: "0x3333333333333333333333333333333333333333" }),
    isAttestationExpiredError: () => false,
    nativeGasToUsdCents: vi.fn(async () => 1),
    reattestCctpV2Attestation: vi.fn(async () => undefined),
    relayMintOnDestination: (...args: unknown[]) => mocks.relayMintOnDestination(...args),
    relayMintOnSolanaDestination: vi.fn(),
  };
});

import { sweepPendingBridgeMints, UNRESOLVED_RETRY_DELAY_MS } from "./bridge-sweeper";

describe("#190 (F-14): bridge sweeper prevents placeholder & delayed-row starvation", () => {
  beforeEach(() => {
    mocks.rows = [];
    mocks.fetchIrisV2Message.mockReset();
    mocks.relayMintOnDestination.mockReset();
    mocks.getBridgeGasQuote.mockReset();
    mocks.deferMintAttempt.mockReset();
    mocks.markBridgeMintedByUser.mockReset();
    mocks.recordSponsoredMint.mockReset();
  });

  it("excludes pending placeholders, defers 10 delayed rows, and mints the 11th newer ready row on the next sweep", async () => {
    const baseTime = Date.now() - 30 * 60_000;
    // 3 abandoned pending: placeholders (>15m old)
    for (let i = 0; i < 3; i++) {
      mocks.rows.push({
        id: `ph-${i}`,
        userId: "u1",
        networkMode: "mainnet",
        sourceChain: "base",
        destChain: "arbitrum",
        burnTxHash: `pending:abandoned-${i}`,
        recipient: "0x2222222222222222222222222222222222222222",
        status: "burned",
        isManualClaim: false,
        forwarded: false,
        amountUnits: 1_000_000n,
        reservedGasWei: "1000",
        nextAttemptAt: null,
        createdAt: new Date(baseTime + i * 1000),
        errorMessage: null,
      });
    }
    // 10 older delayed rows (Iris still pending)
    for (let i = 0; i < 10; i++) {
      mocks.rows.push({
        id: `delayed-${i}`,
        userId: "u1",
        networkMode: "mainnet",
        sourceChain: "base",
        destChain: "arbitrum",
        burnTxHash: `0x${String(i + 1).padStart(64, "0")}`,
        recipient: "0x2222222222222222222222222222222222222222",
        status: "burned",
        isManualClaim: false,
        forwarded: false,
        amountUnits: 1_000_000n,
        reservedGasWei: "1000",
        nextAttemptAt: null,
        createdAt: new Date(baseTime + 10_000 + i * 1000),
        errorMessage: null,
      });
    }
    // 11th newer ready transfer
    const readyHash = `0x${"f".repeat(64)}`;
    mocks.rows.push({
      id: "ready-11",
      userId: "u1",
      networkMode: "mainnet",
      sourceChain: "base",
      destChain: "arbitrum",
      burnTxHash: readyHash,
      recipient: "0x2222222222222222222222222222222222222222",
      status: "burned",
      isManualClaim: false,
      forwarded: false,
      amountUnits: 5_000_000n,
      reservedGasWei: "1000",
      nextAttemptAt: null,
      createdAt: new Date(baseTime + 60_000),
      errorMessage: null,
    });

    mocks.fetchIrisV2Message.mockImplementation(async (_domain: number, hash: string) => {
      if (hash === readyHash) {
        return { status: "complete", message: "0xaa", attestation: "0xbb", eventNonce: "0x01" };
      }
      return { status: "pending_confirmations" };
    });
    mocks.getBridgeGasQuote.mockResolvedValue({
      relayerHasGas: true,
      relayerBalanceWei: "100000000000000000",
      estimatedGasWei: "1000",
    });
    mocks.relayMintOnDestination.mockResolvedValue({
      txHash: `0x${"9".repeat(64)}`,
      costWei: 500n,
      alreadyMinted: false,
    });

    // Sweep 1: cleans up 3 abandoned placeholders and defers the 10 delayed rows.
    const s1 = await sweepPendingBridgeMints("mainnet");
    expect(s1.pending).toBe(10);
    expect(s1.minted).toBe(0);
    expect(mocks.deferMintAttempt).toHaveBeenCalledTimes(10);
    expect(mocks.deferMintAttempt).toHaveBeenCalledWith(expect.any(String), UNRESOLVED_RETRY_DELAY_MS);
    expect(mocks.rows.filter((r) => r.burnTxHash.startsWith("pending:")).every((r) => r.status === "failed")).toBe(true);

    // Sweep 2: because the 10 delayed rows were deferred, the 11th newer ready row is minted immediately!
    const s2 = await sweepPendingBridgeMints("mainnet");
    expect(s2.minted).toBe(1);
    expect(mocks.relayMintOnDestination).toHaveBeenCalledTimes(1);
    expect(mocks.rows.find((r) => r.burnTxHash === readyHash)?.status).toBe("minted");

    // Sweep 3: ready row is already minted -> never double-minted!
    const s3 = await sweepPendingBridgeMints("mainnet");
    expect(s3.minted).toBe(0);
    expect(mocks.relayMintOnDestination).toHaveBeenCalledTimes(1);
  });
});
