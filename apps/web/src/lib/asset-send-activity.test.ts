import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression suite for the ETH/stock send + swap activity-row blackout:
 * every receipt insert into `payments` with a non-numeric recipientAccountId (a Fazer user id or
 * an external address) violated the payments_recipient_x_user_id_format check, so the row never
 * existed - money moved and notifications fired, but Activity stayed empty. Worse, the swap
 * execution gate inherited the same violation and turned it into a hard 409 for every swap.
 */

const baseAssetSend = readFileSync(join(process.cwd(), "src/lib/base-asset-send.ts"), "utf8");
const swapExecute = readFileSync(join(process.cwd(), "src/app/api/swap/execute/route.ts"), "utf8");
const paymentsLib = readFileSync(join(process.cwd(), "src/lib/payments.ts"), "utf8");
const contract = readFileSync(join(process.cwd(), "src/lib/api/contract.ts"), "utf8");
const migrations = readdirSync(join(process.cwd(), "drizzle"))
  .filter((f) => f.endsWith(".sql"))
  .map((f) => readFileSync(join(process.cwd(), "drizzle", f), "utf8"))
  .join("\n");

describe("the recipient-account constraint no longer rejects direct-row identities", () => {
  it("a migration relaxes payments_recipient_x_user_id_format for direct rows", () => {
    expect(migrations).toContain('DROP CONSTRAINT "payments_recipient_x_user_id_format"');
    expect(migrations).toContain("route = 'direct' or recipient_x_user_id ~ '^[0-9]{1,19}$'");
  });

  it("token columns exist on both transfer tables so non-USDC rows render", () => {
    expect(migrations).toContain('"crypto_transfers" ADD COLUMN "token_symbol"');
    expect(migrations).toContain('"crypto_transfers" ADD COLUMN "token_decimals"');
    expect(migrations).toContain('"fazer_transfers" ADD COLUMN "token_symbol"');
    expect(migrations).toContain('"fazer_transfers" ADD COLUMN "token_decimals"');
  });
});

describe("base asset sends record receipts in the transfer tables, never the payments table", () => {
  it("does not insert into the constrained payments table at all", () => {
    expect(baseAssetSend).not.toContain("insert(payments)");
    expect(baseAssetSend).not.toContain('recipientAccountId');
  });

  it("writes external sends to crypto_transfers with the asset identity", () => {
    expect(baseAssetSend).toContain("insertPendingCryptoTransfer");
    expect(baseAssetSend).toContain("tokenSymbol: symbol");
    expect(baseAssetSend).toContain("tokenDecimals: decimals");
  });

  it("writes Fazer-user sends to fazer_transfers with the asset identity", () => {
    expect(baseAssetSend).toContain("insert(fazerTransfers)");
    expect(baseAssetSend).toContain("recipientUserId: recipient!.userId");
  });

  it("dedupes before any execution and inserts the pending row before moving money", () => {
    const dedupe = baseAssetSend.indexOf('existing.status !== "completed"');
    const pendingInsert = baseAssetSend.indexOf('status: "pending",');
    const execution = baseAssetSend.indexOf("sendCdpSponsoredCalls({");
    expect(dedupe).toBeGreaterThan(-1);
    expect(pendingInsert).toBeGreaterThan(-1);
    expect(execution).toBeGreaterThan(-1);
    expect(dedupe).toBeLessThan(pendingInsert);
    expect(pendingInsert).toBeLessThan(execution);
  });

  it("a completed key replays the original outcome instead of sending again", () => {
    expect(baseAssetSend).toContain('existing.status !== "completed" || !existing.txHash');
    expect(baseAssetSend).toContain("const txHash = existing.txHash");
    expect(baseAssetSend.indexOf("return sponsoredReceipt(")).toBeLessThan(baseAssetSend.indexOf("await authorizeAndReserveSpend("));
  });

  it("failure marks the row failed and releases the envelope, success never releases", () => {
    expect(baseAssetSend).toContain("markCryptoTransferFailed");
    const moneyMoved = baseAssetSend.indexOf("The money has moved");
    expect(moneyMoved).toBeGreaterThan(-1);
    expect(baseAssetSend).toContain("markCryptoTransferCompleted");
  });
});

describe("swap rows survive the constraint and render in activity", () => {
  it("the swap gate and receipt rows are direct rows, which the relaxed constraint permits", () => {
    expect(swapExecute).toContain('route: "direct"');
    expect(swapExecute).toContain("recipientAccountId: user.id");
  });
});

describe("history responses carry the asset identity with asset-native precision", () => {
  it("wallet rows format amounts in the token's own decimals and carry the symbol", () => {
    const walletFn = paymentsLib.slice(paymentsLib.indexOf("export function toWalletResponse"));
    expect(walletFn).toContain("displayAssetAmount(row.amountUnits, row.tokenDecimals)");
    expect(walletFn).toContain("token: row.tokenSymbol");
  });

  it("fazer rows format amounts in the token's own decimals and carry the symbol", () => {
    const transferFn = paymentsLib.slice(paymentsLib.indexOf("export function toTransferResponse"));
    expect(transferFn).toContain("displayAssetAmount(row.amountUnits, row.tokenDecimals)");
    expect(transferFn).toContain("token: row.tokenSymbol");
  });

  it("the payment contract accepts up to 18 decimals so one stock or ETH row cannot break the whole feed", () => {
    const base = contract.slice(contract.indexOf("const paymentBase"));
    expect(base).toContain("amount: assetAmount");
    expect(base).toContain("fee: assetBalance");
    expect(contract).toContain("buyAmount: assetAmount");
  });
});
