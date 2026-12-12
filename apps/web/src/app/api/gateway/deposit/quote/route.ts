import { connection } from "next/server";
import { type Address } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { parseUsdc } from "@/lib/chain";
import {
  cctpChainsForMode,
  circleBlockchainForCctp,
  type CctpChainId,
} from "@/lib/cctp";
import { circleWalletProvider, ensureCircleChainWallet } from "@/lib/circle";
import { getGatewayDepositQuote } from "@/lib/gateway";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { ensureWallet } from "@/lib/wallets";
import { limitRequest } from "@/lib/rate-limit";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const querySchema = z.object({
  chain: z.enum(chainIds),
  amount: z.string().regex(/^\d+(\.\d{1,6})?$/),
});

export async function GET(request: Request) {
  return guarded("gateway/deposit/quote", async () => {
    await connection();
    const networkMode = networkModeFromRequest(request);
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      chain: url.searchParams.get("chain") ?? undefined,
      amount: url.searchParams.get("amount") ?? undefined,
    });

    if (!parsed.success) {
      return badRequest(parsed.error);
    }

    const { chain, amount } = parsed.data;
    const cfg = cctpChainsForMode(networkMode)[chain];
    if (!cfg || cfg.isSolana || !cfg.gaslessRouter) {
      return apiError(400, "BAD_REQUEST", `Chain ${chain} is not enabled for EVM Gateway deposits`);
    }

    const amountUnits = parseUsdc(amount);
    if (amountUnits <= 0n) {
      return apiError(400, "BAD_REQUEST", "Amount must be greater than zero");
    }

    const blockchain = circleBlockchainForCctp(chain, networkMode);
    let userAddress: Address | null = null;
    if (blockchain) {
      const rateLimitedUser = await limitRequest(`gw-dquote:${user.id}`, 30);
      if (rateLimitedUser) return rateLimitedUser;
      const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode });
      const chainWallet = await ensureCircleChainWallet(
        user.id,
        wallet.address as Address,
        blockchain,
      networkMode,
      );
      if (!chainWallet) return apiError(400, "BAD_REQUEST", "That chain is not available on this network");
      userAddress = chainWallet.address as Address;
    }

    const quote = await getGatewayDepositQuote({
      sourceChain: chain,
      amountUnits,
      userAddress,
      userId: user.id,
    networkMode,
    });

    return Response.json(quote);
  });
}
