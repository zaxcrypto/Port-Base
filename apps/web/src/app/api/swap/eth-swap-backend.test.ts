import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeFunctionData, erc20Abi, zeroAddress, type Address, type Hex } from "viem";
import { BASE_ETH_ADDRESS, BASE_USDC_ADDRESS, ZEROX_NATIVE_ETH_ADDRESS } from "@/lib/swap";
import { LIFI_DIAMOND_BASE } from "@/lib/swap-allowlist";

const USER_ID = "usr_eth_swap_test";
const SMART_ACCOUNT = "0x1111111111111111111111111111111111111111" as Address;
const TREASURY = "0x9999999999999999999999999999999999999999" as Address;
const TSLA_ADDRESS = "0xb200000000000000000000000f48D2A73f793748" as Address;

const state = vi.hoisted(() => ({
  mockMode: false,
  ethPrice: 3000,
  readContract: vi.fn(),
  getBalance: vi.fn(),
  call: vi.fn(),
  sendCdpSponsoredCalls: vi.fn(),
  computeLiveGasPreflight: vi.fn(),
  isPaymasterSponsorshipLive: vi.fn(),
  sponsorSmartAccountGasFromRelayer: vi.fn(),
  authorizeAndReserveSpend: vi.fn(),
  releaseReservedSpend: vi.fn(),
  envelopeUnitPriceUsd: vi.fn(),
  claimSwapQuoteJti: vi.fn(),
  isSwapQuoteJtiUsed: vi.fn(),
  invalidateBaseBalanceCache: vi.fn(),
  dbInsertValues: vi.fn(),
  dbUpdateSet: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, connection: vi.fn(async () => undefined) };
});

vi.mock("@/lib/api/mocks", () => ({
  mockMode: () => state.mockMode,
}));

vi.mock("@/lib/geo-compliance", () => ({
  checkRwaGeoCompliance: () => null,
}));

vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => ({ id: USER_ID, email: "test@fazer.pro" })),
}));

vi.mock("@/lib/app-lock", () => ({
  requireAppLockReadAccess: vi.fn(async () => null),
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: vi.fn(async () => null),
  clientIp: () => "127.0.0.1",
}));

vi.mock("@/lib/auth", () => ({
  authEnv: () => ({ BETTER_AUTH_URL: "https://fazer.pro" }),
}));

vi.mock("@/lib/mfa", () => ({
  verifyTwoFactorStepUp: vi.fn(async () => ({ ok: true, method: "passkey" })),
}));

vi.mock("@/lib/notifications", () => ({
  notifySafe: vi.fn(async () => undefined),
}));

vi.mock("@/lib/incoming-deposit", () => ({
  syncBaseUsdcWatermarkSilent: vi.fn(async () => undefined),
}));

vi.mock("@/lib/wallet-events", () => ({
  emitWalletBalanceEvent: vi.fn(),
}));

vi.mock("@/lib/base-balances", () => ({
  invalidateBaseBalanceCache: state.invalidateBaseBalanceCache,
}));

vi.mock("@/lib/gas-preflight", () => ({
  computeLiveGasPreflight: state.computeLiveGasPreflight,
  reportGasEstimateDrift: vi.fn(),
  isPaymasterSponsorshipLive: state.isPaymasterSponsorshipLive,
}));

vi.mock("@/lib/spend-pricing", () => ({
  envelopeUnitPriceUsd: state.envelopeUnitPriceUsd,
  PriceUnavailableError: class PriceUnavailableError extends Error {},
}));

vi.mock("@/lib/outbound-spend", () => ({
  authorizeAndReserveSpend: state.authorizeAndReserveSpend,
  releaseReservedSpend: state.releaseReservedSpend,
  spendFailureResponse: vi.fn(() => Response.json({ error: { code: "APPROVAL_REQUIRED", message: "Approval required" } }, { status: 403 })),
}));

vi.mock("@/lib/tokenized-stock-feed", () => ({
  getCachedEthUsdPrice: vi.fn(async () => state.ethPrice),
  coinbaseTokenizedStocks: vi.fn(async () => [
    { symbol: "TSLAc", contract_address: TSLA_ADDRESS, nav_price: 400, decimals: 8, total_supply: 1000 },
  ]),
  tokenizedStockMarketPrices: vi.fn(async () => new Map([["TSLA", 400]])),
}));

vi.mock("@/lib/cdp", () => ({
  encodeErc20Approve: (spender: Address, amount: bigint) =>
    encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
  encodeErc20Transfer: (to: Address, amount: bigint) =>
    encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
  getBaseMainnetClient: () => ({
    readContract: state.readContract,
    getBalance: state.getBalance,
    call: state.call,
  }),
  getOrCreateCdpSmartAccount: vi.fn(async () => ({ smartAccountAddress: SMART_ACCOUNT })),
  isCdpConfigured: () => true,
  sendCdpSponsoredCalls: state.sendCdpSponsoredCalls,
  sponsorSmartAccountGasFromRelayer: state.sponsorSmartAccountGasFromRelayer,
}));

vi.mock("@/lib/swap-quote-token", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/swap-quote-token")>();
  return {
    ...actual,
    isSwapQuoteJtiUsed: state.isSwapQuoteJtiUsed,
    claimSwapQuoteJti: state.claimSwapQuoteJti,
    pruneExpiredSwapQuoteJtis: vi.fn(async () => 0),
  };
});

vi.mock("@/db/client", () => ({
  ensureDbWarm: vi.fn(async () => undefined),
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ address: SMART_ACCOUNT, username: "tester" }],
        }),
      }),
    }),
    insert: () => ({
      values: (vals: unknown) => {
        state.dbInsertValues(vals);
        return {
          onConflictDoNothing: () => ({
            returning: async () => [{ id: "gate_1" }],
          }),
          catch: async () => undefined,
        };
      },
    }),
    update: () => ({
      set: (vals: unknown) => {
        state.dbUpdateSet(vals);
        return {
          where: () => ({
            catch: async () => undefined,
          }),
        };
      },
    }),
    delete: () => ({
      where: () => ({
        catch: async () => undefined,
      }),
    }),
  }),
}));

import { GET as quoteGET } from "./quote/route";
import { POST as executePOST } from "./execute/route";
import { signSwapQuotePayload } from "@/lib/swap-quote-token";
import { mockEthBalanceNumber, mockBalanceUnits } from "@/mocks/ledger";

const LIFI_TX_DATA = "0x12345678" as Hex;

function quoteReq(params: Record<string, string>, mode = "mainnet") {
  const qs = new URLSearchParams(params).toString();
  return new Request(`https://fazer.pro/api/swap/quote?${qs}`, {
    headers: { "x-fazer-network-mode": mode },
  });
}

function executeReq(body: Record<string, unknown>, mode = "mainnet") {
  return new Request("https://fazer.pro/api/swap/execute", {
    method: "POST",
    headers: { "content-type": "application/json", "x-fazer-network-mode": mode },
    body: JSON.stringify(body),
  });
}

function lifiQuoteResponse(opts: {
  toAmount: string;
  toAmountMin?: string;
  approvalAddress?: string;
  value?: string;
  steps?: Array<{
    type?: string;
    tool?: string;
    toolDetails?: { name?: string };
    action?: { fromToken?: { symbol?: string }; toToken?: { symbol?: string } };
  }>;
}) {
  return new Response(
    JSON.stringify({
      tool: "fly",
      toolDetails: { name: "Fly" },
      includedSteps: opts.steps ?? [
        {
          type: "swap",
          tool: "fly",
          toolDetails: { name: "Fly" },
          action: { fromToken: { symbol: "USDC" }, toToken: { symbol: "ETH" } },
        },
      ],
      estimate: {
        toAmount: opts.toAmount,
        toAmountMin: opts.toAmountMin ?? opts.toAmount,
        approvalAddress: opts.approvalAddress ?? LIFI_DIAMOND_BASE,
        gasCosts: [{ amountUSD: "0.0056" }],
      },
      transactionRequest: {
        to: LIFI_DIAMOND_BASE,
        data: LIFI_TX_DATA,
        value: opts.value ?? "0x0",
        gasLimit: "400000",
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("ETH swap backend integration", () => {
  const fetchMock = vi.fn();
  const prevSecret = process.env.CLAIM_LINK_SECRET;
  const prevZeroXKey = process.env.ZEROX_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    process.env.CLAIM_LINK_SECRET = "test-swap-quote-secret-32chars!!";
    process.env.ZEROX_API_KEY = "test-0x-key";
    state.mockMode = false;
    state.ethPrice = 3000;
    state.isSwapQuoteJtiUsed.mockResolvedValue(false);
    state.claimSwapQuoteJti.mockResolvedValue(true);
    state.authorizeAndReserveSpend.mockResolvedValue({ ok: true, reserved: true, dayUtc: "2026-12-20" });
    state.releaseReservedSpend.mockResolvedValue(undefined);
    state.envelopeUnitPriceUsd.mockResolvedValue(3000);
    state.isPaymasterSponsorshipLive.mockResolvedValue(true);
    state.call.mockResolvedValue("0x");
    state.sendCdpSponsoredCalls.mockResolvedValue({ userOpHash: "0xabc", txHash: "0x" + "1".repeat(64), sponsored: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (prevSecret === undefined) delete process.env.CLAIM_LINK_SECRET;
    else process.env.CLAIM_LINK_SECRET = prevSecret;
    if (prevZeroXKey === undefined) delete process.env.ZEROX_API_KEY;
    else process.env.ZEROX_API_KEY = prevZeroXKey;
  });

  it("quotes USDC -> ETH with zeroAddress for LI.FI and 0x native sentinel for 0x", async () => {
    fetchMock.mockImplementation(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "li.quest") {
        expect(url.searchParams.get("fromToken")).toBe(BASE_USDC_ADDRESS);
        expect(url.searchParams.get("toToken")).toBe(BASE_ETH_ADDRESS);
        return lifiQuoteResponse({ toAmount: "1000000000000000", toAmountMin: "995000000000000" });
      }
      if (url.hostname === "api.0x.org") {
        expect(url.searchParams.get("sellToken")).toBe(BASE_USDC_ADDRESS);
        expect(url.searchParams.get("buyToken")).toBe(ZEROX_NATIVE_ETH_ADDRESS);
        return new Response(JSON.stringify({ buyAmount: "900000000000000", liquidityAvailable: true }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url.toString()}`);
    });

    const res = await quoteGET(quoteReq({ sellToken: "USDC", buyToken: "ETH", sellAmount: "3" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.quote.sellToken).toBe("USDC");
    expect(body.quote.buyToken).toBe("ETH");
    expect(body.quote.buyAmount).toBe("0.001");
    expect(body.quote.sellUsd).toBe("3.00");
    expect(body.quote.buyUsd).toBe("3.00");
    expect(body.quote.quoteToken).toContain(".");
  });

  it("quotes ETH -> USDC with wei amounts, accepts 10-dec ETH, rejects >18 dec and dust", async () => {
    fetchMock.mockImplementation(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "li.quest") {
        expect(url.searchParams.get("fromToken")).toBe(BASE_ETH_ADDRESS);
        expect(url.searchParams.get("toToken")).toBe(BASE_USDC_ADDRESS);
        // Gross 0.0012345678 ETH (1234567800000000 wei) minus 0.05% Fazer fee (617283900000 wei).
        expect(url.searchParams.get("fromAmount")).toBe("1233950516100000");
        return lifiQuoteResponse({
          toAmount: "3700000",
          approvalAddress: zeroAddress,
          value: "1233950516100000",
          steps: [{ type: "swap", tool: "fly", toolDetails: { name: "Fly" }, action: { fromToken: { symbol: "ETH" }, toToken: { symbol: "USDC" } } }],
        });
      }
      if (url.hostname === "api.0x.org") {
        expect(url.searchParams.get("sellToken")).toBe(ZEROX_NATIVE_ETH_ADDRESS);
        expect(url.searchParams.get("buyToken")).toBe(BASE_USDC_ADDRESS);
        return new Response(JSON.stringify({ buyAmount: "3600000", liquidityAvailable: true }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url.toString()}`);
    });

    const okRes = await quoteGET(quoteReq({ sellToken: "ETH", buyToken: "USDC", sellAmount: "0.0012345678" }));
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.quote.buyAmount).toBe("3.7");

    const tooManyDec = await quoteGET(quoteReq({ sellToken: "ETH", buyToken: "USDC", sellAmount: "0.1234567890123456789" }));
    expect(tooManyDec.status).toBe(400);

    const dustRes = await quoteGET(quoteReq({ sellToken: "ETH", buyToken: "USDC", sellAmount: "0.000003" }));
    expect(dustRes.status).toBe(422);
    const dustBody = await dustRes.json();
    expect(dustBody.error.code).toBe("BELOW_MIN_SWAP");
  });

  it("strips Integrator Fee self-loops from TSLAc -> USDC route JSON", async () => {
    delete process.env.ZEROX_API_KEY;
    fetchMock.mockResolvedValue(
      lifiQuoteResponse({
        toAmount: "7950000",
        steps: [
          {
            type: "protocol",
            tool: "feeCollection",
            toolDetails: { name: "Integrator Fee" },
            action: { fromToken: { symbol: "TSLAc" }, toToken: { symbol: "TSLAc" } },
          },
          {
            type: "swap",
            tool: "fly",
            toolDetails: { name: "Fly" },
            action: { fromToken: { symbol: "TSLAc" }, toToken: { symbol: "USDC" } },
          },
        ],
      }),
    );

    const res = await quoteGET(quoteReq({ sellToken: "TSLA", buyToken: "USDC", sellAmount: "0.02" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.quote.route.path).toEqual(["TSLAc", "USDC"]);
    expect(body.quote.route.sources).toEqual(["Fly"]);
    expect(body.quote.route.display).toBe("TSLAc → USDC via Fly (Jumper)");
  });

  it("serializes cleanly (no BigInt 503) when 0x wins the quote over LI.FI", async () => {
    fetchMock.mockImplementation(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "li.quest") {
        return lifiQuoteResponse({ toAmount: "3500000" });
      }
      if (url.hostname === "api.0x.org") {
        return new Response(
          JSON.stringify({
            buyAmount: "3800000",
            liquidityAvailable: true,
            route: {
              fills: [{ source: "Aerodrome" }],
              tokens: [{ symbol: "ETH" }, { symbol: "ETH" }, { symbol: "USDC" }],
            },
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url.toString()}`);
    });

    const res = await quoteGET(quoteReq({ sellToken: "ETH", buyToken: "USDC", sellAmount: "0.001" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.quote.provider).toBe("0x");
    expect(body.quote.buyAmount).toBe("3.8");
    expect(body.quote.buyAmountRaw).toBeUndefined();
    expect(body.quote.route.path).toEqual(["ETH", "USDC"]);
  });

  it("quotes ETH -> TSLAc and TSLAc -> ETH cleanly", async () => {
    delete process.env.ZEROX_API_KEY;
    fetchMock.mockImplementation(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.searchParams.get("fromToken") === BASE_ETH_ADDRESS) {
        return lifiQuoteResponse({
          toAmount: "1500000",
          steps: [{ type: "swap", tool: "fly", toolDetails: { name: "Fly" }, action: { fromToken: { symbol: "ETH" }, toToken: { symbol: "TSLAc" } } }],
        });
      }
      return lifiQuoteResponse({
        toAmount: "2600000000000000",
        steps: [{ type: "swap", tool: "fly", toolDetails: { name: "Fly" }, action: { fromToken: { symbol: "TSLAc" }, toToken: { symbol: "ETH" } } }],
      });
    });

    const buyStock = await quoteGET(quoteReq({ sellToken: "ETH", buyToken: "TSLA", sellAmount: "0.002" }));
    expect(buyStock.status).toBe(200);
    expect((await buyStock.json()).quote.buyToken).toBe("TSLA");

    const sellStock = await quoteGET(quoteReq({ sellToken: "TSLA", buyToken: "ETH", sellAmount: "0.02" }));
    expect(sellStock.status).toBe(200);
    expect((await sellStock.json()).quote.buyToken).toBe("ETH");
  });

  it("executes USDC -> ETH with approve, lifiSwap(value 0), and USDC fee transfer", async () => {
    delete process.env.ZEROX_API_KEY;
    state.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => {
      if (functionName === "balanceOf") return 10_000_000n;
      if (functionName === "allowance") return 0n;
      return 0n;
    });
    state.computeLiveGasPreflight.mockResolvedValue({
      route: "PAYMASTER_TOKEN_DEDUCT",
      canExecute: true,
      estimatedGasEth: "0.00001",
      estimatedGasUsd: "0.03",
      gasFeeTokenAmount: "0.03",
      gasFeeTokenUnits: "30000",
      gasFeeTokenSymbol: "USDC",
      displayFee: "~$0.03 (0.03 USDC)",
      message: null,
      treasuryAddress: TREASURY,
    });
    fetchMock.mockResolvedValue(lifiQuoteResponse({ toAmount: "1000000000000000", value: "0x0" }));

    const token = signSwapQuotePayload({
      v: 1,
      userId: USER_ID,
      jti: "jti_usdc_to_eth",
      sellToken: "USDC",
      buyToken: "ETH",
      sellAmount: "3",
      buyAmount: "0.001",
      slippageBps: 50,
      provider: "lifi",
      exp: Date.now() + 60_000,
    });
    const res = await executePOST(executeReq({ quoteToken: token, idempotencyKey: "11111111-1111-4111-8111-111111111111", gasRoute: "PAYMASTER_TOKEN_DEDUCT" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.buyToken).toBe("ETH");
    expect(body.buyAmount).toBe("0.001");
    expect(state.sendCdpSponsoredCalls).toHaveBeenCalledTimes(1);
    const calls = state.sendCdpSponsoredCalls.mock.calls[0][0].calls as Array<{ to: Address; value?: bigint }>;
    expect(calls).toHaveLength(3);
    expect(calls[0].to.toLowerCase()).toBe(BASE_USDC_ADDRESS.toLowerCase());
    expect(calls[1].to.toLowerCase()).toBe(LIFI_DIAMOND_BASE);
    expect(calls[1].value).toBe(0n);
    expect(calls[2].to.toLowerCase()).toBe(BASE_USDC_ADDRESS.toLowerCase());
    expect(state.invalidateBaseBalanceCache).toHaveBeenCalledWith(SMART_ACCOUNT);
  });

  it("executes native ETH -> USDC using getBalance, skipping approve, sending single value call", async () => {
    delete process.env.ZEROX_API_KEY;
    const sellWei = 1_000_000_000_000_000n;
    state.getBalance.mockResolvedValue(5_000_000_000_000_000n);
    state.computeLiveGasPreflight.mockResolvedValue({
      route: "USER_NATIVE_ETH",
      canExecute: true,
      estimatedGasEth: "0.00001",
      estimatedGasUsd: "0.03",
      gasFeeTokenAmount: null,
      gasFeeTokenUnits: null,
      gasFeeTokenSymbol: null,
      displayFee: "~$0.03 ETH",
      message: null,
      treasuryAddress: TREASURY,
    });
    const netSellWei = 999_500_000_000_000n;
    const platformFeeWei = 500_000_000_000n;
    expect(netSellWei + platformFeeWei).toBe(sellWei);
    fetchMock.mockResolvedValue(
      lifiQuoteResponse({
        toAmount: "3000000",
        approvalAddress: zeroAddress,
        value: netSellWei.toString(),
        steps: [{ type: "swap", tool: "fly", toolDetails: { name: "Fly" }, action: { fromToken: { symbol: "ETH" }, toToken: { symbol: "USDC" } } }],
      }),
    );

    const token = signSwapQuotePayload({
      v: 1,
      userId: USER_ID,
      jti: "jti_eth_to_usdc",
      sellToken: "ETH",
      buyToken: "USDC",
      sellAmount: "0.001",
      buyAmount: "3",
      slippageBps: 50,
      provider: "lifi",
      exp: Date.now() + 60_000,
    });
    const res = await executePOST(executeReq({ quoteToken: token, idempotencyKey: "22222222-2222-4222-8222-222222222222", gasRoute: "USER_NATIVE_ETH" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sellToken).toBe("ETH");
    expect(body.buyToken).toBe("USDC");
    expect(state.getBalance).toHaveBeenCalledWith({ address: SMART_ACCOUNT });
    expect(state.readContract).not.toHaveBeenCalled();
    expect(state.call).toHaveBeenCalledWith(expect.objectContaining({ account: SMART_ACCOUNT, to: LIFI_DIAMOND_BASE, value: netSellWei }));
    const sent = state.sendCdpSponsoredCalls.mock.calls[0][0];
    expect(sent.gasRoute).toBe("USER_NATIVE_ETH");
    expect(sent.calls).toHaveLength(2);
    expect(sent.calls[0].to.toLowerCase()).toBe(LIFI_DIAMOND_BASE);
    expect(sent.calls[0].value).toBe(netSellWei);
    expect(sent.calls[1].to.toLowerCase()).toBe(TREASURY.toLowerCase());
    expect(sent.calls[1].value).toBe(platformFeeWei);
  });

  it("rejects ETH -> USDC when native balance is insufficient without submitting any call", async () => {
    state.getBalance.mockResolvedValue(500_000_000_000_000n);
    const token = signSwapQuotePayload({
      v: 1,
      userId: USER_ID,
      jti: "jti_eth_low",
      sellToken: "ETH",
      buyToken: "USDC",
      sellAmount: "0.001",
      buyAmount: "3",
      slippageBps: 50,
      provider: "lifi",
      exp: Date.now() + 60_000,
    });
    const res = await executePOST(executeReq({ quoteToken: token, idempotencyKey: "33333333-3333-4333-8333-333333333333" }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("INSUFFICIENT_BALANCE");
    expect(state.sendCdpSponsoredCalls).not.toHaveBeenCalled();
  });

  it("executes USDC -> ETH and ETH -> USDC in mock mode updating the shared mock ledger", async () => {
    state.mockMode = true;
    const ethBefore = mockEthBalanceNumber();
    const usdcBefore = Number(mockBalanceUnits()) / 1_000_000;

    const buyEthToken = signSwapQuotePayload({
      v: 1,
      userId: USER_ID,
      jti: "jti_mock_buy_eth",
      sellToken: "USDC",
      buyToken: "ETH",
      sellAmount: "3",
      buyAmount: "0.001",
      slippageBps: 50,
      exp: Date.now() + 60_000,
    });
    const res1 = await executePOST(executeReq({ quoteToken: buyEthToken }));
    expect(res1.status).toBe(200);
    expect(mockEthBalanceNumber()).toBeCloseTo(ethBefore + 0.001, 6);
    expect(Number(mockBalanceUnits()) / 1_000_000).toBeCloseTo(usdcBefore - 3, 5);

    const sellEthToken = signSwapQuotePayload({
      v: 1,
      userId: USER_ID,
      jti: "jti_mock_sell_eth",
      sellToken: "ETH",
      buyToken: "USDC",
      sellAmount: "0.001",
      buyAmount: "3",
      slippageBps: 50,
      exp: Date.now() + 60_000,
    });
    const res2 = await executePOST(executeReq({ quoteToken: sellEthToken }));
    expect(res2.status).toBe(200);
    expect(mockEthBalanceNumber()).toBeCloseTo(ethBefore, 6);
    expect(Number(mockBalanceUnits()) / 1_000_000).toBeCloseTo(usdcBefore, 5);
  });
});
