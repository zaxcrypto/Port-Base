import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { publicWalletFor } from "@/lib/public-wallet";
import { limitRequest } from "@/lib/rate-limit";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";

/**
 * GET /api/users/[username]/wallet, a signed-in viewer's read of another Fazer user's wallet:
 * address, multi-chain USDC balances and the sanitized public activity list. Wallets are hidden
 * unless the owner opted in to showing them publicly: everyone but the owner gets 403 PRIVATE;
 * a non-Fazer user answers 404.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ username: string }> },
) {
  return guarded("users/wallet", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const limited = await limitRequest(`users-wallet:${user.id}`, 30);
    if (limited) return limited;

    const { username } = await context.params;
    const result = await publicWalletFor(db(), { username, viewerId: user.id, networkMode: networkModeFromRequest(request) });
    switch (result.status) {
      case "not_found":
        return apiError(404, "NOT_FOUND", "No Fazer user found with that ID");
      case "private":
        return apiError(403, "PRIVATE", "This account is private");
      default:
        return Response.json(result.wallet);
    }
  });
}
