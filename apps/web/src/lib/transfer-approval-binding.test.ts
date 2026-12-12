import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseUnits } from "viem";
import { transferStepUpAction } from "./outbound-spend";
import { actionHash, stepUpActionFromRequest } from "./step-up";

/**
 * The regression this guards: a correct passkey sign answered "That passkey approval didn't match
 * this payment" because the two ends of the approval hashed different amounts. The client binds a
 * decimal string the step-up route parses in the asset's own precision; the executing route must
 * reconstruct the exact same units. If either side drifts, these pairs stop hashing equal.
 */

const KEY = "11111111-1111-4111-8111-111111111111";

/** The action the browser asks the passkey to sign, built exactly as POST /api/passkey/step-up builds it. */
function clientSideAction(input: {
  kind: "swap" | "vault" | "crypto_send" | "fazer_send";
  recipient: string;
  amount: string;
  token?: string;
}) {
  return stepUpActionFromRequest(
    {
      type: "transfer",
      kind: input.kind,
      chain: "base",
      recipient: input.recipient,
      amount: input.amount,
      ...(input.token ? { token: input.token } : {}),
      idempotencyKey: KEY,
    } as never,
    "mainnet",
  );
}

describe("passkey approval binding: client-signed action equals server-reconstructed action", () => {
  it("stock sell swap: CRCL sell amount in 8-decimal stock precision, not the USD envelope", () => {
    // The screenshot case: 0.022181 CRCL -> ~0.993503 USDC. The spend envelope (~993503n USDC units)
    // must govern only the daily limit; the approval binds 2218100n (0.022181 in 8 decimals).
    const client = clientSideAction({ kind: "swap", recipient: "swap:CRCL->USDC", amount: "0.022181", token: "CRCL" });
    const envelopeUnits = parseUnits("0.993503", 6);
    const server = transferStepUpAction(
      {
        kind: "swap",
        chain: "base",
        recipient: "swap:CRCL->USDC",
        amountUnits: envelopeUnits,
        actionAmountUnits: parseUnits("0.022181", 8),
        actionToken: "CRCL",
        idempotencyKey: KEY,
      },
      "mainnet",
    );
    expect(server.amountUnits).not.toBe(envelopeUnits);
    expect(server.amountUnits).toBe(parseUnits("0.022181", 8));
    expect(actionHash(server)).toBe(actionHash(client));
  });

  it("USDC sell swap: 6-decimal parse matches on both ends", () => {
    const client = clientSideAction({ kind: "swap", recipient: "swap:USDC->NFLX", amount: "25.5", token: "USDC" });
    const server = transferStepUpAction(
      {
        kind: "swap",
        chain: "base",
        recipient: "swap:USDC->NFLX",
        amountUnits: parseUnits("25.5", 6),
        actionAmountUnits: parseUnits("25.5", 6),
        actionToken: "USDC",
        idempotencyKey: KEY,
      },
      "mainnet",
    );
    expect(actionHash(server)).toBe(actionHash(client));
  });

  it("over-precision stock input is refused at challenge creation, never silently rounded", () => {
    expect(() =>
      clientSideAction({ kind: "swap", recipient: "swap:CRCL->USDC", amount: "0.000000001", token: "CRCL" }),
    ).toThrow();
  });

  it("testnet and mainnet never share a hash", () => {
    const client = stepUpActionFromRequest(
      { type: "transfer", kind: "swap", chain: "base", recipient: "swap:CRCL->USDC", amount: "0.022181", token: "CRCL", idempotencyKey: KEY } as never,
      "testnet",
    );
    const server = transferStepUpAction(
      { kind: "swap", chain: "base", recipient: "swap:CRCL->USDC", amountUnits: 1n, actionAmountUnits: parseUnits("0.022181", 8), actionToken: "CRCL", idempotencyKey: KEY },
      "mainnet",
    );
    expect(actionHash(server)).not.toBe(actionHash(client));
  });
});

describe("vault approval recipient parity", () => {
  const routeSource = readFileSync("src/app/api/vaults/action/route.ts", "utf8");

  it("borrow binds the market id the client signed, not the on-chain Morpho contract", () => {
    expect(routeSource).toContain('data.action === "borrow" ? data.market.id');
  });

  it("repay binds the position id the client signed, not the on-chain Morpho contract", () => {
    expect(routeSource).toContain('data.action === "repay" ? data.positionId');
  });

  it("the client binds exactly those identifiers", () => {
    const clientSource = readFileSync("src/features/vaults/vault-context.tsx", "utf8");
    expect(clientSource).toContain('recipient: marketId');
    expect(clientSource).toContain('recipient: positionId');
    expect(clientSource).toContain('recipient: vaultId');
  });
});

describe("swap client binding parity", () => {
  it("the swap view binds the server-minted quote amount and the sell token", () => {
    const clientSource = readFileSync("src/components/swap-view.tsx", "utf8");
    expect(clientSource).toContain("amount: quote.sellAmount");
    expect(clientSource).toContain("token: quote.sellToken");
  });

  it("the execute route passes the sell-asset units as the approval binding", () => {
    const routeSource = readFileSync("src/app/api/swap/execute/route.ts", "utf8");
    expect(routeSource).toContain("actionAmountUnits: actionSellUnits");
  });
});

describe("base asset sends: ETH/stock approval binds the asset-native amount + symbol", () => {
  const dest = `0x${"ab".repeat(20)}`;

  it("ETH crypto_send 0.00000902: client and server hash the same action", () => {
    const client = clientSideAction({ kind: "crypto_send", recipient: dest, amount: "0.00000902", token: "ETH" });
    const server = transferStepUpAction(
      {
        kind: "crypto_send",
        chain: "base",
        recipient: dest,
        amountUnits: parseUnits("0.023", 6), // the USDC-valued spend envelope
        actionAmountUnits: parseUnits("0.00000902", 18),
        actionToken: "ETH",
        idempotencyKey: KEY,
      },
      "mainnet",
    );
    expect(server.amountUnits).toBe(parseUnits("0.00000902", 18));
    expect(actionHash(server)).toBe(actionHash(client));
  });

  it("ETH crypto_send with 12 decimals still hashes identically", () => {
    const client = clientSideAction({ kind: "crypto_send", recipient: dest, amount: "0.000000000123", token: "ETH" });
    const server = transferStepUpAction(
      {
        kind: "crypto_send",
        chain: "base",
        recipient: dest,
        amountUnits: 1n,
        actionAmountUnits: parseUnits("0.000000000123", 18),
        actionToken: "ETH",
        idempotencyKey: KEY,
      },
      "mainnet",
    );
    expect(actionHash(server)).toBe(actionHash(client));
  });

  it("NVDA fazer_send 0.022181 binds 8-decimal stock units and the symbol", () => {
    const client = clientSideAction({ kind: "fazer_send", recipient: "vitalik", amount: "0.022181", token: "NVDA" });
    const server = transferStepUpAction(
      {
        kind: "fazer_send",
        chain: "base",
        recipient: "vitalik",
        amountUnits: parseUnits("3.30", 6),
        actionAmountUnits: parseUnits("0.022181", 8),
        actionToken: "NVDA",
        idempotencyKey: KEY,
      },
      "mainnet",
    );
    expect(actionHash(server)).toBe(actionHash(client));
    // The recipient hashes case-insensitively, matching what the client typed vs the profile's username.
    const clientCased = clientSideAction({ kind: "fazer_send", recipient: "Vitalik", amount: "0.022181", token: "NVDA" });
    expect(actionHash(clientCased)).toBe(actionHash(server));
  });

  it("USDC crypto_send hashes exactly as before: no token suffix, debit-bound amount", () => {
    const client = clientSideAction({ kind: "crypto_send", recipient: dest, amount: "12.5" });
    const server = transferStepUpAction(
      {
        kind: "crypto_send",
        chain: "base",
        recipient: dest,
        amountUnits: parseUnits("12.5", 6),
        idempotencyKey: KEY,
      },
      "mainnet",
    );
    expect(actionHash(server)).toBe(actionHash(client));
    // Explicit "USDC" token must produce the identical historical hash (no suffix).
    const clientUsdc = clientSideAction({ kind: "crypto_send", recipient: dest, amount: "12.5", token: "USDC" });
    expect(actionHash(clientUsdc)).toBe(actionHash(client));
  });

  it("a 19-decimal ETH amount is refused at challenge creation, never silently rounded", () => {
    expect(() =>
      clientSideAction({ kind: "crypto_send", recipient: dest, amount: "0.0000000000000000001", token: "ETH" }),
    ).toThrow();
  });
});

describe("send-route amount schema rule (lib/send-amount.ts)", () => {
  it("accepts ETH and stock precision, keeps USDC at 6", async () => {
    const { sendAmountOk } = await import("./send-amount");
    expect(sendAmountOk("0.00000902", "ETH")).toBe(true);
    expect(sendAmountOk("0.000000000123456789", "ETH")).toBe(true); // 18 decimals
    expect(sendAmountOk("0.022181", "NVDA")).toBe(true);
    expect(sendAmountOk("12.5", "USDC")).toBe(true);
    expect(sendAmountOk("12.5", undefined)).toBe(true); // absent token = USDC
    expect(sendAmountOk("12.5", "")).toBe(true);
    expect(sendAmountOk("1.2345678", "USDC")).toBe(false); // 7 decimals
    expect(sendAmountOk("1.2345678", undefined)).toBe(false);
    // A 9-decimal stock amount passes the 18-decimal schema; per-asset precision (8) is
    // enforced exactly by parseAssetUnits downstream.
    expect(sendAmountOk("0.000000001", "NVDA")).toBe(true);
    const { parseAssetUnits } = await import("./parse-asset-units");
    expect(() => parseAssetUnits("0.000000001", 8)).toThrow(/decimal/);
    expect(sendAmountOk("0.0000000000000000001", "ETH")).toBe(false); // 19 decimals
    expect(sendAmountOk("abc", "ETH")).toBe(false);
    expect(sendAmountOk("-1", "USDC")).toBe(false);
  });
});

describe("stepUpRequest transfer schema", () => {
  it("accepts an 18-decimal ETH amount with token ETH", async () => {
    const { stepUpRequest } = await import("./api/contract");
    const ok = stepUpRequest.safeParse({
      type: "transfer",
      kind: "crypto_send",
      chain: "base",
      recipient: `0x${"ab".repeat(20)}`,
      amount: "0.000000000123456789",
      token: "ETH",
      idempotencyKey: KEY,
    });
    expect(ok.success).toBe(true);
  });

  it("a tokenless 7-decimal amount passes the schema but is rejected when the action is built", async () => {
    const { stepUpRequest } = await import("./api/contract");
    const parsed = stepUpRequest.safeParse({
      type: "transfer",
      kind: "crypto_send",
      chain: "base",
      recipient: `0x${"ab".repeat(20)}`,
      amount: "1.2345678",
      idempotencyKey: KEY,
    });
    expect(parsed.success).toBe(true);
    expect(() => stepUpActionFromRequest(parsed.data as never, "mainnet")).toThrow();
  });
});

describe("asset-send source guards", () => {
  it("executeBaseAssetSend binds the asset-native units + symbol and parses strictly", () => {
    const src = readFileSync("src/lib/base-asset-send.ts", "utf8");
    expect(src).toContain("parseAssetUnits(params.amountInput, decimals)");
    expect(src).toContain("actionAmountUnits: amountUnits");
    expect(src).toContain("actionToken: symbol");
    expect(src).not.toContain("parseEther(params.amountInput)");
    // The USDC envelope still floors at 1 micro-unit so dust sends are never accounted as free.
    expect(src).toContain("units <= 0n ? 1n : units");
  });

  it("the send wizard binds token + typed amount for non-USDC, USDC shape unchanged", () => {
    const src = readFileSync("src/app/(app)/send/send-wizard.tsx", "utf8");
    const crypto = src.indexOf('kind: "crypto_send"');
    const fazer = src.indexOf('kind: "fazer_send"');
    expect(src.slice(crypto, crypto + 400)).toContain("token: postedToken");
    expect(src.slice(fazer, fazer + 400)).toContain("token: postedToken");
    expect(src).toContain('selectedToken === "EURC" ? "USDC" : selectedToken');
    expect(src).toContain("assetBound ? amount : sendQuote?.walletDebitUsdc || amount");
  });

  it("chat-pay-wizard binds the symbol for non-USDC sends", () => {
    const src = readFileSync("src/features/chat/chat-pay-wizard.tsx", "utf8");
    expect(src).toContain('{ token: selectedToken }');
  });

  it("swap execute passes the sell token through to the approval binding", () => {
    const src = readFileSync("src/app/api/swap/execute/route.ts", "utf8");
    expect(src).toContain("actionToken: quote.sellToken");
  });

  it("all three send surfaces share sendAmountOk", () => {
    for (const file of [
      "src/app/api/send/crypto/route.ts",
      "src/app/api/send/fazer/route.ts",
      "src/app/api/send/quote/route.ts",
    ]) {
      const src = readFileSync(file, "utf8");
      expect(src, file).toContain("sendAmountOk");
    }
  });
});
