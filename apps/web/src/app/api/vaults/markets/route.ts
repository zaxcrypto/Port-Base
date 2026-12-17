import { connection } from "next/server";
import { guarded } from "@/lib/http";
import { fetchMorphoBaseMarkets } from "@/lib/morpho-base";
import { mockMode } from "@/lib/api/mocks";
import { mockVaultMarkets } from "@/mocks/vaults";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

export const maxDuration = 30;

export async function GET() {
  return guarded("vaults/markets", async () => {
    await connection();
    // Local dev fixtures answer before auth exactly like the other mock routes: the mock browser
    // never carries a Better Auth session, so an auth-first ordering would leave every vault
    // surface skeleton-locked on localhost. Production runtimes never take this branch.
    if (mockMode()) {
      return Response.json(mockVaultMarkets());
    }
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`vault-markets:${user.id}`, 60);
    if (limited) return limited;
    return Response.json(await fetchMorphoBaseMarkets());
  });
}
