import { and, eq } from "drizzle-orm";
import { formatUnits, type Hex } from "viem";
import type { NextRequest } from "next/server";
import { db } from "@/db/client";
import { bridgeTransfers, payments } from "@/db/schema";
import { authEnv } from "@/lib/auth";
import { sweepPendingBridgeMints } from "@/lib/bridge-sweeper";
import { primaryChainIdForMode } from "@/lib/chain";
import { explorerTxUrl, type CctpChainId } from "@/lib/cctp";
import { nudgeClaimSettlement } from "@/lib/claim-bridge";
import { sanitizeClaimFailureReason } from "@/lib/claim-errors";
import { claimSession } from "@/lib/claim-sessions";
import { getBaseMainnetClient } from "@/lib/cdp";
import { claimCookieName } from "@/lib/cookies";
import { formatBaseGasFeeEth, claimFeeDisplay, formatFeeUnitsExact } from "@/lib/fee-display";
import { storedClaimFee } from "@/lib/fees";
import { txUrl } from "@/lib/explorer";
import { apiError, guarded } from "@/lib/http";
import { linkedIdentities } from "@/lib/identities";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUserAllowingSetup } from "@/lib/session";
import { telegramBotToken, verifyTelegramInitData } from "@/lib/telegram";
import { telegramRecipientMatch } from "@/lib/telegram-claim";
import { isUuid } from "@/lib/uuid";

/**
 * GET /api/claim/status/[id]
 * Polled by the Claim receipt UI after queuing a claim so the recipient sees live settlement
 * (Arc `claimTxHash` or cross-chain CCTP `burnTxHash` -> `mintTxHash` + target chain explorer URL).
 */
async function handleGet(request: NextRequest, ctx: RouteContext<"/api/claim/status/[id]">) {
  const limited = await limitRequest(`claim-status:${clientIp(request.headers)}`, 120);
  if (limited) return limited;

  const { id } = await ctx.params;
  if (!isUuid(id)) {
    return apiError(404, "NOT_FOUND", "Payment not found");
  }

  const database = db();
  const [initial] = await database.select().from(payments).where(eq(payments.id, id));
  if (!initial || initial.route !== "escrow") {
    return apiError(404, "NOT_FOUND", "Payment not found");
  }

  // Authorize: caller must prove ownership via OAuth claimSession OR linked Fazer identity
  const oauth = await claimSession(
    database,
    request.cookies.get(claimCookieName(authEnv().BETTER_AUTH_URL))?.value,
  );
  let authorized = Boolean(
    oauth &&
      oauth.platform === initial.recipientPlatform &&
      (oauth.accountId === initial.recipientAccountId ||
        (oauth.platform === "telegram" &&
          Boolean(telegramRecipientMatch(initial, { id: oauth.accountId, username: oauth.username })))),
  );
  if (!authorized) {
    const user = await requireUserAllowingSetup();
    if (!(user instanceof Response)) {
      const linked = await linkedIdentities(database, user.id);
      authorized = linked.some(
        (a) =>
          a.platform === initial.recipientPlatform &&
          (a.accountId === initial.recipientAccountId ||
            (a.platform === "telegram" &&
              Boolean(telegramRecipientMatch(initial, { id: a.accountId, username: a.username })))),
      );
    }
  }
  if (!authorized && initial.recipientPlatform === "telegram") {
    // The Mini App poll has no session cookies: signed initData in the header proves the same
    // Telegram account the payment is locked to. A missing bot token throws, so wrap it and
    // fail closed instead of 500ing. Username-addressed payments match via telegramRecipientMatch
    // (pseudo-ID or boundTelegramUserId), not the raw account id.
    const initData = request.headers.get("x-telegram-init-data");
    if (initData && initData.length <= 8192) {
      try {
        const verified = verifyTelegramInitData(initData, { botToken: telegramBotToken() });
        authorized = Boolean(telegramRecipientMatch(initial, verified));
      } catch {
        authorized = false;
      }
    }
  }
  if (!authorized) {
    return apiError(401, "CLAIM_SESSION_REQUIRED", "Sign in to view claim status");
  }

  if (
    initial.status === "held" ||
    (initial.status === "claimed" && initial.claimChain && initial.claimChain !== primaryChainIdForMode(initial.networkMode) && !initial.claimBridgeTxHash)
  ) {
    await nudgeClaimSettlement(database, id);
  }

  const [row] = await database.select().from(payments).where(eq(payments.id, id));
  if (!row) return apiError(404, "NOT_FOUND", "Payment not found");

  const homeChain = primaryChainIdForMode(row.networkMode);
  const rawChain = (row.claimChain ?? homeChain) as CctpChainId;
  const chain: CctpChainId = row.networkMode === "mainnet" && rawChain === "arc" ? "base" : rawChain;
  const isHomeChain = chain === homeChain;
  let mintTxHash: string | null = null;
  let bridgeStatus: string | null = null;

  if (!isHomeChain && row.claimBridgeTxHash) {
    await sweepPendingBridgeMints(row.networkMode).catch(() => {});
    const [bt] = await database
      .select({ status: bridgeTransfers.status, mintTxHash: bridgeTransfers.mintTxHash })
      .from(bridgeTransfers)
      .where(and(eq(bridgeTransfers.burnTxHash, row.claimBridgeTxHash), eq(bridgeTransfers.networkMode, row.networkMode)));
    if (bt) {
      bridgeStatus = bt.status;
      mintTxHash = bt.mintTxHash ?? null;
    }
  }

  const settled = isHomeChain
    ? row.status === "claimed" && Boolean(row.claimTxHash)
    : row.status === "claimed" && Boolean(mintTxHash || row.claimBridgeTxHash);

  const primaryTxHash = isHomeChain ? row.claimTxHash : (mintTxHash ?? row.claimBridgeTxHash ?? row.claimTxHash);
  const explorerUrl = isHomeChain
    ? row.claimTxHash
      ? txUrl(row.claimTxHash, homeChain, row.networkMode)
      : null
    : mintTxHash
      ? explorerTxUrl(chain, mintTxHash, row.networkMode)
      : row.claimBridgeTxHash
        ? explorerTxUrl(homeChain, row.claimBridgeTxHash, row.networkMode)
        : row.claimTxHash
          ? txUrl(row.claimTxHash, homeChain, row.networkMode)
          : null;

  // The claim receipt's network fee: on Base mainnet it is the real ETH the claim transaction
  // burned (gasUsed * effectiveGasPrice + L1 fee), one best-effort receipt read per settled poll;
  // on testnet it stays sponsored.
  let networkFee: string;
  if (row.networkMode === "testnet") {
    networkFee = "Free · Sponsored";
  } else {
    let gasWei = 0n;
    if (settled && row.claimTxHash) {
      const receipt = await getBaseMainnetClient()
        .getTransactionReceipt({ hash: row.claimTxHash as Hex })
        .catch(() => null);
      gasWei = receipt
        ? receipt.gasUsed * receipt.effectiveGasPrice + ((receipt as { l1Fee?: bigint }).l1Fee ?? 0n)
        : 0n;
    }
    networkFee = gasWei > 0n ? formatBaseGasFeeEth(gasWei) : "Base network gas";
  }

  const decimals = row.tokenDecimals ?? 6;
  const tokenSymbol = row.tokenSymbol ?? "USDC";
  const { claimFeeUnits: storedClaimFeeUnits, claimFeeBps } = storedClaimFee(row);
  const feeFormatted = formatFeeUnitsExact(row.feeUnits, decimals);
  const netAmount = formatUnits(row.amountUnits - row.feeUnits, decimals);
  const fazerFee = claimFeeDisplay(
    { feeUsdc: feeFormatted, feeBps: claimFeeBps, networkMode: row.networkMode },
    tokenSymbol,
  ).text;

  return Response.json({
    id: row.id,
    status: row.status,
    settled,
    failureReason: sanitizeClaimFailureReason(row.failureReason),
    claimPending: Boolean(row.claimRequestedAt && row.status === "held" && !row.failureReason),
    chain,
    destination: row.claimExternalAddress ?? row.claimedTo,
    claimTxHash: row.claimTxHash,
    bridgeTxHash: row.claimBridgeTxHash,
    mintTxHash,
    bridgeStatus,
    txHash: primaryTxHash,
    explorerUrl,
    networkMode: row.networkMode,
    networkFee,
    fazerFee,
    claimFeeBps,
    claimFeeUnits: storedClaimFeeUnits.toString(),
    netAmount,
    tokenSymbol,
  });
}

export async function GET(request: NextRequest, ctx: RouteContext<"/api/claim/status/[id]">) {
  return guarded("claim/status", () => handleGet(request, ctx));
}
