import { connection } from "next/server";
import { networkModeFromRequest } from "@/lib/network-mode";
import { cookies } from "next/headers";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db/client";
import { chatParticipants } from "@/db/schema";
import { publishChatEvent } from "@/lib/chat-events";
import { approvalStatus } from "@/lib/approval-password";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { mockMode } from "@/lib/api/mocks";
import { circleWalletProvider } from "@/lib/circle";
import { apiError, guarded } from "@/lib/http";
import { notifySafe } from "@/lib/notifications";
import {
  claimProfile,
  getOwnProfile,
  isUsernameAvailable,
  normalizeUsername,
  updateOwnProfile,
} from "@/lib/profiles";
import { sanitizeBio } from "@/lib/profile-fields";
import { limitRequest } from "@/lib/rate-limit";
import { requireUserAllowingSetup } from "@/lib/session";
import { ensureWallet } from "@/lib/wallets";

const MOCK_USERNAME_REGEX = /^[a-z0-9](?:[a-z0-9_.]{1,18}[a-z0-9])$/;
const mockTaken = new Set(["steve", "ella", "vitalik.eth", "elonmusk", "jack", "fazer", "admin"]);
let mockMine: string | null = null;

/**
 * GET /api/profile?name=x -> checks Fazer ID availability (Twitter/Instagram-style unique check).
 * GET /api/profile        -> returns current user's setup stage & claimed Fazer ID.
 */
export async function GET(request: Request) {
  return guarded("profile:get", async () => {
    await connection();

    if (mockMode()) {
      const stage = (await cookies()).get("fazer_mock_session")?.value;
      const name = new URL(request.url).searchParams.get("name");
      if (name !== null) {
        const n = normalizeUsername(name);
        return Response.json({
          name: n,
          valid: MOCK_USERNAME_REGEX.test(n),
          available: MOCK_USERNAME_REGEX.test(n) && !mockTaken.has(n),
        });
      }
      return Response.json({
        passwordSet: stage === "profile" || stage === "ready",
        username: stage === "ready" ? mockMine : null,
      });
    }

    const user = await requireUserAllowingSetup();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`profile-get:${user.id}`, 90);
    if (limited) return limited;

    const name = new URL(request.url).searchParams.get("name");
    if (name !== null) {
      const result = await isUsernameAvailable(db(), name);
      return Response.json(result);
    }

    const [approvals, profile] = await Promise.all([
      approvalStatus(db(), user.id),
      getOwnProfile(db(), user.id),
    ]);
    if (profile) {
      const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
      if (lockBlock) return lockBlock;
    }

    return Response.json({
      passwordSet: approvals.password,
      username: profile?.username ?? null,
      displayName: profile?.displayName ?? null,
      avatarUrl: profile?.avatarUrl ?? null,
      bio: profile?.bio ?? null,
      discoverable: profile?.discoverable ?? true,
    });
  });
}

/**
 * POST /api/profile { username, displayName? }
 * Permanently binds a unique, case-insensitive Fazer ID (`@username`) 1-to-1 to the signed-in user's account.
 */
export async function POST(request: Request) {
  return guarded("profile:post", async () => {
    await connection();

    if (mockMode()) {
      if ((await cookies()).get("fazer_mock_session")?.value !== "profile") {
        return apiError(403, "UNAUTHORIZED", "Set your password first");
      }
      const body = (await request.json().catch(() => null)) as { username?: unknown } | null;
      const n = normalizeUsername(typeof body?.username === "string" ? body.username : "");
      if (!MOCK_USERNAME_REGEX.test(n)) return apiError(400, "BAD_REQUEST", "3-20 letters, numbers, _ or .");
      if (mockTaken.has(n)) return apiError(409, "CONFLICT", `@${n} is taken`);
      mockTaken.add(n);
      mockMine = n;
      const response = Response.json({ username: n });
      response.headers.set("Set-Cookie", "fazer_mock_session=ready; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000");
    response.headers.append("Set-Cookie", "fazer_mock_onboarded=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000");
      return response;
    }

    const user = await requireUserAllowingSetup();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`profile-post:${user.id}`, 15);
    if (limited) return limited;

    const existingProfile = await getOwnProfile(db(), user.id);
    if (existingProfile) {
      const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
      if (lockBlock) return lockBlock;
    }

    const approvals = await approvalStatus(db(), user.id);
    if (!approvals.password) {
      return apiError(403, "UNAUTHORIZED", "Set your approval password first");
    }

    const body = (await request.json().catch(() => null)) as {
      username?: unknown;
      displayName?: unknown;
    } | null;

    const rawUsername = typeof body?.username === "string" ? body.username : "";
    const rawDisplayName =
      typeof body?.displayName === "string" && body.displayName.trim()
        ? body.displayName.trim().slice(0, 60)
        : user.name || normalizeUsername(rawUsername);

    const claimed = await claimProfile(db(), {
      userId: user.id,
      username: rawUsername,
      displayName: rawDisplayName,
    });

    if (!claimed.ok) {
      if (claimed.reason === "invalid") return apiError(400, "BAD_REQUEST", claimed.message);
      return apiError(409, "CONFLICT", claimed.message);
    }

    // Ensure the user's primary Circle wallet is provisioned as part of onboarding.
    const mode = networkModeFromRequest(request);
    await ensureWallet(db(), user.id, circleWalletProvider, { networkMode: mode });
    await notifySafe(db(), {
      userId: user.id,
      networkMode: mode,
      type: "system",
      title: "Welcome to Fazer",
      body: mode === "mainnet" ? "Your Fazer wallet is ready on Base." : "Your Fazer wallet is initialized on Arc Testnet.",
      dedupeKey: `system:welcome:${user.id}`,
    });

    return Response.json(claimed.profile);
  });
}

/**
 * PUT /api/profile { username?, displayName? }
 * Updates the signed-in user's Fazer ID (`@username`) and/or display name in PostgreSQL.
 */
export async function PUT(request: Request) {
  return guarded("profile:put", async () => {
    await connection();

    if (mockMode()) {
      const body = (await request.json().catch(() => null)) as {
        username?: unknown;
        displayName?: unknown;
        bio?: unknown;
        discoverable?: unknown;
      } | null;
      const n = normalizeUsername(typeof body?.username === "string" ? body.username : "");
      if (mockMine && body?.username !== undefined && n !== mockMine.toLowerCase()) {
        return apiError(409, "CONFLICT", "Your Fazer ID (@username) is permanent and cannot be changed");
      }
      if (n && !MOCK_USERNAME_REGEX.test(n)) {
        return apiError(400, "BAD_REQUEST", "3-20 letters, numbers, _ or .");
      }
      if (n && mockTaken.has(n)) {
        return apiError(409, "CONFLICT", `@${n} is taken`);
      }
      if (n) mockMine = n;
      return Response.json({
        username: mockMine ?? n,
        displayName: typeof body?.displayName === "string" ? body.displayName.trim() : mockMine ?? n,
        avatarUrl: "/ai-avatars/grok-bot.svg",
        bio: typeof body?.bio === "string" ? body.bio.trim() || null : null,
        discoverable: typeof body?.discoverable === "boolean" ? body.discoverable : true,
      });
    }

    const user = await requireUserAllowingSetup();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`profile-put:${user.id}`, 30);
    if (limited) return limited;

    const body = (await request.json().catch(() => null)) as {
      username?: unknown;
      displayName?: unknown;
      bio?: unknown;
      discoverable?: unknown;
    } | null;

    const rawUsername = typeof body?.username === "string" ? body.username : undefined;
    const rawDisplayName = typeof body?.displayName === "string" ? body.displayName : undefined;
    const hasBio = body !== null && "bio" in body && body.bio !== undefined;
    const hasDiscoverable = body !== null && "discoverable" in body && body.discoverable !== undefined;

    if (rawUsername === undefined && rawDisplayName === undefined && !hasBio && !hasDiscoverable) {
      return apiError(400, "BAD_REQUEST", "Provide username or displayName to update");
    }

    let rawBio: string | null | undefined;
    if (hasBio) {
      const sanitized = sanitizeBio(body?.bio);
      if (!sanitized.ok) return apiError(400, "BAD_REQUEST", sanitized.message);
      rawBio = sanitized.bio;
    }

    let rawDiscoverable: boolean | undefined;
    if (hasDiscoverable) {
      if (typeof body?.discoverable !== "boolean") {
        return apiError(400, "BAD_REQUEST", "discoverable must be a boolean");
      }
      rawDiscoverable = body.discoverable;
    }

    const existingProfile = await getOwnProfile(db(), user.id);
    if (existingProfile) {
      const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
      if (lockBlock) return lockBlock;
    }
    if (!existingProfile) {
      const approvals = await approvalStatus(db(), user.id);
      if (!approvals.password) {
        return apiError(403, "UNAUTHORIZED", "Set your approval password first");
      }
    }

    const updated = await updateOwnProfile(db(), {
      userId: user.id,
      ...(rawUsername !== undefined ? { username: rawUsername } : {}),
      ...(rawDisplayName !== undefined ? { displayName: rawDisplayName } : {}),
      ...(rawBio !== undefined ? { bio: rawBio } : {}),
      ...(rawDiscoverable !== undefined ? { discoverable: rawDiscoverable } : {}),
    });

    if (!updated.ok) {
      if (updated.reason === "invalid") return apiError(400, "BAD_REQUEST", updated.message);
      if (updated.reason === "not_found") return apiError(404, "NOT_FOUND", updated.message);
      return apiError(409, "CONFLICT", updated.message);
    }

    if (!existingProfile) {
      await ensureWallet(db(), user.id, circleWalletProvider);
    }

    // Push the fresh name/avatar/bio to every chat peer so inbox rows and thread headers update
    // live without a reload. Best-effort only: pub/sub must never fail a profile write.
    try {
      const database = db();
      const myParts = await database
        .select({ conversationId: chatParticipants.conversationId })
        .from(chatParticipants)
        .where(eq(chatParticipants.userId, user.id));
      if (myParts.length > 0) {
        const peerRows = await database
          .select({ userId: chatParticipants.userId })
          .from(chatParticipants)
          .where(
            and(
              inArray(chatParticipants.conversationId, myParts.map((r) => r.conversationId)),
              ne(chatParticipants.userId, user.id),
            ),
          );
        const peerIds = [...new Set(peerRows.map((r) => r.userId))];
        await publishChatEvent(database, [user.id, ...peerIds], {
          type: "profile:updated",
          userId: user.id,
          data: {
            name: updated.profile.displayName,
            avatar: updated.profile.avatarUrl,
            bio: updated.profile.bio,
          },
        });
      }
    } catch {
      /* best-effort only */
    }

    return Response.json(updated.profile);
  });
}
