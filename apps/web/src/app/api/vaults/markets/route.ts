import { connection } from "next/server";
import { guarded } from "@/lib/http";
import { fetchMorphoBaseMarkets } from "@/lib/morpho-base";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

export const maxDuration = 30;

export async function GET() {
  return guarded("vaults/markets", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`vault-markets:${user.id}`, 60);
    if (limited) return limited;
    return Response.json(await fetchMorphoBaseMarkets());
  });
}
