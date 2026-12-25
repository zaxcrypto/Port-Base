import { after } from "next/server";
import { parseUnits, zeroAddress, type Address } from "viem";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { payments, wallets } from "@/db/schema";
import { sendRequest, type SendResponse } from "@/lib/api/contract";
import { mockMode, mockSend } from "@/lib/api/mocks";
import { releaseArcDailySlot, reserveArcDailySlot } from "@/lib/arc-quota";
import { parseUsdc } from "@/lib/chain";
import { parseAssetUnits } from "@/lib/parse-asset-units";
import { sendReceiptFees } from "@/lib/fee-display";
import { splitSendAmount } from "@/lib/fees";
import { readChainBalances } from "@/lib/cctp";
import { processAndSyncPayment } from "@/lib/claim-bridge";
import { apiError, badRequest, mockResponse, guarded } from "@/lib/http";
import { verifyTwoFactorStepUp } from "@/lib/mfa";
import { networkModeFromRequest } from "@/lib/network-mode";
import { createPayment, toPaymentResponse } from "@/lib/payments";
import { isPlatformClaimConfigured } from "@/lib/platform-services";
import { isPlatformTemporarilyDisabled, PLATFORM_NAMES } from "@/lib/platforms";
import { paymentView, sendDeps } from "@/lib/send-deps";
import { envelopeUnitPriceUsd, PriceUnavailableError } from "@/lib/spend-pricing";

import { catalogSeedShape } from "@/lib/tokenized-stock-catalog-server";
import { sendErrorResponse } from "@/lib/send-errors";
import { recordAppLockActivity, requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { requireMainnetBetaAccess } from "@/lib/beta-access";
import { limitRequest } from "@/lib/rate-limit";

/**
 * Send USDC to a social account (X, GitHub, Discord, Telegram, Google). Records the payment
 * (idempotently, under the sender's lock), answers at once with it as pending, then submits it to Circle
 * and syncs on-chain settlement after the response.
 * Body: `sendRequest`.
 * Response: `sendResponse`; follow GET /api/payments/[id] to its final state.
 */
async function handlePost(request: Request) {
  const mocked = mockMode();
  const user = mocked ? null : await requireUser();
  if (user instanceof Response) return user;
  const requestMode = networkModeFromRequest(request);
  if (user) {
    // Mainnet outbound transfers stay closed during private beta until an invite code passes;
    // testnet sends are open to every signed-in user.
    if (requestMode === "mainnet") {
      const betaBlock = await requireMainnetBetaAccess(db(), user);
      if (betaBlock) return betaBlock;
    }
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;
    const limited = await limitRequest(`send:${user.id}`, 20);
    if (limited) return limited;
  }

  const mode = requestMode;
  const parsed = sendRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  if (mocked || !user) return mockResponse(mockSend(parsed.data));

  const mfa = await verifyTwoFactorStepUp(request, {
    userId: user.id,
    actionScope: "send",
    isInternal: true,
  });
  if (!mfa.ok) return mfa.response;

  if (isPlatformTemporarilyDisabled(parsed.data.platform)) {
    return apiError(
      400,
      "BAD_REQUEST",
      `${PLATFORM_NAMES[parsed.data.platform]} payments are temporarily disabled.`,
    );
  }
  if (!isPlatformClaimConfigured(parsed.data.platform)) {
    return apiError(
      503,
      "SERVICE_UNAVAILABLE",
      `${PLATFORM_NAMES[parsed.data.platform]} claiming isn't configured yet, so payments are paused to keep funds safe.`,
    );
  }

  // Asset resolution: absent/"USDC" keeps the byte-identical USDC path; anything else is a Base
  // mainnet multi-asset send (native ETH or a live B20 stock) priced into the USDC daily envelope.
  const tokenSymbol = parsed.data.token?.trim().toUpperCase();
  let asset: { symbol: string; tokenAddress: Address; decimals: number } | undefined;
  let spendEnvelopeUnits: bigint | undefined;
  let typedTotalUnits: bigint;
  if (!tokenSymbol || tokenSymbol === "USDC") {
    typedTotalUnits = parseUsdc(parsed.data.amount);
  } else {
    if (mode !== "mainnet") return apiError(400, "BAD_REQUEST", "Only USDC is available here.");
    // Catalog-driven resolution: every live positive-supply B20 stock, not just the legacy seeds.
    // The createPayment layer re-validates identity and enforces issuer pause + routing policy,
    // so this layer only shapes decimals and the spend envelope.
    const shape = tokenSymbol === "ETH" ? null : catalogSeedShape(tokenSymbol);
    const live =
      tokenSymbol === "ETH"
        ? { tokenAddress: zeroAddress as Address, decimals: 18 }
        : shape
          ? { tokenAddress: shape.contractAddress as Address, decimals: shape.decimals }
          : null;
    if (!live) return apiError(400, "BAD_REQUEST", "Unsupported token");
    try {
      typedTotalUnits = parseAssetUnits(parsed.data.amount, live.decimals);
    } catch {
      return apiError(400, "BAD_REQUEST", "Invalid amount");
    }
    asset = { symbol: tokenSymbol, ...live };
    // Same valuation rule as direct asset sends, priced conservatively; a price read that fails
    // fails closed with 503 before anything is reserved or sent.
    let unitPriceUsd: number;
    try {
      unitPriceUsd = await envelopeUnitPriceUsd(tokenSymbol);
    } catch (err) {
      if (err instanceof PriceUnavailableError) {
        return apiError(503, "SERVICE_UNAVAILABLE", "Price unavailable, try again");
      }
      throw err;
    }
    spendEnvelopeUnits = parseUnits((Number(parsed.data.amount) * unitPriceUsd).toFixed(6), 6);
  }
  let effectiveTotalUnits = typedTotalUnits;
  let extraGasFeeUnits = 0n;
  let platformFeeUnits: bigint | undefined;
  let reservedArcDay: string | null = null;

  // Replay check before consuming one of the user's 50 daily free Arc slots
  const [existing] = await db()
    .select({ id: payments.id, amountUnits: payments.amountUnits, feeUnits: payments.feeUnits })
    .from(payments)
    .where(and(eq(payments.senderUserId, user.id), eq(payments.networkMode, mode), eq(payments.idempotencyKey, parsed.data.idempotencyKey)))
    .limit(1);

  if (!existing && typedTotalUnits > 0n && mode === "testnet") {
    const slot = await reserveArcDailySlot(db(), user.id, undefined, undefined, mode);
    if (slot.sponsored) {
      reservedArcDay = slot.dayUtc;
    } else {
      // Tx #51+ on Arc: 0% Fazer fee, recover only exact Arc network gas (~$0.004 USDC) dynamically
      const arcGasUnits = 4_000n;
      const [senderWallet] = await db()
        .select({ address: wallets.address })
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.networkMode, mode)))
        .limit(1);
      const liveBal = senderWallet
        ? await readChainBalances("arc", senderWallet.address, mode).catch(() => null)
        : null;
      if (liveBal && liveBal.usdcUnits >= typedTotalUnits + arcGasUnits) {
        effectiveTotalUnits = typedTotalUnits + arcGasUnits;
        extraGasFeeUnits = arcGasUnits;
      } else if (typedTotalUnits > arcGasUnits) {
        effectiveTotalUnits = typedTotalUnits;
        extraGasFeeUnits = arcGasUnits;
      }
    }
  }

  // Mainnet charges the Fazer fee (fazerSendFeeBps) on the asset sent: on top of the typed amount
  // when the balance covers it, otherwise deducted from it (full-balance sends). A replay reuses
  // the stored split, so the idempotency fingerprint (the deposited total) never drifts.
  if (mode === "mainnet" && typedTotalUnits > 0n) {
    if (existing) {
      effectiveTotalUnits = existing.amountUnits;
      platformFeeUnits = existing.feeUnits;
    } else {
      const deps = sendDeps(mode);
      const [senderWallet] = await db()
        .select({ address: wallets.address })
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.networkMode, mode)))
        .limit(1);
      if (senderWallet) {
        const balance = await (asset
          ? deps.balanceOfAsset?.(senderWallet.address as Address, asset.tokenAddress)
          : deps.balanceOf(senderWallet.address as Address)
        )?.catch(() => null);
        if (balance !== null && balance !== undefined) {
          const split = splitSendAmount(typedTotalUnits, balance, mode);
          effectiveTotalUnits = split.totalUnits;
          platformFeeUnits = split.feeUnits;
        }
      }
    }
  }

  const result = await createPayment(db(), sendDeps(mode), {
    senderId: user.id,
    networkMode: mode,
    platform: parsed.data.platform,
    handle: parsed.data.handle,
    ...(parsed.data.expectedAccountId ? { expectedAccountId: parsed.data.expectedAccountId } : {}),
    totalUnits: effectiveTotalUnits,
    extraGasFeeUnits,
    ...(platformFeeUnits !== undefined ? { platformFeeUnits } : {}),
    idempotencyKey: parsed.data.idempotencyKey,
    asset,
    spendEnvelopeUnits,
    refundDays: parsed.data.refundDays,
    replyClaim: parsed.data.replyClaim,
    claimPassword: parsed.data.claimPassword,
    isPrivate: parsed.data.isPrivate,
    passkeyAssertion: parsed.data.passkeyAssertion,
    password: parsed.data.password,
    verifiedMfaMethod: mfa.method,
    onAnotherSite: parsed.data.onAnotherSite,
  });
  if (!result.ok) {
    if (reservedArcDay) {
      await releaseArcDailySlot(db(), user.id, reservedArcDay, undefined, mode).catch(() => {});
    }
    return sendErrorResponse(result, parsed.data.platform);
  }

  // Submitting is idempotent, so a retried request also nudges a payment that never reached Circle.
  // Refreshing App Lock activity (without touching force-lock state) prevents an inactivity timeout
  // from returning 423 while the sender watches on-chain confirmation.
  const paymentId = result.payment.id;
  after(async () => {
    await Promise.all([
      processAndSyncPayment(db(), paymentId),
      recordAppLockActivity(db(), user.id).catch(() => {}),
    ]);
  });

  // The receipt's fee breakdown is derived here, server-side, from the typed amount and the
  // deposit total actually stored - a client quote can go stale between review and execution.
  const fees = sendReceiptFees({
    typedUnits: typedTotalUnits,
    totalUnits: result.payment.amountUnits,
    extraGasFeeUnits,
    decimals: asset?.decimals ?? 6,
    networkMode: mode,
  });
  return Response.json({ payment: toPaymentResponse(result.payment, paymentView(user.id)), fees } satisfies SendResponse);
}

export async function POST(request: Request) {
  return guarded("send", () => handlePost(request));
}
