import { randomBytes } from "node:crypto";

/**
 * Self-contained mock ledger for Fazerpay mock mode: balances start from the same fixed
 * fixtures /api/wallet and /api/tokenized-stocks report, then track swap/vault actions locally
 * so repeated mock calls stay consistent within a dev server process.
 */
const mockUsdcBalance: { value: number } = ((globalThis as { __fazerMockLedgerUsdc?: { value: number } }).__fazerMockLedgerUsdc ??= { value: 25 });
const mockEthBalance: { value: number } = ((globalThis as { __fazerMockLedgerEth?: { value: number } }).__fazerMockLedgerEth ??= { value: 0.0234 });
// Seeded with the same fractional blue-chip spread /api/tokenized-stocks advertises, keyed by
// bare ticker; lookups normalize canonical symbols ("NVDAc") down to the bare key so swap and
// vault debits/credits and the portfolio read all share ONE mutable map.
const mockStockBalances: Record<string, number> = ((globalThis as { __fazerMockLedgerStocks?: Record<string, number> }).__fazerMockLedgerStocks ??= {
  NVDA: 0.5, AAPL: 0.25, META: 0.18, TSLA: 0.32, AMZN: 0.21, GOOGL: 0.45,
  MSFT: 0.12, NFLX: 0.35, ORCL: 0.4, PLTR: 1.2, AMD: 0.6, NOW: 0.08, MSTR: 0.9, ANT: 0.15,
  CRCL: 1.4, MCD: 0.22, SPCX: 0.75, SNDK: 0.1,
});

/** Resolves a canonical ("METAc") or bare ("META") ticker to the seeded ledger key. */
function mockStockKey(symbol: string): string {
  if (symbol in mockStockBalances) return symbol;
  const bare = symbol.replace(/c$/i, "");
  if (bare in mockStockBalances) return bare;
  const canonical = `${symbol}c`;
  if (canonical in mockStockBalances) return canonical;
  return bare;
}

/** Balance read for one symbol under the same canonical-or-bare normalization. */
export function mockTokenizedStockBalance(symbol: string): number {
  return mockStockBalances[mockStockKey(symbol)] ?? 0;
}

export function mockBalanceUnits(): bigint {
  return BigInt(Math.round(mockUsdcBalance.value * 1_000_000));
}

export function mockTokenizedStockBalances(): Record<string, number> {
  return { ...mockStockBalances };
}

export function debitMockBalance(amount: string): { ok: true; units: bigint } | { ok: false } {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > mockUsdcBalance.value + 1e-9) return { ok: false };
  mockUsdcBalance.value = Number((mockUsdcBalance.value - numeric).toFixed(6));
  return { ok: true, units: BigInt(Math.round(numeric * 1_000_000)) };
}

export function creditMockBalance(amount: string): void {
  const numeric = Number(amount);
  if (Number.isFinite(numeric) && numeric > 0) {
    mockUsdcBalance.value = Number((mockUsdcBalance.value + numeric).toFixed(6));
  }
}

export function mockEthBalanceNumber(): number {
  return mockEthBalance.value;
}

export function debitMockEth(amount: string): boolean {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > mockEthBalance.value + 1e-12) return false;
  mockEthBalance.value = Number(Math.max(0, mockEthBalance.value - numeric).toFixed(8));
  return true;
}

export function creditMockEth(amount: string): boolean {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric) || numeric <= 0) return false;
  mockEthBalance.value = Number((mockEthBalance.value + numeric).toFixed(8));
  return true;
}

export function debitMockTokenizedStock(symbol: string, amount: string): boolean {
  const numeric = Number(amount);
  const key = mockStockKey(symbol);
  const available = mockStockBalances[key] ?? 0;
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > available + 1e-9) return false;
  mockStockBalances[key] = Number((available - numeric).toFixed(6));
  return true;
}

export function creditMockTokenizedStock(symbol: string, amount: string): boolean {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric) || numeric <= 0) return false;
  const key = mockStockKey(symbol);
  mockStockBalances[key] = Number(((mockStockBalances[key] ?? 0) + numeric).toFixed(6));
  return true;
}

export function mockTxHash(): string {
  return `0x${randomBytes(32).toString("hex")}`;
}

export interface MockSwapPayment {
  id: string;
  route: "swap";
  token: string;
  buyToken: string;
  amount: string;
  buyAmount: string;
  txHash: string;
  status: "completed";
  createdAt: string;
}

const mockSwapPayments = ((globalThis as { __fazerMockSwapPayments?: Map<string, MockSwapPayment> }).__fazerMockSwapPayments ??= new Map<string, MockSwapPayment>());

export function findMockPayment(id: string): MockSwapPayment | null {
  return mockSwapPayments.get(id) ?? null;
}

export function recordMockSwap(params: {
  id: string;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  buyAmount: string;
  txHash: string;
}): MockSwapPayment {
  const payment: MockSwapPayment = {
    id: params.id,
    route: "swap",
    token: params.sellToken,
    buyToken: params.buyToken,
    amount: params.sellAmount,
    buyAmount: params.buyAmount,
    txHash: params.txHash,
    status: "completed",
    createdAt: new Date().toISOString(),
  };
  mockSwapPayments.set(params.id, payment);
  return payment;
}

