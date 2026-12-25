import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { parseUsdc } from "@/lib/chain";
import { cctpChainsForMode, type CctpChainId } from "@/lib/cctp";
import { getGatewayQuote } from "@/lib/gateway";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { clientIp, limitRequest } from "@/lib/rate-limit";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const querySchema = z.object({
  dest: z.enum(chainIds),
  amount: z.string().regex(/^\d+(\.\d{1,6})?$/),
});

export async function GET(request: Request) {
  return guarded("gateway/quote", async () => {
    await connection();
    const networkMode = networkModeFromRequest(request);
    const ip = clientIp(request.headers);
    const ipLimited = await limitRequest(`gw-quote-ip:${ip}`, 60);
    if (ipLimited) return ipLimited;
    const user = await requireUser();
    if (user instanceof Response) return user;
    const userLimited = await limitRequest(`gw-quote:${user.id}`, 60);
    if (userLimited) return userLimited;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      dest: url.searchParams.get("dest") ?? undefined,
      amount: url.searchParams.get("amount") ?? undefined,
    });

    if (!parsed.success) {
      return badRequest(parsed.error);
    }

    const amountUnits = parseUsdc(parsed.data.amount);
    if (amountUnits <= 0n) {
      return apiError(400, "BAD_REQUEST", "Amount must be greater than zero");
    }

    // Solana quotes price the recipient ATA rent honestly: the default mint target is the
    // user's own Solana wallet, so resolve it and let the estimate measure whether its USDC
    // token account exists yet. Mint-time re-quotes against the actual recipient either way.
    let solanaRecipient: string | null = null;
    if (cctpChainsForMode(networkMode)[parsed.data.dest]?.isSolana) {
      const { ensureWallet } = await import("@/lib/wallets");
      const { circleWalletProvider, ensureCircleChainWallet } = await import("@/lib/circle");
      const { circleBlockchainForCctp } = await import("@/lib/cctp");
      const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode }).catch(() => null);
      if (wallet) {
        const solWallet = await ensureCircleChainWallet(
          user.id,
          wallet.address as `0x${string}`,
          circleBlockchainForCctp("solana", networkMode),
          networkMode,
        ).catch(() => null);
        solanaRecipient = solWallet?.address ?? null;
      }
    }

    const quote = await getGatewayQuote({
      destChain: parsed.data.dest,
      amountUnits,
      networkMode,
      recipientAddress: solanaRecipient,
    });

    return Response.json(quote);
  });
}
