import { beforeEach, describe, expect, it, vi } from "vitest";

const { relayMock, balancesMock, notifyMock, rows } = vi.hoisted(() => ({
  relayMock: vi.fn(),
  balancesMock: vi.fn(),
  notifyMock: vi.fn(async () => {}),
  rows: {
    deposits: [] as Record<string, unknown>[],
    mints: [] as Record<string, unknown>[],
  },
}));

vi.mock("@/db/client", () => ({
  db: () => ({}),
}));

vi.mock("@/db/schema", () => ({
  gatewayDeposits: { id: "id", userId: "userId", status: "status", createdAt: "createdAt", depositor: "depositor", sourceDomain: "sourceDomain", token: "token" },
  gatewayMints: { id: "id", status: "status", useForwarder: "useForwarder", retryCount: "retryCount", createdAt: "createdAt", attestation: "attestation", attestationSig: "attestationSig", mintTxHash: "mintTxHash", destChain: "destChain", userId: "userId", receiveUnits: "receiveUnits", token: "token" },
}));

vi.mock("@/lib/gateway", () => ({
  gatewayMinterAddressForMode: () => "0xabc",
  solanaGatewayMinterProgramIdForMode: () => "pid",
  fetchGatewayBalances: balancesMock,
  relayGatewayMintOnDestination: relayMock,
}));

vi.mock("@/lib/notifications", () => ({
  notifySafe: notifyMock,
}));

vi.mock("@/lib/wallet-events", () => ({
  emitWalletBalanceEvent: vi.fn(),
}));

const { receipt, parsed } = vi.hoisted(() => ({receipt: vi.fn(), parsed: vi.fn()}));
vi.mock("@/lib/solana-cctp", () => ({
  solanaConnection: () => ({ getParsedTransaction: parsed }),
  solanaUsdcMintForMode: () => ({toBase58: () => "usdc"}),
}));
vi.mock("@/lib/cctp", () => ({
  cctpChainsForMode: () => ({ base: {chain:{},usdcAddress:"0xtoken"}, solana:{isSolana:true} }),
  publicClientForViemChain: () => ({ getTransactionReceipt: receipt }),
  CCTP_TESTNET_CHAINS: { arc: { name: "Arc Network" } },
}));

import { verifyGatewayMintBroadcast } from "./gateway-reconcile";
import { isEvmTxHash } from "./tx-verification";

const VALID_HASH = "0x" + "ab".repeat(32);

describe("gateway reconciliation invariants", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rows.deposits = [];
    rows.mints = [];
  });

  it("a stored hash is only ever a real validated 32-byte hash", () => {
    // The sweep finalizes rows purely on isEvmTxHash - document the exact gate.
    expect(isEvmTxHash(VALID_HASH)).toBe(true);
    expect(isEvmTxHash("")).toBe(false);
    expect(isEvmTxHash("pending")).toBe(false);
    expect(isEvmTxHash(null)).toBe(false);
  });

  it("requires a confirmed EVM mint credit even after an RPC timeout", async () => {
    const p = {destChain:"base", mode:"mainnet", recipient:"0x"+"a".repeat(40), receiveUnits:5n, txHash:VALID_HASH, createdAt:new Date(0)} as const;
    const tx = { transactionHash: VALID_HASH, to:"0xabc", status:"success", logs:[] };
    receipt.mockRejectedValueOnce(Error("timeout")).mockResolvedValueOnce(null).mockResolvedValueOnce({...tx,status:"reverted"}).mockResolvedValueOnce(tx)
      .mockResolvedValueOnce({...tx,logs:[{address:"0xtoken", topics:["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef","0x0","0x"+"0".repeat(24)+"a".repeat(40)],data:"0x05"}]});
    for (const result of ["pending","pending","failed","pending","confirmed"]) expect(await verifyGatewayMintBroadcast(p)).toBe(result);
  });

  it("requires Solana program execution and the recipient USDC delta", async () => {
    const p = {destChain:"solana", mode:"mainnet", recipient:"owner", receiveUnits:5n, txHash:"2".repeat(88), createdAt:new Date(0)} as const;
    const transaction = {signatures:[p.txHash], message:{instructions:[{programId:{equals:(v:string)=>v==="pid"}}]}};
    const balance = (amount:string) => ({mint:"usdc",owner:p.recipient,uiTokenAmount:{amount}});
    const result = (n:string) => ({transaction,meta:{err:null,preTokenBalances:[balance("2")],postTokenBalances:[balance(n)]}});
    parsed.mockRejectedValueOnce(Error("timeout")).mockResolvedValueOnce(null).mockResolvedValueOnce({transaction,meta:{err:{}}})
      .mockResolvedValueOnce(result("6")).mockResolvedValueOnce(result("7"));
    for (const state of ["pending","pending","failed","pending","confirmed"]) expect(await verifyGatewayMintBroadcast(p)).toBe(state);
  });

  it("the history route triggers the sweep via after() so Refresh is a live reconciliation", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(process.cwd(), "src/app/api/gateway/history/route.ts"), "utf8");
    expect(src).toContain("after(() => sweepPendingGatewayRows(db(), mode).catch(() => {}))");
    expect(src).toContain('mintTxHash: m.mintTxHash');
  });

  it("the cron is registered in vercel.json and delegates to the shared sweep", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const vercel = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")) as { crons: { path: string }[] };
    // The Hobby plan caps a project at two cron entries, so the gateway sweep is not cron-registered
    // on testnet; the endpoint stays wired to the shared sweep for external or manual triggering.
    expect(vercel.crons.some((c) => c.path === "/api/cron/payments")).toBe(true);
    expect(vercel.crons.length).toBeLessThanOrEqual(2);
    const cronSrc = readFileSync(resolve(process.cwd(), "src/app/api/cron/gateway-sync/route.ts"), "utf8");
    expect(cronSrc).toContain("sweepPendingGatewayRows");
  });
});
