import { db } from "@/db/client";
import { adminAuditLogs } from "@/db/schema";
import { apiError } from "@/lib/http";
import { requireUser, type SessionUser } from "@/lib/session";

function parseAllowlist(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Fail-closed admin check using `ADMIN_EMAILS` and/or `ADMIN_USER_IDS`.
 * If neither env var is set, nobody is an admin.
 */
export function isAdminUser(user: Pick<SessionUser, "id" | "email"> | null | undefined): boolean {
  if (!user) return false;
  const emails = parseAllowlist(process.env.ADMIN_EMAILS);
  const ids = parseAllowlist(process.env.ADMIN_USER_IDS);
  if (emails.size === 0 && ids.size === 0) return false;
  return emails.has(user.email.toLowerCase()) || ids.has(user.id.toLowerCase());
}

/** Returns the signed-in admin user, or a 401/403 Response to return directly. */
export async function requireAdmin(): Promise<SessionUser | Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  if (!isAdminUser(user)) {
    return apiError(403, "UNAUTHORIZED", "Admin access required");
  }
  return user;
}

export async function logAdminAction(
  admin: Pick<SessionUser, "id" | "email">,
  action: string,
  details: Record<string, unknown>,
): Promise<void> {
  await db().insert(adminAuditLogs).values({
    adminUserId: admin.id,
    adminEmail: admin.email,
    action,
    details,
  });
}
