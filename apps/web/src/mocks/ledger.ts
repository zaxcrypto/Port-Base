import { randomBytes } from "node:crypto";

/**
 * Self-contained mock ledger for Fazerpay mock mode: balances start from the same fixed
 * fixtures /api/wallet and /api/tokenized-stocks report, then track swap/vault actions locally
 * so repeated mock calls stay consistent within a dev server process.
 */
const mockUsdcBalance: { value: number } = ((globalThis as { __fazerMockLedgerUsdc?: { value: number } }).__fazerMockLedgerUsdc ??= { value: 25 });
const mockStockBalances: Record<string, number> = ((globalThis as { __fazerMockLedgerStocks?: Record<string, number> }).__fazerMockLedgerStocks ??= { NVDA: 0.5, AAPL: 0.25 });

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

export function debitMockTokenizedStock(symbol: string, amount: string): boolean {
  const numeric = Number(amount);
  const available = mockStockBalances[symbol] ?? 0;
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > available + 1e-9) return false;
  mockStockBalances[symbol] = Number((available - numeric).toFixed(6));
  return true;
}

export function creditMockTokenizedStock(symbol: string, amount: string): boolean {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric) || numeric <= 0) return false;
  mockStockBalances[symbol] = Number(((mockStockBalances[symbol] ?? 0) + numeric).toFixed(6));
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

