import { connection } from "next/server";
import { cookies } from "next/headers";
import { mockMode } from "@/lib/api/mocks";
import { guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { getTokenizedStockCatalog, catalogSyncedAt } from "@/lib/tokenized-stock-catalog-server";
import { toCatalogListEntry } from "@/lib/tokenized-stock-catalog";

export const maxDuration = 15;

let cachedListPayload: { syncedAt: number; entries: ReturnType<typeof toCatalogListEntry>[]; asOf: string } | null = null;

/**
 * GET /api/tokenized-stock-catalog
 * The validated, tiered B20 asset catalog for the Manage Assets drawer and the portfolio list.
 * Public reference data (no user state), but still behind the session so the endpoint shape
 * matches the rest of the API. Fail-closed: a sync failure keeps the last known good catalog.
 */
export async function GET(request: Request) {
  return guarded("tokenized-stock-catalog", async () => {
    await connection();
    // Public reference data behind CDN s-maxage=300; use in-memory per-instance rate limiting
    // (300/min per IP) so 100 users behind a shared NAT never hit false 429s or contend on
    // Postgres rate_limits write locks during a cold cache miss.
    const limited = await limitRequest(`tokenized-stock-catalog:${clientIp(request.headers)}`, 300, 60_000, {
      storage: "memory",
    });
    if (limited) return limited;
    if (mockMode()) {
      const sessionCookie = (await cookies()).get("fazer_mock_session")?.value;
      if (!sessionCookie || sessionCookie === "signed-out") {
        return Response.json({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } }, { status: 401 });
      }
    }
    const entries = await getTokenizedStockCatalog();
    const syncedAt = catalogSyncedAt() || Date.now();
    if (!cachedListPayload || cachedListPayload.syncedAt !== syncedAt) {
      cachedListPayload = {
        syncedAt,
        entries: entries.map(toCatalogListEntry),
        asOf: new Date(syncedAt).toISOString(),
      };
    }
    // List payload only: detail-heavy fields (description, ISINs, prospectus, first mint) stay
    // server-side for the future per-asset detail endpoint, so this response never carries
    // ~1MB of text the list UIs never render.
    return Response.json(
      {
        entries: cachedListPayload.entries,
        asOf: cachedListPayload.asOf,
      },
      {
        headers: {
          "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
        },
      },
    );
  });
}
