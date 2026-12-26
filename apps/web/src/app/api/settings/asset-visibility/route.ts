export const maxDuration = 10;

import { eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { settings } from "@/db/schema";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { badRequest, guarded, mockResponse } from "@/lib/http";
import { mockMode } from "@/lib/mock-mode";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const VISIBILITY_KEY_RE = /^(asset|chain):[A-Za-z0-9._-]+$/;

const visibilityPrefsSchema = z.object({
  hidden: z.array(z.string().trim().regex(VISIBILITY_KEY_RE)).max(500),
  shown: z.array(z.string().trim().regex(VISIBILITY_KEY_RE)).max(500),
});

function sanitizePrefs(input: { hidden: string[]; shown: string[] }): { hidden: string[]; shown: string[] } {
  const hiddenSet = new Set(input.hidden);
  const shownSet = new Set<string>();
  for (const key of input.shown) {
    if (!hiddenSet.has(key)) shownSet.add(key);
  }
  return { hidden: [...hiddenSet], shown: [...shownSet] };
}

/**
 * GET /api/settings/asset-visibility
 * Returns the signed-in user's synced portfolio/picker asset visibility overrides, or `null` if
 * none have been saved on the server yet (letting the client migrate local overrides once).
 */
export async function GET(request: Request) {
  return guarded("settings/asset-visibility:get", async () => {
    await connection();
    if (mockMode()) {
      return mockResponse({ status: 200, body: { prefs: null } });
    }
    const user = await requireUser();
    if (user instanceof Response) return user;
    const [lockBlock, limited] = await Promise.all([
      requireAppLockReadAccess(db(), request, user.id),
      limitRequest(`asset-visibility-read:${user.id}`, 120),
    ]);
    if (lockBlock) return lockBlock;
    if (limited) return limited;
    const [row] = await db()
      .select({ assetVisibilityPrefs: settings.assetVisibilityPrefs })
      .from(settings)
      .where(eq(settings.userId, user.id))
      .limit(1);
    const prefs = row?.assetVisibilityPrefs ?? null;
    return Response.json({ prefs });
  });
}

/**
 * PUT /api/settings/asset-visibility
 * Saves the signed-in user's asset visibility overrides to the database so enabled/hidden stocks
 * follow the account across devices and browser restarts. Display-only preference (no step-up).
 */
export async function PUT(request: Request) {
  return guarded("settings/asset-visibility:put", async () => {
    await connection();
    const raw = await request.json().catch(() => null);
    const parsed = visibilityPrefsSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);
    const prefs = sanitizePrefs(parsed.data);
    if (mockMode()) {
      return mockResponse({ status: 200, body: { prefs } });
    }
    const user = await requireUser();
    if (user instanceof Response) return user;
    const [lockBlock, limited] = await Promise.all([
      requireAppLockReadAccess(db(), request, user.id),
      limitRequest(`asset-visibility-write:${user.id}`, 60),
    ]);
    if (lockBlock) return lockBlock;
    if (limited) return limited;

    const database = db();
    const [current] = await database.select({ userId: settings.userId }).from(settings).where(eq(settings.userId, user.id)).limit(1);
    if (current) {
      await database
        .update(settings)
        .set({ assetVisibilityPrefs: prefs })
        .where(eq(settings.userId, user.id));
    } else {
      await database
        .insert(settings)
        .values({
          userId: user.id,
          dailyLimitUnits: DEFAULT_SETTINGS.dailyLimit,
          passkeyThresholdUnits: DEFAULT_SETTINGS.passkeyThreshold,
          socialPayLimitUnits: DEFAULT_SETTINGS.socialPayLimit,
          applyLimitsInternal: false,
          telegramDailyLimitUnits: DEFAULT_SETTINGS.telegramDailyLimit ?? 100_000_000n,
          telegramRequireWebApprovalAboveUnits: DEFAULT_SETTINGS.telegramRequireWebApprovalAbove ?? 50_000_000n,
          assetVisibilityPrefs: prefs,
        })
        .onConflictDoUpdate({ target: settings.userId, set: { assetVisibilityPrefs: prefs } });
    }
    return Response.json({ prefs });
  });
}
