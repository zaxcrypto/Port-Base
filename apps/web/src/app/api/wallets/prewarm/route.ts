import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { circleBlockchainForCctp } from "@/lib/cctp";
import { circleWalletProvider, ensureCircleChainWallet } from "@/lib/circle";
import { badRequest, guarded } from "@/lib/http";
import { isWalletEnvironmentConfigured } from "@/lib/env";
import { log } from "@/lib/log";
import { limitRequest } from "@/lib/rate-limit";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { ensureWallet } from "@/lib/wallets";

const bodySchema = z.object({
  chains: z
    .array(z.enum(["arc", "base", "arbitrum", "optimism", "avalanche", "polygon", "unichain", "monad", "solana"]))
    .max(4)
    .default([]),
});

/**
 * POST /api/wallets/prewarm, fire-and-forget provisioning fired when the bridge view opens.
 * A first-ever bridge otherwise stacks `ensureWallet` + 3-5 sequential Circle calls inside the
 * burn handler where a single flake became the generic 503 on "1. USDC Approval"; doing the
 * same ensures here means the burn only ever reads already-provisioned wallets. Responses are
 * irrelevant to the caller, the point is the work happens before the button is tapped.
 */
export async function POST(request: Request) {
  return guarded("wallets/prewarm", async () => {
    await connection();
    const mode = networkModeFromRequest(request);
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;
    const limited = await limitRequest(`wallets-prewarm:${user.id}`, 6);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return badRequest(parsed.error);
    if (!isWalletEnvironmentConfigured(mode)) {
      return Response.json({ ok: true, warmed: [], skipped: "unconfigured_network_mode" });
    }

    // The wallet row + Arc Circle wallet are the foundation every send/bridge touches.
    let wallet: Awaited<ReturnType<typeof ensureWallet>>;
    try {
      wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode: mode });
    } catch (err) {
      log.warn("wallets/prewarm wallet ensure failed", { mode, error: err instanceof Error ? err.message : String(err) });
      return Response.json({ ok: true, warmed: [], degraded: true });
    }

    const warmed: string[] = [];
    let degraded = false;
    for (const chainId of parsed.data.chains) {
      if (chainId === "arc") continue;
      try {
        await ensureCircleChainWallet(user.id, wallet.address, circleBlockchainForCctp(chainId, mode) as Parameters<typeof ensureCircleChainWallet>[2], mode);
        warmed.push(chainId);
      } catch (err) {
        degraded = true;
        log.warn("wallets/prewarm chain wallet failed", { mode, chainId, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return Response.json({ ok: true, warmed, ...(degraded ? { degraded: true } : {}) });
  });
}
