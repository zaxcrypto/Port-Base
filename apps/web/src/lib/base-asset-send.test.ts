import { beforeEach, expect, it, vi } from "vitest";
import { BaseConfirmationPending } from "./base-confirmation";
import { executeBaseAssetSend, type BaseAssetSendParams } from "./base-asset-send";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(), reserve: vi.fn(), release: vi.fn(), insert: vi.fn(), fail: vi.fn(),
  send: vi.fn(), price: vi.fn(), balance: vi.fn(), complete: vi.fn(),
}));
vi.mock("@/db/client", () => ({ db: () => ({}) }));
vi.mock("@/lib/auth", () => ({ authEnv: () => ({ BETTER_AUTH_URL: "https://local.invalid" }) }));
vi.mock("@/lib/step-up", () => ({ stepUpRp: () => ({}) }));
vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/profiles", () => ({}));
vi.mock("@/lib/tokenized-stock-catalog-server", () => ({}));
vi.mock("@/lib/transactional-emails", () => ({}));
vi.mock("@/lib/notifications", () => ({ notifySafe: vi.fn() }));
vi.mock("@/lib/wallet-events", () => ({ emitWalletBalanceEvent: vi.fn() }));
vi.mock("@/lib/spend-pricing", () => ({ envelopeUnitPriceUsd: mocks.price }));
vi.mock("@/lib/gas-preflight", () => ({
  computeLiveGasPreflight: async () => ({ route: "USER_NATIVE_ETH", treasuryAddress: "0x" + "33".repeat(20) }),
}));
vi.mock("@/lib/cdp", () => ({
  isCdpConfigured: () => true,
  getOrCreateCdpSmartAccount: async () => ({ smartAccountAddress: "0x" + "11".repeat(20) }),
  getBaseMainnetClient: () => ({ getBalance: mocks.balance }),
  sendCdpSponsoredCalls: mocks.send,
}));
vi.mock("@/lib/crypto-transfers", () => ({
  findCryptoTransfer: mocks.lookup, insertPendingCryptoTransfer: mocks.insert,
  markCryptoTransferFailed: mocks.fail, markCryptoTransferCompleted: mocks.complete,
}));
vi.mock("@/lib/outbound-spend", () => ({
  authorizeAndReserveSpend: mocks.reserve, releaseReservedSpend: mocks.release,
}));

const to = "0x" + "22".repeat(20);
const params: BaseAssetSendParams = {
  userId: "sender", networkMode: "mainnet", tokenSymbol: "ETH", amountInput: "1",
  target: { kind: "crypto", to }, onAnotherSite: false, idempotencyKeyInput: "same-key",
};
const row = {
  status: "completed", chain: "base", tokenSymbol: "ETH", tokenDecimals: 18, toAddress: to,
  feeMode: "added_on_top", recipientUnits: 10n ** 18n, walletDebitUnits: 1000500000000000000n,
  platformFeeUnits: 500000000000000n, gasFeeUnits: 0n, txHash: "0x" + "aa".repeat(32),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lookup.mockResolvedValue(null);
  mocks.balance.mockResolvedValue(2n * 10n ** 18n);
  mocks.price.mockResolvedValue(2000);
  mocks.reserve.mockResolvedValue({ ok: true, reserved: true, dayUtc: "2026-12-21" });
  mocks.insert.mockResolvedValue({ id: "row" });
  mocks.release.mockResolvedValue(undefined);
  mocks.fail.mockResolvedValue(undefined);
  mocks.complete.mockResolvedValue(undefined);
  mocks.send.mockResolvedValue({ txHash: row.txHash });
});

it("replays the stored fee split even when today's balance and price are unavailable", async () => {
  mocks.lookup.mockResolvedValue(row);
  expect(await (await executeBaseAssetSend(params)).json()).toMatchObject({
    txHash: row.txHash, recipientReceiveUsdc: "1.00", walletDebitUsdc: "1.0005",
  });
  mocks.lookup.mockResolvedValue({ ...row, feeMode: "deducted_from_amount",
    walletDebitUnits: 10n ** 18n, recipientUnits: 999500000000000000n });
  expect(await (await executeBaseAssetSend(params)).json()).toMatchObject({ recipientReceiveUsdc: "0.9995" });
  expect(mocks.price).not.toHaveBeenCalled();
  expect(mocks.balance).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it("refuses changed transfer details and incomplete receipts before reservation", async () => {
  for (const change of [{ tokenSymbol: "USDC" }, { tokenDecimals: 6 }, { chain: "arc" },
    { toAddress: "0xother" }, { recipientUnits: 1n }, { txHash: null }, { status: "pending" }]) {
    mocks.lookup.mockResolvedValue({ ...row, ...change });
    expect((await executeBaseAssetSend(params)).status).toBe(409);
  }
  expect(mocks.reserve).not.toHaveBeenCalled();
});

it("does not submit or reserve when fee balance is unavailable", async () => {
  mocks.balance.mockRejectedValueOnce(new Error("offline"));
  expect((await executeBaseAssetSend(params)).status).toBe(503);
  expect(mocks.reserve).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it("retains the pending transfer and reservation after an accepted operation times out", async () => {
  mocks.send.mockRejectedValueOnce(new BaseConfirmationPending("0x1234"));
  const response = await executeBaseAssetSend(params);
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ pending: true, status: "pending_confirmation", userOpHash: "0x1234", txHash: null });
  expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ trackAssetConfirmation: true }));
  expect(mocks.fail).not.toHaveBeenCalled();
  expect(mocks.release).not.toHaveBeenCalled();
  expect(mocks.complete).not.toHaveBeenCalled();
});

it("reserves the final fractional micro-USDC without dropping a wei", async () => {
  await executeBaseAssetSend({ ...params, amountInput: "1.000000000000000001" });
  expect(mocks.reserve).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    amountUnits: 2000000001n, actionAmountUnits: 1000000000000000001n,
  }));
});

it("only lets the unique insert winner submit a concurrent send", async () => {
  mocks.insert.mockResolvedValueOnce({ id: "winner" }).mockResolvedValueOnce("duplicate");
  const results = await Promise.all([executeBaseAssetSend(params), executeBaseAssetSend(params)]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(mocks.send).toHaveBeenCalledTimes(1);
  expect(mocks.release).toHaveBeenCalledTimes(1);
});
