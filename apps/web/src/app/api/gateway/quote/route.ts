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

    const quote = await getGatewayQuote({
      destChain: parsed.data.dest,
      amountUnits,
      networkMode,
    });

    return Response.json(quote);
  });
}
