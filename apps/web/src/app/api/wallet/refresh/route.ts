export const maxDuration = 10;

import { connection } from "next/server";
import type { Address } from "viem";
import { db } from "@/db/client";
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
      wallet: walletRes.wallet,
      balances,
    });
  });
}
