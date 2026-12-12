import { connection } from "next/server";
import { db } from "@/db/client";
import { guarded } from "@/lib/http";
import { PLATFORMS, type Platform } from "@/lib/platforms";
import { loadRefunds, REFUNDS_DEFAULT_LIMIT, REFUNDS_MAX_LIMIT, type RefundsStatus } from "@/lib/refunds";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireUser } from "@/lib/session";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest } from "@/lib/rate-limit";

const STATUSES: ReadonlySet<string> = new Set(["auto", "all", "ready", "waiting", "refunded"]);
const PLATFORM_SET: ReadonlySet<string> = new Set(PLATFORMS);

function intParam(raw: string | null, fallback: number, min: number, max: number): number {
  const n = raw ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/**
 * GET /api/refunds
 * The signed-in sender's escrow refunds, verified live on-chain (held rows only),
 * served as a filtered 10-by-10 page:
 *   ?status=auto|all|ready|waiting|refunded  (auto → ready when any, else all)
 *   ?q=<text>        handle / account id / claim code / deposit id
 *   ?platforms=x,telegram
 *   ?limit=10 (max 20) &offset=N
 * Refunded history is windowed to the newest 100 rows - the shared payments
 * ledger is never pruned. Summary totals are always the true unfiltered state.
 */
export async function GET(request: Request) {
  return guarded("refunds", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const url = new URL(request.url);
    const statusParam = url.searchParams.get("status") ?? "auto";
    const status: RefundsStatus = (STATUSES.has(statusParam) ? statusParam : "auto") as RefundsStatus;
    const q = url.searchParams.get("q")?.trim().slice(0, 120) || undefined;
    const platformsParam = url.searchParams.get("platforms")?.trim();
    const platforms = platformsParam
      ?.split(",")
      .map((p) => p.trim())
      .filter((p): p is Platform => PLATFORM_SET.has(p));
    const limit = intParam(url.searchParams.get("limit"), REFUNDS_DEFAULT_LIMIT, 1, REFUNDS_MAX_LIMIT);
    const offset = intParam(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);

    const rateLimitedUser = await limitRequest(`refunds:${user.id}`, 60);
    if (rateLimitedUser) return rateLimitedUser;

    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;
    return Response.json(await loadRefunds(db(), user.id, { status, q, platforms, limit, offset, networkMode: networkModeFromRequest(request) }));
  });
}
