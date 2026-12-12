import { describe, expect, it } from "vitest";
import type { RelayerHealthStatus } from "./relayer-engine";
import { sendQuoteResponse, type SendQuoteResult } from "./send-quote";

const health: RelayerHealthStatus = {
  chainId: "arc",
  healthy: true,
  relayerAddress: "0x1234567890abcdef1234567890abcdef12345678",
  balanceWei: 1_000_000_000_000_000n,
  reservedWei: 42n,
  availableWei: 999_999_999_999_958n,
  requiredWithBufferWei: 250_000_000_000_000n,
  balanceUsd: 0.01,
};

const quote: SendQuoteResult = {
  chain: "arc",
  mode: "fazer",
  feeMode: "sponsored",
  arcSponsoredFree: true,
  arcQuota: { used: 1, limit: 50, remaining: 49, isFreeAvailable: true },
  walletBalanceUnits: "16640855289",
  walletBalanceUsdc: "16640.855289",
  inputAmountUnits: "100000000",
  inputAmountUsdc: "100",
  walletDebitUnits: "100000000",
  walletDebitUsdc: "100",
  recipientReceiveUnits: "100000000",
  recipientReceiveUsdc: "100",
  sourceGasFeeUnits: "0",
  sourceGasFeeUsdc: "0.00",
  platformFeeBps: 0,
  platformFeeUnits: "0",
  platformFeeUsdc: "0.00",
  totalFeeUnits: "0",
  totalFeeUsdc: "0.00",
  maxInputAmountUnits: "16640855289",
  maxInputAmountUsdc: "16640.855289",
  estimatedRelayerGasWei: "5250000000000",
  needsSolanaRecipientAta: false,
  relayerHealthy: true,
  relayerHealthStatus: health,
  treasuryAddress: null,
  canExecute: true,
  quoteToken: "tok",
};

describe("sendQuoteResponse", () => {
  it("drops relayerHealthStatus so the wire payload has no bigint fields", () => {
    const res = sendQuoteResponse(quote);
    expect("relayerHealthStatus" in res).toBe(false);
    // Regression: Response.json threw TypeError on the raw bigint fields.
    expect(() => JSON.stringify(res)).not.toThrow();
    const parsed = JSON.parse(JSON.stringify(res));
    expect(parsed.canExecute).toBe(true);
    expect(parsed.walletBalanceUsdc).toBe("16640.855289");
    expect(parsed.quoteToken).toBe("tok");
  });

  it("works when relayerHealthStatus is absent", () => {
    const noHealth = { ...quote };
    delete noHealth.relayerHealthStatus;
    const res = sendQuoteResponse(noHealth);
    expect(() => JSON.stringify(res)).not.toThrow();
  });

  it("does not mutate the server-side quote object", () => {
    sendQuoteResponse(quote);
    expect(quote.relayerHealthStatus).toBe(health);
  });
});
