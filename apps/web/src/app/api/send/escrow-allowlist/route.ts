import { z } from "zod";
import type { Address } from "viem";
import { apiError, badRequest, guarded } from "@/lib/http";
import { requireUser } from "@/lib/session";
import { limitRequest } from "@/lib/rate-limit";
import { getEscrowEnvironmentConfig } from "@/lib/env";
import { escrowTokenAllowed } from "@/lib/escrow-allowlist";
import { registryEntryBySymbol } from "@/lib/tokenized-stock-registry";

const querySchema = z.object({
  symbol: z.string().trim().min(1).max(16),
});

/**
 * Read-only: whether the multi-asset escrow's owner allowlist currently covers a stock. The
 * send wizard asks exactly once per primary asset when the recipient is an unlinked handle, so
 * the user sees the direct-only state up front instead of a rejection after the fact. Secondary
 * stocks answer false trivially - they are never escrowed by policy. The chain read itself is
 * cached for five minutes in the shared allowlist module.
 */
export async function GET(request: Request) {
  return guarded("send/escrow-allowlist", async () => {
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`escrow-allowlist:${user.id}`, 30);
    if (limited) return limited;

    const url = new URL(request.url);
    const parsed = querySchema.safeParse({ symbol: url.searchParams.get("symbol") ?? undefined });
    if (!parsed.success) return badRequest(parsed.error);

    const entry = registryEntryBySymbol(parsed.data.symbol);
    if (!entry) return apiError(400, "BAD_REQUEST", "Unsupported asset");
    if (!entry.primary) {
      return Response.json({ symbol: entry.bareTicker, primary: false, escrowAllowlisted: false });
    }
    const escrow = getEscrowEnvironmentConfig("mainnet").address as Address;
    try {
      const allowlisted = await escrowTokenAllowed(escrow, entry.contractAddress as Address);
      return Response.json({ symbol: entry.bareTicker, primary: true, escrowAllowlisted: allowlisted });
    } catch {
      return apiError(503, "SERVICE_UNAVAILABLE", "Couldn't check that asset right now. Try again in a moment.");
    }
  });
}
