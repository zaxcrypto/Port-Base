import { connection } from "next/server";
import { z } from "zod";
import { desc } from "drizzle-orm";
import { db } from "@/db/client";
import { betaAccessCodes } from "@/db/schema";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import { privateBetaEnabled } from "@/lib/beta-access";
import { badRequest, guarded } from "@/lib/http";
import { defaultNetworkMode } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";
import { getRuntimeConfig, writeRuntimeConfig } from "@/lib/runtime-config";

export const maxDuration = 10;

const putSchema = z
  .object({
    defaultNetworkMode: z.enum(["mainnet", "testnet"]).nullable().optional(),
    mainnetAccessMode: z.enum(["private", "public"]).nullable().optional(),
    callsGlobalEnabled: z.boolean().optional(),
    callsAdminEnabled: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.defaultNetworkMode !== undefined ||
      v.mainnetAccessMode !== undefined ||
      v.callsGlobalEnabled !== undefined ||
      v.callsAdminEnabled !== undefined,
    {
      message: "At least one setting must be provided",
    },
  );

/**
 * GET /api/admin/access - the runtime access & network toggles exactly as stored (null = env
 * fallback), their effective resolution, and every DB-backed beta invite code. Powers the
 * Access & Network tab of /admin; fetched only when that tab is active.
 */
export async function GET() {
  return guarded("admin/access:get", async () => {
    await connection();
    const admin = await requireAdmin();
    if (admin instanceof Response) return admin;
    const limited = await limitRequest(`admin-access-read:${admin.id}`, 60);
    if (limited) return limited;

    const database = db();
    const [config, codes] = await Promise.all([
      getRuntimeConfig(database),
      database.select().from(betaAccessCodes).orderBy(desc(betaAccessCodes.createdAt)).limit(200),
    ]);

    return Response.json({
      config: {
        defaultNetworkMode: config.defaultNetworkMode,
        mainnetAccessMode: config.mainnetAccessMode,
        callsGlobalEnabled: config.callsGlobalEnabled,
        callsAdminEnabled: config.callsAdminEnabled,
        updatedAt: config.updatedAt?.toISOString() ?? null,
      },
      effective: {
        defaultNetworkMode: config.defaultNetworkMode ?? defaultNetworkMode(),
        mainnetAccessMode:
          config.mainnetAccessMode !== null
            ? config.mainnetAccessMode
            : privateBetaEnabled()
              ? "private"
              : "public",
        callsGlobalEnabled: config.callsGlobalEnabled,
        callsAdminEnabled: config.callsAdminEnabled,
        envDefaultNetworkMode: defaultNetworkMode(),
        envMainnetAccessMode: privateBetaEnabled() ? "private" : "public",
      },
      codes: codes.map((c) => ({
        code: c.code,
        maxUses: c.maxUses,
        usedCount: c.usedCount,
        expiresAt: c.expiresAt?.toISOString() ?? null,
        createdAt: c.createdAt.toISOString(),
      })),
    });
  });
}

/**
 * PUT /api/admin/access - writes one or both runtime toggles. Null clears a toggle back to its
 * env fallback. Takes effect across the deployment within seconds (per-instance cache TTL),
 * without a redeploy. Every write is audit-logged.
 */
export async function PUT(request: Request) {
  return guarded("admin/access:put", async () => {
    await connection();
    const admin = await requireAdmin();
    if (admin instanceof Response) return admin;
    const limited = await limitRequest(`admin-access-write:${admin.id}`, 20);
    if (limited) return limited;

    const parsed = putSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    const config = await writeRuntimeConfig(db(), parsed.data);
    await logAdminAction(admin, "runtime_config.update", {
      defaultNetworkMode: parsed.data.defaultNetworkMode,
      mainnetAccessMode: parsed.data.mainnetAccessMode,
      callsGlobalEnabled: parsed.data.callsGlobalEnabled,
      callsAdminEnabled: parsed.data.callsAdminEnabled,
    });

    return Response.json({
      config: {
        defaultNetworkMode: config.defaultNetworkMode,
        mainnetAccessMode: config.mainnetAccessMode,
        callsGlobalEnabled: config.callsGlobalEnabled,
        callsAdminEnabled: config.callsAdminEnabled,
        updatedAt: config.updatedAt?.toISOString() ?? null,
      },
    });
  });
}
