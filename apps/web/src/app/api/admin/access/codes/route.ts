import { connection } from "next/server";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { db } from "@/db/client";
import { betaAccessCodes } from "@/db/schema";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import { normalizeBetaCode } from "@/lib/beta-access";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";

export const maxDuration = 10;

/** Unambiguous alphabet for generated codes: no 0/o, 1/l/i confusion when read aloud or typed. */
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function generateBetaCode(): string {
  let body = "";
  for (let i = 0; i < 10; i += 1) body += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `fazer-${body}`;
}

const postSchema = z.object({
  code: z.string().trim().min(4).max(64).optional(),
  maxUses: z.number().int().min(1).max(100_000).optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});

/**
 * POST /api/admin/access/codes - issues a new beta invite code, either a custom one the admin
 * types or an auto-generated unambiguous one. Codes are stored normalized (trimmed, lowercased)
 * exactly as redemption expects them.
 */
export async function POST(request: Request) {
  return guarded("admin/access/codes:post", async () => {
    await connection();
    const admin = await requireAdmin();
    if (admin instanceof Response) return admin;
    const limited = await limitRequest(`admin-access-write:${admin.id}`, 20);
    if (limited) return limited;

    const parsed = postSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const code = parsed.data.code ? normalizeBetaCode(parsed.data.code) : generateBetaCode();
    if (code.length < 4 || code.length > 64) {
      return apiError(400, "BAD_REQUEST", "Invite codes must be 4 to 64 characters");
    }
    const maxUses = parsed.data.maxUses ?? 1;
    const expiresAt = parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      return apiError(400, "BAD_REQUEST", "Expiry must be in the future");
    }

    const database = db();
    try {
      await database.insert(betaAccessCodes).values({ code, maxUses, expiresAt });
    } catch (error) {
      if (error instanceof Error && /duplicate key/i.test(error.message)) {
        return apiError(409, "CONFLICT", "That invite code already exists");
      }
      throw error;
    }

    await logAdminAction(admin, "beta_code.create", { code, maxUses, expiresAt: expiresAt?.toISOString() ?? null });
    return Response.json({ code, maxUses, expiresAt: expiresAt?.toISOString() ?? null }, { status: 201 });
  });
}
