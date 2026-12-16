import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { betaAccessCodes } from "@/db/schema";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import { normalizeBetaCode } from "@/lib/beta-access";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";

export const maxDuration = 10;

/**
 * DELETE /api/admin/access/codes/[code] - revokes a DB-backed invite code immediately: already
 * redeemed grants stand, but nobody new can redeem it. Codes compare case-insensitively at
 * redemption, so revocation matches the same normalization.
 */
export async function DELETE(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  return guarded("admin/access/codes:delete", async () => {
    await connection();
    const admin = await requireAdmin();
    if (admin instanceof Response) return admin;
    const limited = await limitRequest(`admin-access-write:${admin.id}`, 20);
    if (limited) return limited;

    const code = normalizeBetaCode(decodeURIComponent((await params).code));
    const database = db();
    const deleted = await database
      .delete(betaAccessCodes)
      .where(sql`lower(${betaAccessCodes.code}) = ${code}`)
      .returning({ code: betaAccessCodes.code });
    if (deleted.length === 0) {
      return apiError(404, "NOT_FOUND", "That invite code does not exist");
    }
    await logAdminAction(admin, "beta_code.revoke", { code });
    return Response.json({ ok: true });
  });
}
