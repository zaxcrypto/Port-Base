import type { NextRequest } from "next/server";
import { db } from "@/db/client";
import type { ClaimLinkResponse } from "@/lib/api/contract";
import { authEnv } from "@/lib/auth";
import { formatUnits } from "viem";
import { nudgeClaimSettlement, nudgePendingDeposits } from "@/lib/claim-bridge";
import { claimSession } from "@/lib/claim-sessions";
import { claimLinkSummary } from "@/lib/claims";
import { claimCookieName } from "@/lib/cookies";
import { apiError, guarded } from "@/lib/http";
import { linkedIdentities } from "@/lib/identities";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUserAllowingSetup } from "@/lib/session";

/** What a claim link is for, shown before anyone signs in. Private links redact amounts and recipient handles until OAuth or linked identity proves ownership. */
async function handleGet(request: NextRequest, ctx: RouteContext<"/api/claim/link/[token]">) {
  const limited = await limitRequest(`claim-link:${clientIp(request.headers)}`, 60);
  if (limited) return limited;
  const { token } = await ctx.params;
  const database = db();
  let summary = await claimLinkSummary(database, token);
  if (!summary || !summary.expiresAt) return apiError(404, "NOT_FOUND", "This claim link isn't valid");

  if (summary.status === "pending") {
    await nudgePendingDeposits(database, { paymentId: summary.paymentId });
    summary = (await claimLinkSummary(database, token)) ?? summary;
  } else if (summary.status === "held") {
    await nudgeClaimSettlement(database, summary.paymentId);
    summary = (await claimLinkSummary(database, token)) ?? summary;
  }

  const account = await claimSession(database, request.cookies.get(claimCookieName(authEnv().BETTER_AUTH_URL))?.value);
  let ownerVerified = Boolean(
    account && account.platform === summary.platform && account.accountId === summary.accountId,
  );
  if (!ownerVerified) {
    const user = await requireUserAllowingSetup();
    if (!(user instanceof Response)) {
      const linked = await linkedIdentities(database, user.id);
      ownerVerified = linked.some(
        (a) => a.platform === summary.platform && a.accountId === summary.accountId,
      );
    }
  }
  const isTerminal = summary.status === "claimed" || summary.status === "refunded";
  // Private links always hide details from strangers; settled (claimed/refunded) links do too -
  // a replayed terminal link must not leak the handle, amounts, or sender to a non-owner.
  const redacted = (summary.isPrivate || isTerminal) && !ownerVerified;

  return Response.json({
    payment: {
      id: summary.paymentId,
      platform: summary.platform,
      handle: redacted ? "private" : summary.handle,
      amount: redacted ? "0" : formatUnits(summary.amountUnits, summary.tokenDecimals),
      fee: redacted ? "0" : formatUnits(summary.feeUnits, summary.tokenDecimals),
      receive: redacted ? "0" : formatUnits(summary.amountUnits - summary.feeUnits, summary.tokenDecimals),
      status: summary.status as ClaimLinkResponse["payment"]["status"],
      createdAt: summary.createdAt.toISOString(),
      expiresAt: summary.expiresAt!.toISOString(),
      networkMode: summary.networkMode,
      claimFeeBps: summary.claimFeeBps,
      claimFeeUnits: redacted ? "0" : formatUnits(summary.claimFeeUnits ?? 0n, summary.tokenDecimals),
      network: summary.networkMode === "testnet" ? "Arc Testnet" : "Base",
      token: summary.tokenSymbol,
      txHash: ownerVerified ? (summary.txHash ?? null) : null,
      refundHours: summary.refundHours,
      sender: redacted
        ? {
            handle: "private",
            displayName: "Private Sender",
            platform: summary.platform,
            avatarUrl: null,
            walletAddress: null,
          }
        : {
            ...summary.sender,
            walletAddress: ownerVerified ? summary.sender.walletAddress : null,
          },
      ...(summary.requiresPassword ? { requiresPassword: true } : {}),
      ...(summary.isPrivate ? { isPrivate: true } : {}),
      ...(redacted ? { redacted: true } : {}),
      ...(summary.replyClaim && !redacted ? { replyClaim: true } : {}),
      ...(summary.claimCode && !redacted ? { claimCode: summary.claimCode } : {}),
    },
  } satisfies ClaimLinkResponse);
}

export async function GET(request: NextRequest, ctx: RouteContext<"/api/claim/link/[token]">) {
  return guarded("claim/link", () => handleGet(request, ctx));
}
