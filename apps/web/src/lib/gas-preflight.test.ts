import { describe, expect, it } from "vitest";
import { resolveGasPreflight } from "@/lib/gas-preflight";

const TREASURY = "0x1111111111111111111111111111111111111111" as const;

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    actionType: "swap" as const,
    spentTokenSymbol: "USDC",
    spentTokenDecimals: 6,
    spentTokenPriceUsd: 1,
    actionAmount: 10,
    spentTokenBalance: 100,
    userEthBalance: 0,
    ethPriceUsd: 2500,
    paymasterAvailable: true,
    paymasterEthBalance: 1,
    treasuryAddress: TREASURY as `0x${string}`,
    // The router now takes the live estimate as an input; tests pin it to the legacy constants
    // so the routing logic itself is what is under test. Swap is the default actionType here.
    estimatedGasEth: 0.000025,
    ...overrides,
  };
}

describe("resolveGasPreflight", () => {
  it("Tier 1: PAYMASTER_TOKEN_DEDUCT when paymaster live and token covers action plus fee", () => {
    const result = resolveGasPreflight(baseInput());
    expect(result.route).toBe("PAYMASTER_TOKEN_DEDUCT");
    expect(result.canExecute).toBe(true);
    expect(result.estimatedGasUsd).toBe("0.06");
    expect(result.gasFeeTokenAmount).not.toBeNull();
    expect(result.gasFeeTokenUnits).not.toBeNull();
    expect(BigInt(result.gasFeeTokenUnits!)).toBeGreaterThan(0n);
    expect(result.displayFee).toContain("USDC");
    expect(result.message).toBeNull();
  });

  it("Tier 1 falls through when token balance cannot cover action plus gas fee", () => {
    const result = resolveGasPreflight(baseInput({ spentTokenBalance: 10, actionAmount: 10, userEthBalance: 0.001 }));
    expect(result.route).toBe("USER_NATIVE_ETH");
    expect(result.canExecute).toBe(true);
    expect(result.gasFeeTokenUnits).toBeNull();
    expect(result.displayFee).toBe("~$0.06 ETH");
    expect(result.displayFee).not.toContain("(");
  });

  it("Tier 1 requires treasury, live paymaster, and a priced token", () => {
    expect(resolveGasPreflight(baseInput({ treasuryAddress: null })).route).not.toBe("PAYMASTER_TOKEN_DEDUCT");
    expect(resolveGasPreflight(baseInput({ paymasterAvailable: false })).route).not.toBe("PAYMASTER_TOKEN_DEDUCT");
    expect(resolveGasPreflight(baseInput({ spentTokenPriceUsd: 0 })).route).not.toBe("PAYMASTER_TOKEN_DEDUCT");
    expect(resolveGasPreflight(baseInput({ paymasterEthBalance: 0.000001 })).route).not.toBe("PAYMASTER_TOKEN_DEDUCT");
  });

  it("Tier 2: USER_NATIVE_ETH when ETH covers gas with margin", () => {
    const result = resolveGasPreflight(baseInput({ paymasterAvailable: false, userEthBalance: 0.00003 }));
    expect(result.route).toBe("USER_NATIVE_ETH");
    expect(result.canExecute).toBe(true);
    expect(result.message).toBeNull();
  });

  it("Tier 2 spending ETH itself requires action amount plus gas margin", () => {
    // 0.001 ETH balance, spending 0.001 ETH: needs 0.001 + 0.0000138 -> insufficient.
    const tight = resolveGasPreflight(baseInput({
      paymasterAvailable: false,
      spentTokenSymbol: "ETH",
      spentTokenDecimals: 18,
      spentTokenPriceUsd: 2500,
      actionAmount: 0.001,
      spentTokenBalance: 0.001,
      userEthBalance: 0.001,
    }));
    expect(tight.route).toBe("INSUFFICIENT_GAS");
    // A balance that covers both passes.
    const covered = resolveGasPreflight(baseInput({
      paymasterAvailable: false,
      spentTokenSymbol: "ETH",
      spentTokenDecimals: 18,
      spentTokenPriceUsd: 2500,
      actionAmount: 0.001,
      spentTokenBalance: 0.002,
      userEthBalance: 0.002,
    }));
    expect(covered.route).toBe("USER_NATIVE_ETH");
  });

  it("Tier 3: INSUFFICIENT_GAS when neither tier can execute", () => {
    const result = resolveGasPreflight(baseInput({ paymasterAvailable: false, userEthBalance: 0 }));
    expect(result.route).toBe("INSUFFICIENT_GAS");
    expect(result.canExecute).toBe(false);
    expect(result.message).toContain("Not enough ETH on Base");
    expect(result.message).toContain("Add ETH on Base");
    expect(result.displayFee).toContain("ETH");
  });

  it("estimatedGasUsd floors at $0.01 and uses 2 decimals", () => {
    const cheap = resolveGasPreflight(baseInput({ ethPriceUsd: 100, paymasterAvailable: false, userEthBalance: 0 }));
    // 0.000025 * 100 = 0.0025 -> floored to 0.01
    expect(cheap.estimatedGasUsd).toBe("0.01");
    const standard = resolveGasPreflight(baseInput({ paymasterAvailable: false, userEthBalance: 0 }));
    // 0.000025 * 2500 = 0.0625 -> 0.06
    expect(standard.estimatedGasUsd).toBe("0.06");
  });

  it("send action passes its own smaller live estimate through", () => {
    const send = resolveGasPreflight(baseInput({ actionType: "send", paymasterAvailable: false, userEthBalance: 0, estimatedGasEth: 0.000008 }));
    expect(send.estimatedGasEth).toBe("0.000008");
    expect(send.estimatedGasUsd).toBe("0.02");
  });

  it("Tier 1 falls back to USDC gas deduction when selling 100% of a stock while holding USDC", () => {
    const result = resolveGasPreflight(baseInput({
      spentTokenSymbol: "NFLX",
      spentTokenDecimals: 8,
      spentTokenPriceUsd: 1200,
      actionAmount: 0.00166,
      spentTokenBalance: 0.00166,
      usdcBalance: 0.09,
    }));
    expect(result.route).toBe("PAYMASTER_TOKEN_DEDUCT");
    expect(result.canExecute).toBe(true);
    expect(result.gasFeeTokenSymbol).toBe("USDC");
    expect(result.displayFee).toContain("USDC");
    expect(BigInt(result.gasFeeTokenUnits!)).toBeGreaterThan(0n);
  });

  it("Tier 1 prefers the spent token itself when its balance covers action plus fee", () => {
    const result = resolveGasPreflight(baseInput({
      spentTokenSymbol: "NFLX",
      spentTokenDecimals: 8,
      spentTokenPriceUsd: 1200,
      actionAmount: 0.001,
      spentTokenBalance: 0.5,
      usdcBalance: 50,
    }));
    expect(result.route).toBe("PAYMASTER_TOKEN_DEDUCT");
    expect(result.gasFeeTokenSymbol).toBe("NFLX");
  });

  it("USDC fallback never applies when the spent token IS USDC or USDC is insufficient", () => {
    const usdcSpent = resolveGasPreflight(baseInput({ usdcBalance: 100, spentTokenBalance: 0, actionAmount: 10, userEthBalance: 0 }));
    expect(usdcSpent.route).not.toBe("PAYMASTER_TOKEN_DEDUCT");
    const emptyUsdc = resolveGasPreflight(baseInput({
      spentTokenSymbol: "NFLX",
      spentTokenDecimals: 8,
      spentTokenPriceUsd: 1200,
      actionAmount: 0.00166,
      spentTokenBalance: 0.00166,
      usdcBalance: 0,
      userEthBalance: 0,
    }));
    expect(emptyUsdc.route).toBe("INSUFFICIENT_GAS");
  });
});

describe('probePaymasterAvailability fail-closed contract', () => {
  it('treats -32002 org-disabled and -32602 invalid-params answers as unavailable', async () => {
    const { probePaymasterAvailability } = await import('@/lib/gas-preflight');
    const originalUrl = process.env.CDP_PAYMASTER_URL;
    process.env.CDP_PAYMASTER_URL = 'https://paymaster.test/rpc';
    const originalFetch = globalThis.fetch;
    try {
      for (const code of [-32002, -32602]) {
        globalThis.fetch = async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code, message: 'err' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }) as Response;
        // reset the 60s probe cache between iterations by waiting for a fresh module state:
        // the cache is module-level, so force expiry via direct probe calls and assert the
        // fail-closed contract on the fresh answer each time.
        const available = await probePaymasterAvailability();
        expect(available).toBe(false);
      }
      // a clean result answer is the ONLY available answer
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { paymasterAndData: '0x' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }) as Response;
      expect(await probePaymasterAvailability()).toBe(true);
      // HTTP-level failure also fails closed
      globalThis.fetch = async () => new Response('oops', { status: 500 }) as Response;
      expect(await probePaymasterAvailability()).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalUrl === undefined) delete process.env.CDP_PAYMASTER_URL;
      else process.env.CDP_PAYMASTER_URL = originalUrl;
    }
  });

  it('is unavailable without a configured paymaster URL', async () => {
    const { probePaymasterAvailability } = await import('@/lib/gas-preflight');
    const originalUrl = process.env.CDP_PAYMASTER_URL;
    delete process.env.CDP_PAYMASTER_URL;
    try {
      expect(await probePaymasterAvailability()).toBe(false);
    } finally {
      if (originalUrl !== undefined) process.env.CDP_PAYMASTER_URL = originalUrl;
    }
  });
});
