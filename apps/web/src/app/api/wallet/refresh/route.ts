export const maxDuration = 10;

import { connection } from "next/server";
import type { Address } from "viem";
import { db } from "@/db/client";
import { readBasePortfolioBalances } from "@/lib/base-balances";
import { getCachedEthUsdPrice } from "@/lib/tokenized-stock-feed";
import { cctpChainListForMode, readChainBalancesCached, type CctpChainId } from "@/lib/cctp";
import { circleWalletProvider } from "@/lib/circle";
import { guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { resolveUserChainWallet } from "@/lib/profiles";
import { limitRequest } from "@/lib/rate-limit";
import { usdcReader } from "@/lib/services";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { walletResponseFor } from "@/lib/wallets";

/**
 * POST /api/wallet/refresh
 * Rate-limited manual balance refresh across Arc Testnet, all supported EVM chains, and Solana Devnet.
 * Returns fresh balances immediately and notifies any open SSE streams for this user.
 */
export async function POST(request: Request) {
  return guarded("wallet/refresh", async () => {
    await connection();
    const mode = networkModeFromRequest(request);
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    // Burst cap: one forced refresh per 10s per user, plus the existing 12/min bucket.
    const burst = await limitRequest(`wallet-refresh:${user.id}:burst`, 1, 10_000);
    if (burst) return burst;
    const limited = await limitRequest(`wallet-refresh:${user.id}`, 12);
    if (limited) return limited;

    if (mode === "mainnet") {
      // Mainnet is a Base CDP Smart Account: skip testnet-only Solana lookup and enrich with
      // live Base ETH balance/price plus { base: { usdc, gas } } so manual refresh never drops ETH.
      const walletRes = await walletResponseFor(db(), user.id, circleWalletProvider, usdcReader(mode), {
        freshBalance: true,
        networkMode: mode,
      });
      const [basePortfolioSettled, ethPriceSettled] = await Promise.allSettled([
        readBasePortfolioBalances(walletRes.wallet.address as Address, { walletOnly: true, fresh: true }),
        getCachedEthUsdPrice(),
      ]);
      const ethNumber = basePortfolioSettled.status === "fulfilled" ? basePortfolioSettled.value.ethNumber : 0;
      if (basePortfolioSettled.status === "fulfilled" && ethPriceSettled.status === "fulfilled") {
        walletRes.wallet.ethBalance = basePortfolioSettled.value.eth;
        walletRes.wallet.ethPrice = ethPriceSettled.value;
        walletRes.wallet.ethUsdValue = basePortfolioSettled.value.ethNumber * ethPriceSettled.value;
      } else {
        log.warn("wallet/refresh base portfolio enrichment failed", {
          userId: user.id,
          mode,
          portfolioError:
            basePortfolioSettled.status === "rejected"
              ? basePortfolioSettled.reason instanceof Error
                ? basePortfolioSettled.reason.message
                : String(basePortfolioSettled.reason)
              : undefined,
          ethPriceError:
            ethPriceSettled.status === "rejected"
              ? ethPriceSettled.reason instanceof Error
                ? ethPriceSettled.reason.message
                : String(ethPriceSettled.reason)
              : undefined,
        });
      }
      const balances: Partial<Record<CctpChainId, { usdc: number; gas: number }>> = {
        base: { usdc: Number(walletRes.wallet.balance) || 0, gas: ethNumber },
      };
      emitWalletBalanceEvent(user.id);
      return Response.json({
        networkMode: mode,
        wallet: walletRes.wallet,
        balances,
      });
    }

    const [walletRes, solWallet] = await Promise.all([
      walletResponseFor(db(), user.id, circleWalletProvider, usdcReader(mode), { freshBalance: true, networkMode: mode }),
      resolveUserChainWallet(db(), user.id, "solana", mode).catch(() => null),
    ]);

    if (solWallet?.address) {
      walletRes.wallet.solanaAddress = solWallet.address;
    }

    const entries = await Promise.all(
      cctpChainListForMode(mode).map(async (c) => {
        try {
          const addr = c.isSolana
            ? solWallet?.address
            : (walletRes.wallet.address as Address);
          if (!addr) return [c.id, { usdc: 0, gas: 0 }] as const;
          const b = await readChainBalancesCached(c.id, addr, mode, { userId: user.id, fresh: true });
          return [c.id, { usdc: b.usdc, gas: b.gas }] as const;
        } catch (error) {
          // One flaky testnet RPC must not zero out the other chains: the failed chain is omitted
          // and the client keeps its last-known balance for it.
          log.warn("wallet/refresh chain balance read failed", {
            userId: user.id,
            chain: c.id,
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        }
      }),
    );

    const balances = Object.fromEntries(
      entries.filter((e): e is readonly [CctpChainId, { usdc: number; gas: number }] => e !== null),
    );
    emitWalletBalanceEvent(user.id);

    return Response.json({
      networkMode: mode,
      wallet: walletRes.wallet,
      balances,
    });
  });
}
