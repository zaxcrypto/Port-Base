import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import {
  computeBridgeIntentNonce,
  computeEscrowDepositIntentNonce,
  computeEscrowPayIntentNonce,
  computeGatewayDepositIntentNonce,
  computeTransferIntentNonce,
} from "./usdc-auth";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const A = "0x1111111111111111111111111111111111111111" as Address;
const B = "0x2222222222222222222222222222222222222222" as Address;
const R = "0x3333333333333333333333333333333333333333" as Address;
const USDC_ARC = "0x3600000000000000000000000000000000000000" as Address;
const H = `0x${"44".repeat(32)}` as Hex;
const S = `0x${"55".repeat(32)}` as Hex;
const RECIP = `0x${"66".repeat(32)}` as Hex;

describe("Phase 3 intent-bound EIP-3009 nonces", () => {
  it("matches the Solidity bridge intent encoding", () => {
    expect(
      computeBridgeIntentNonce({
        router: R,
        chainId: 84532n,
        from: A,
        amount: 1000000n,
        fee: 1000n,
        destinationDomain: 7,
        mintRecipient: RECIP,
        maxFee: 2000n,
        minFinalityThreshold: 1000,
        hookDataHash: H,
        salt: S,
      }),
    ).toBe("0x6e2ed39c800b3edb281a014a45c9e02b65e2745534fee2e515964d7324482798");
  });

  it("matches the Solidity transfer and gateway deposit encodings", () => {
    expect(
      computeTransferIntentNonce({
        router: R,
        chainId: 84532n,
        from: A,
        to: B,
        amount: 1000000n,
        fee: 1000n,
        salt: S,
      }),
    ).toBe("0xaf354b540a3e793e11f560fab77d9132eab35fbf277f0b5d92a071c5fb04b1d2");
    expect(
      computeGatewayDepositIntentNonce({
        router: R,
        chainId: 84532n,
        depositor: A,
        amount: 1000000n,
        fee: 1000n,
        salt: S,
      }),
    ).toBe("0x6be91d205483f2ca5109525e3b8e9ecac06ed27b3c0d0de8fd34d01080888339");
  });

  it("matches the Solidity escrow pay and deposit encodings", () => {
    expect(
      computeEscrowPayIntentNonce({
        escrow: R,
        chainId: 5042002n,
        from: A,
        token: USDC_ARC,
        to: B,
        total: 1000000n,
        fee: 1000n,
        salt: S,
      }),
    ).toBe("0x53defdbf3b020a58a2ed3dc6c16d8b5e9b3dab1298662048630cb06334127d44");
    expect(
      computeEscrowDepositIntentNonce({
        escrow: R,
        chainId: 5042002n,
        from: A,
        token: USDC_ARC,
        total: 1000000n,
        fee: 1000n,
        recipient: RECIP,
        refundDelay: 86400n,
        salt: S,
      }),
    ).toBe("0x60c6b16ecef9ceb8d5e57c7c88a5f8270a5fe3a1c268b240bc5994b3b12eae1c");
  });

  it("changes when any protected intent field changes", () => {
    const base = {
      router: R,
      chainId: 84532n,
      from: A,
      to: B,
      amount: 1000000n,
      fee: 1000n,
      salt: S,
    };
    const original = computeTransferIntentNonce(base);
    expect(computeTransferIntentNonce({ ...base, to: A })).not.toBe(original);
    expect(computeTransferIntentNonce({ ...base, amount: 1000001n })).not.toBe(original);
    expect(computeTransferIntentNonce({ ...base, fee: 1001n })).not.toBe(original);
    expect(computeTransferIntentNonce({ ...base, salt: H })).not.toBe(original);
  });
});

describe("Phase 3 cross-mode isolation", () => {
  it("threads network mode through Solana bridge recipients, refunds, history, claims, and verification", () => {
    expect(src("src/app/api/bridge/burn/route.ts")).toContain("solanaAddressToUsdcAtaBytes32(recipient, mode)");
    const refund = src("src/app/api/refunds/claim/route.ts");
    expect(refund).toContain("networkModeFromRequest(request)");
    expect(refund.match(/visiblePayment\(database, user\.id, parsed\.data\.paymentId, mode\)/g)).toHaveLength(2);
    expect(src("src/lib/payments.ts")).toContain("visibleQuery(db, userId, mode)");
    expect(src("src/lib/claims.ts")).toContain("eq(wallets.networkMode, payments.networkMode)");
    const history = src("src/app/api/bridge/history/mint/route.ts");
    expect(history).toContain("eq(bridgeTransfers.networkMode, requestMode)");
    expect(history).toContain("const mode = requestMode");
    const verifyPassword = src("src/app/api/claim/verify-password/route.ts");
    expect(verifyPassword).toContain("networkModeFromRequest(request)");
    expect(verifyPassword).toContain("eq(payments.networkMode, networkMode)");
    expect(verifyPassword).toContain("networkMode,");
  });

  it("keeps cron mutation endpoints behind the strict bearer helper", () => {
    const gatewaySync = src("src/app/api/cron/gateway-sync/route.ts");
    expect(gatewaySync).toContain("cronAuthorized");
    expect(gatewaySync).not.toContain('process.env.NODE_ENV !== "production"');
    const bridgeMint = src("src/app/api/cron/bridge-mint/route.ts");
    expect(bridgeMint).toContain("cronAuthorized(auth, secret)");
    expect(bridgeMint).toContain("verifyQstashRequest(");
  });
});

describe("Phase 3 bridge recipient ownership", () => {
  it("validates the destination domain and binds the mint recipient to the caller", () => {
    const route = src("src/app/api/bridge/claim/route.ts");
    expect(route).toContain("message.length < 434");
    expect(route).toContain("Number.parseInt(message.slice(18, 26), 16)");
    expect(route).toContain("destinationDomain !== destCfg.domainId");
    expect(route).toContain("message.slice(370, 434)");
    expect(route).toContain("ensureWallet");
    expect(route).toContain("bridgeTransfers");
    expect(route).toContain("Bridge recipient does not belong to your account");
    expect(route).toContain("solanaAddressToUsdcAtaBytes32(solWallet.address, mode)");
  });
});

describe("Phase 3 financial accounting and idempotency", () => {
  it("does not roll back spend, gas, or transfer state after broadcast", () => {
    const route = src("src/app/api/send/fazer/route.ts");
    expect(route).toContain("let broadcasted = false");
    expect(route).toContain("onTxHash:");
    expect(route).toContain("broadcasted = true");
    expect(route).toContain("if (!broadcasted)");
    expect(route).toContain("fazer transfer post-broadcast accounting failure");
    expect(route).toContain("Transfer was broadcast but confirmation is still being reconciled");
  });

  it("rejects idempotency-key reuse with different crypto transfer parameters", () => {
    const route = src("src/app/api/send/crypto/route.ts");
    expect(route).toContain("replay.chain !== chain");
    expect(route).toContain("replay.amountUnits !== amountUnits");
    expect(route).toContain("Idempotency key already used with different transfer parameters");
  });

  it("serializes and strictly validates gateway deposit idempotency", () => {
    const route = src("src/app/api/gateway/deposit/route.ts");
    expect(route).toContain("user-gw-deposit:${user.id}:${networkMode}");
    expect(route).toContain("Idempotency key already used with different deposit parameters");
    expect(route).toContain("existing.amountUnits + existing.gasFeeUnits");
    expect(route).toContain("idempotencyKey: opIdempotencyKey");
    expect(src("src/db/schema.ts")).toContain("gateway_deposits_user_mode_idem_uidx");
  });

  it("serializes and strictly validates gateway mint idempotency and external burn intents", () => {
    const route = src("src/app/api/gateway/mint/route.ts");
    expect(route).toContain("user-gw-mint:${user.id}:${networkMode}");
    expect(route).toContain("Idempotency key already used with different mint parameters");
    expect(route).toContain("Gateway mint is already in progress");
    expect(route).toContain("idempotencyKey: opIdempotencyKey");
    expect(route).toContain("burnIntent and burnSignature must be provided together");
    expect(route).toContain("externalBurnIntentSchema.safeParse(burnIntent)");
    expect(route).toContain("spec.version === 1");
    expect(route).toContain("spec.sourceDomain === srcCfg.domainId");
    expect(route).toContain("spec.destinationDomain === dstCfg.domainId");
    expect(route).toContain("spec.value === receiveUnits.toString()");
    expect(route).toContain("sourceDepositor");
    expect(route).toContain("destinationRecipient");
    expect(route).toContain("buildGatewayBurnIntentTypedData");
    expect(src("src/db/schema.ts")).toContain("gateway_mints_user_mode_idem_uidx");
  });
});

describe("Phase 3 smart contract hardening", () => {
  it("restricts authorization execution to relayers in both contracts", () => {
    for (const rel of ["../../contracts/src/FazerGaslessRouter.sol", "../../contracts/src/DotsPayEscrow.sol"]) {
      const sol = src(rel);
      expect(sol).toContain("mapping(address => bool) public isRelayer");
      expect(sol).toContain("error UnauthorizedRelayer(address caller)");
      expect(sol).toContain("function setRelayer(");
      expect(sol).toContain("onlyOwner");
      expect(sol).toContain("RelayerUpdated");
    }
    const router = src("../../contracts/src/FazerGaslessRouter.sol");
    expect(router).toContain("bridgeWithAuthorization(BridgeParams calldata p)");
    expect(router).toContain("onlyRelayer");
    expect(router).toContain("transferWithAuthorizationFee(");
    expect(router).toContain("depositGatewayWithAuthorization(");
    const escrow = src("../../contracts/src/DotsPayEscrow.sol");
    expect(escrow).toContain("payWithAuthorization(");
    expect(escrow).toContain("depositWithAuthorization(");
  });

  it("binds the signed EIP-3009 nonce to immutable calldata intent fields", () => {
    const router = src("../../contracts/src/FazerGaslessRouter.sol");
    expect(router).toContain("BRIDGE_INTENT_TYPEHASH");
    expect(router).toContain("TRANSFER_INTENT_TYPEHASH");
    expect(router).toContain("GATEWAY_DEPOSIT_INTENT_TYPEHASH");
    expect(router).toContain("bridgeIntentNonce(");
    expect(router).toContain("transferIntentNonce(");
    expect(router).toContain("gatewayDepositIntentNonce(");
    expect(router).toContain("boundNonce, p.authSignature");
    const escrow = src("../../contracts/src/DotsPayEscrow.sol");
    expect(escrow).toContain("PAY_INTENT_TYPEHASH");
    expect(escrow).toContain("DEPOSIT_INTENT_TYPEHASH");
    expect(escrow).toContain("payIntentNonce(");
    expect(escrow).toContain("depositIntentNonce(");
    expect(escrow).toContain("bytes32 boundNonce =");
  });

  it("signs bound escrow nonces while passing the original salt in relayer calldata", () => {
    const circle = src("src/lib/circle.ts");
    expect(circle).toContain("const signedNonce = p.bindNonce(from, salt)");
    expect(circle).toContain("nonce: signedNonce");
    expect(circle).toContain("computeEscrowPayIntentNonce");
    expect(circle).toContain("computeEscrowDepositIntentNonce");
    expect(circle).toContain("auth.salt");
  });
});
