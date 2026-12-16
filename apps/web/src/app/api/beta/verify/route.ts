import { connection } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { rateLimits } from "@/db/schema";
import { mockMode } from "@/lib/api/mocks";
import { mainnetBetaGateRequired, redeemBetaCode } from "@/lib/beta-access";
import { apiError, badRequest, guarded, mockResponse } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { requireUserAllowingSetup } from "@/lib/session";

export const maxDuration = 10;

const bodySchema = z.object({ code: z.string().max(256) });

/** Brute-force bound: at most 5 failed attempts per 10 minutes, counted per user AND per IP. */
const FAIL_LIMIT = 5;
const FAIL_WINDOW_MS = 10 * 60_000;

async function failedAttempts(database: ReturnType<typeof db>, key: string, now: Date): Promise<number> {
  const windowStart = new Date(Math.floor(now.getTime() / FAIL_WINDOW_MS) * FAIL_WINDOW_MS);
  try {
    const rows = await database
      .select({ count: rateLimits.count })
      .from(rateLimits)
      .where(and(eq(rateLimits.key, key), eq(rateLimits.windowStart, windowStart)))
      .limit(1);
    return rows[0]?.count ?? 0;
  } catch {
    // A store hiccup must not lock legitimate users out: the increment path degrades to the
    // per-instance fallback inside rateLimit, which still throttles sustained guessing.
    return 0;
  }
}

function retryAfterSeconds(now: Date): number {
  const windowStart = Math.floor(now.getTime() / FAIL_WINDOW_MS) * FAIL_WINDOW_MS;
  return Math.max(1, Math.ceil((windowStart + FAIL_WINDOW_MS - now.getTime()) / 1000));
}

/**
 * POST /api/beta/verify - redeems a private beta invite code for the signed-in user. Codes are
 * validated against BETA_ACCESS_CODES (constant-time) or live rows in beta_access_codes; success
 * stamps users.beta_access_granted_at atomically so every gate check after this request passes.
 */
export async function POST(request: Request) {
  return guarded("beta:verify", async () => {
    await connection();
    if (mockMode()) return mockResponse({ status: 200, body: { ok: true } });

    const user = await requireUserAllowingSetup();
    if (user instanceof Response) return user;

    // Nothing to verify for users the gate does not hold: admins, granted users, pre-gate
    // accounts, and any user once the beta is public. Idempotent success keeps the client simple.
    if (!(await mainnetBetaGateRequired(db(), user))) {
      return Response.json({ ok: true });
    }

    const now = new Date();
    const ip = clientIp(request.headers);
    const userKey = `beta-verify-fail:user:${user.id}`;
    const ipKey = `beta-verify-fail:ip:${ip}`;
    const [userFails, ipFails] = await Promise.all([
      failedAttempts(db(), userKey, now),
      failedAttempts(db(), ipKey, now),
    ]);
    if (userFails >= FAIL_LIMIT || ipFails >= FAIL_LIMIT) {
      return apiError(429, "RATE_LIMITED", "Too many attempts. Try again later.", {
        retryAfterSeconds: retryAfterSeconds(now),
      });
    }

    let parsed: z.infer<typeof bodySchema>;
    try {
      parsed = bodySchema.parse(await request.json());
    } catch (error) {
      return badRequest(error as z.ZodError);
    }

    const result = await redeemBetaCode(db(), user, parsed.code, now);
    if (!result.ok) {
      // Failures count against both identities so neither account-hopping nor IP-hopping
      // multiplies the guessing budget; successful redemptions never consume either.
      await Promise.all([
        rateLimit(db(), userKey, { limit: FAIL_LIMIT, windowMs: FAIL_WINDOW_MS, now }),
        rateLimit(db(), ipKey, { limit: FAIL_LIMIT, windowMs: FAIL_WINDOW_MS, now }),
      ]);
      return apiError(403, "BETA_CODE_INVALID", "That invite code is not valid");
    }
    return Response.json({ ok: true });
  });
}
