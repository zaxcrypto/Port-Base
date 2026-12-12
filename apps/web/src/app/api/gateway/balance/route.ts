export const maxDuration = 10;

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { connection } from "next/server";
import { formatUnits } from "viem";
import { db } from "@/db/client";
import { gatewayDeposits, gatewayMints } from "@/db/schema";
import {
  buildUserGatewayBalanceSources,
  fetchGatewayBalances,
  GATEWAY_SUPPORTED_CHAIN_IDS,
  maxBurnableFromDomainUnits,
} from "@/lib/gateway";
import { parseUsdc } from "@/lib/chain";
import { cctpChainsForMode } from "@/lib/cctp";
import { mockMode } from "@/lib/api/mocks";
import { apiError, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { ensureWallet } from "@/lib/wallets";
import { circleWalletProvider, listUserCircleWallets } from "@/lib/circle";

export async function GET(request: Request) {
  return guarded("gateway/balance", async () => {
    await connection();
    const networkMode = networkModeFromRequest(request);
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`gateway-balance:${user.id}`, 60);
    if (limited) return limited;

    // Locked sessions never stream or read private data: the server re-verifies the unlock
    // cookie and force-lock state on every connect, so a locked tab cannot keep leeching balances.
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const url = new URL(request.url);
    const tokenParam = url.searchParams.get("token") === "EURC" ? "EURC" : "USDC";

    if (mockMode()) {
      return Response.json({
        depositor: "0x0000000000000000000000000000000000000000",
        token: tokenParam,
        availableUsdc: 100,
        maxMintableUsdc: 100,
        indexingUsdc: 0,
        domainBalances: [],
        indexingDeposits: [],
      });
    }

    const [wallet, chainWallets] = await Promise.all([
      ensureWallet(db(), user.id, circleWalletProvider, { networkMode }),
      listUserCircleWallets(user.id, undefined, { networkMode }).catch(() => ({})),
    ]);
    // The depositor is always the caller's own wallet: a ?depositor= override would leak or
    // misattribute another user's Gateway balance.
    const depositor = wallet.address;
    const sources = buildUserGatewayBalanceSources(depositor, chainWallets, networkMode);

    let live: Awaited<ReturnType<typeof fetchGatewayBalances>>;
    try {
      live = await fetchGatewayBalances({ depositor, sources, token: tokenParam, networkMode });
    } catch {
      return apiError(503, "SERVICE_UNAVAILABLE", "Couldn't load your Gateway balance right now. Try again in a moment.");
    }

    const [pendingRows, finalizedDepAgg, spentMintAgg] = await Promise.all([
      db()
        .select()
        .from(gatewayDeposits)
        .where(
          and(
            eq(gatewayDeposits.userId, user.id),
            eq(gatewayDeposits.networkMode, networkMode),
            eq(gatewayDeposits.token, tokenParam),
            inArray(gatewayDeposits.status, ["submitted", "indexing"]),
          ),
        )
        .orderBy(desc(gatewayDeposits.createdAt))
        .limit(20),
      db()
        .select({
          total: sql<string>`coalesce(sum(${gatewayDeposits.amountUnits}), 0)`,
        })
        .from(gatewayDeposits)
        .where(
          and(
            eq(gatewayDeposits.userId, user.id),
            eq(gatewayDeposits.networkMode, networkMode),
            eq(gatewayDeposits.token, tokenParam),
            eq(gatewayDeposits.status, "finalized"),
          ),
        ),
      db()
        .select({
          total: sql<string>`coalesce(sum(${gatewayMints.amountUnits}), 0)`,
        })
        .from(gatewayMints)
        .where(
          and(
            eq(gatewayMints.userId, user.id),
            eq(gatewayMints.networkMode, networkMode),
            eq(gatewayMints.token, tokenParam),
            inArray(gatewayMints.status, ["attested", "minting", "finalized"]),
          ),
        ),
    ]);

    const finalizedUnits = BigInt(finalizedDepAgg[0]?.total ?? "0");
    const spentUnits = BigInt(spentMintAgg[0]?.total ?? "0");
    const knownFinalizedUsdc = Math.max(
      0,
      Number(formatUnits(finalizedUnits > spentUnits ? finalizedUnits - spentUnits : 0n, 6)),
    );
    let newlyIndexedBudget = Math.max(0, live.totalAvailableUsdc - knownFinalizedUsdc);

    const remainingByDomain = new Map<number, number>();
    for (const b of live.balances) {
      remainingByDomain.set(b.domain, b.balanceUsdc);
    }

    const finalizedIds: string[] = [];
    const stillPendingRows: typeof pendingRows = [];
    const now = Date.now();

    for (const r of pendingRows) {
      const amtUsdc = Number(formatUnits(r.amountUnits, 6));
      const domainBal = remainingByDomain.get(r.sourceDomain) ?? 0;
      const minAgeMs = r.sourceChain === "arc" ? 3_000 : 15_000;
      const confirmedByDelta = newlyIndexedBudget + 1e-6 >= amtUsdc && domainBal + 1e-6 >= amtUsdc;
      const confirmedByAge = domainBal + 1e-6 >= amtUsdc && now - r.createdAt.getTime() >= minAgeMs;
      if (confirmedByDelta || confirmedByAge) {
        finalizedIds.push(r.id);
        remainingByDomain.set(r.sourceDomain, Math.max(0, domainBal - amtUsdc));
        newlyIndexedBudget = Math.max(0, newlyIndexedBudget - amtUsdc);
      } else {
        stillPendingRows.push(r);
      }
    }

    if (finalizedIds.length > 0) {
      await db()
        .update(gatewayDeposits)
        .set({ status: "finalized", finalizedAt: new Date() })
        .where(inArray(gatewayDeposits.id, finalizedIds));
    }

    const indexingUsdc = stillPendingRows.reduce(
      (sum, r) => sum + Number(formatUnits(r.amountUnits, 6)),
      0,
    );

    const maxMintableUnits = live.balances
      .filter((b) => b.chainId && !cctpChainsForMode(networkMode)[b.chainId]?.isSolana)
      .reduce(
        (sum, b) => sum + maxBurnableFromDomainUnits(parseUsdc(b.balance), b.chainId),
        0n,
      );

    return Response.json({
      depositor,
      token: live.token,
      availableUsdc: live.totalAvailableUsdc,
      maxMintableUsdc: Number(formatUnits(maxMintableUnits, 6)),
      indexingUsdc,
      supportedChains: GATEWAY_SUPPORTED_CHAIN_IDS,
      domainBalances: live.balances,
      indexingDeposits: stillPendingRows.map((r) => ({
        id: r.id,
        sourceChain: r.sourceChain,
        sourceDomain: r.sourceDomain,
        amountUsdc: Number(formatUnits(r.amountUnits, 6)),
        txHash: r.txHash,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      })),
    });
  });
}
