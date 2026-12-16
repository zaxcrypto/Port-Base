import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { betaAccessCodes, users, wallets } from "@/db/schema";
import { apiError } from "./http";
import { mockMode } from "./api/mocks";
import { getRuntimeConfig } from "./runtime-config";

/**
 * Private beta access gate for MAINNET only. The DApp is open on testnet by default: anyone can
 * sign in, onboard, provision testnet wallets, and move testnet coins without an invite. While
 * PRIVATE_BETA_ENABLED=true, mainnet actions (switching the network mode, provisioning a mainnet
 * wallet, moving real money) stay closed until one of these passes, in order:
 *
 *   1. their email is listed in BETA_ADMIN_EMAILS (team bypass),
 *   2. users.beta_access_granted_at is set (they already answered the gate),
 *   3. they already hold a MAINNET wallet row - they finished or started onboarding before the
 *      gate existed, so locking them out would strand access to their own money. A testnet-only
 *      wallet does not pass: testnet rows exist precisely because the holder never unlocked mainnet,
 *   4. they redeem a valid invite code from BETA_ACCESS_CODES or the beta_access_codes table.
 *
 * Flipping PRIVATE_BETA_ENABLED off at public launch disables the whole gate with no code change.
 * Mock mode (local dev fixtures, e2e) bypasses the gate entirely so the fixture sign-in lifecycle
 * keeps working without invite codes.
 */

export type Env = Record<string, string | undefined>;

export function privateBetaEnabled(env: Env = process.env): boolean {
  return env.PRIVATE_BETA_ENABLED?.trim().toLowerCase() === "true";
}

/** Lowercased, trimmed, one accidental leading "@" stripped - "@Team@x.com" never silently misses. */
export function normalizeBetaEmail(raw: string): string {
  const trimmed = raw.trim();
  return (trimmed.startsWith("@") ? trimmed.slice(1) : trimmed).toLowerCase();
}

export function betaAdminEmails(env: Env = process.env): string[] {
  return (env.BETA_ADMIN_EMAILS ?? "")
    .split(",")
    .map(normalizeBetaEmail)
    .filter((e) => e.length > 0);
}

export function isBetaAdmin(email: string | null | undefined, env: Env = process.env): boolean {
  if (!email) return false;
  return betaAdminEmails(env).includes(normalizeBetaEmail(email));
}

/** Invite codes compare case-insensitively and ignore surrounding whitespace, env and DB alike. */
export function normalizeBetaCode(raw: string): string {
  return raw.trim().toLowerCase();
}

export function betaEnvCodes(env: Env = process.env): string[] {
  return (env.BETA_ACCESS_CODES ?? "")
    .split(",")
    .map(normalizeBetaCode)
    .filter((c) => c.length > 0);
}

/**
 * Constant-time equality for invite codes. Both sides are hashed first so the comparison never
 * leaks length, and a fixed number of digests are always compared so the count of configured
 * codes never leaks through timing either.
 */
export function betaCodeMatches(submitted: string, configured: string): boolean {
  const a = createHash("sha256").update(submitted).digest();
  const b = createHash("sha256").update(configured).digest();
  return timingSafeEqual(a, b);
}

export function matchesAnyEnvCode(submittedNormalized: string, env: Env = process.env): boolean {
  let match = false;
  for (const configured of betaEnvCodes(env)) {
    // Never short-circuit: the loop count is fixed by configuration, not by the answer.
    if (betaCodeMatches(submittedNormalized, configured)) match = true;
  }
  return match;
}

// A pass decision is monotonic per user (grants are never revoked, admin status is static, wallet
// rows are never deleted), so positives are memoized per instance for a few minutes; a gated user
// is re-queried every call so a fresh grant is honored at once.
const BETA_PASS_TTL_MS = 5 * 60_000;
const betaPassUntil = new Map<string, number>();

/** Test hook: drop the per-instance pass cache. */
export function resetBetaAccessCacheForTests(): void {
  betaPassUntil.clear();
}

type BetaUser = { id: string; email?: string | null };

/**
 * True when the private beta gate must hold this user back from mainnet. Reads the user row fresh
 * because Better Auth's session payload does not carry custom user columns.
 */
export async function mainnetBetaGateRequired(database: Database, user: BetaUser): Promise<boolean> {
  if (mockMode()) return false;
  // The /admin runtime toggle is authoritative when set: "public" opens mainnet to everyone with no
  // redeploy. Unset falls back to PRIVATE_BETA_ENABLED exactly as before the runtime table existed.
  const runtime = await getRuntimeConfig(database);
  const gating = runtime.mainnetAccessMode !== null ? runtime.mainnetAccessMode === "private" : privateBetaEnabled();
  if (!gating) return false;
  if (isBetaAdmin(user.email)) return false;

  const knownUntil = betaPassUntil.get(user.id);
  if (knownUntil && knownUntil > Date.now()) return false;

  const [[userRow], [walletRow]] = await Promise.all([
    database
      .select({ granted: users.betaAccessGrantedAt, email: users.email })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1),
    database
      .select({ id: wallets.id })
      .from(wallets)
      .where(and(eq(wallets.userId, user.id), eq(wallets.networkMode, "mainnet")))
      .limit(1),
  ]);
  // Callers deep in the wallet funnel know only the user id; the admin check then runs on the
  // row's own email instead of the session payload.
  if (isBetaAdmin(userRow?.email)) return false;
  const pass = userRow?.granted != null || walletRow != null;
  if (pass) {
    if (betaPassUntil.size >= 5_000) betaPassUntil.clear();
    betaPassUntil.set(user.id, Date.now() + BETA_PASS_TTL_MS);
    return false;
  }
  return true;
}

/** 403 for the mainnet routes the gate hard-enforces, or null when the user may proceed. */
export async function requireMainnetBetaAccess(database: Database, user: BetaUser): Promise<Response | null> {
  if (await mainnetBetaGateRequired(database, user)) {
    return apiError(
      403,
      "MAINNET_BETA_ACCESS_REQUIRED",
      "Mainnet is in private beta. Redeem your invite code in Settings to unlock it.",
    );
  }
  return null;
}

/** Thrown by the mainnet wallet-creation backstop; routes translate it to the same 403. */
export class MainnetBetaAccessRequiredError extends Error {
  constructor() {
    super("Mainnet is in private beta. Redeem your invite code in Settings to unlock it.");
    this.name = "MainnetBetaAccessRequiredError";
  }
}

export function isMainnetBetaAccessRequiredError(error: unknown): error is MainnetBetaAccessRequiredError {
  return error instanceof MainnetBetaAccessRequiredError;
}

/**
 * The single funnel every wallet creation flows through calls this before creating a MAINNET
 * wallet: an unapproved user must never trigger mainnet wallet creation, whichever route reached
 * the funnel. Testnet wallet creation is open to every signed-in user. Reads are unaffected - a
 * user with an existing wallet row never pays for this check.
 */
export async function assertBetaAllowsWalletCreation(
  database: Database,
  user: BetaUser,
  networkMode: "mainnet" | "testnet",
): Promise<void> {
  if (networkMode !== "mainnet") return;
  if (await mainnetBetaGateRequired(database, user)) throw new MainnetBetaAccessRequiredError();
}

export type BetaRedeemResult =
  | { ok: true }
  | { ok: false; reason: "invalid_code" };

/**
 * Validates an invite code and, when valid, atomically records the grant on the user row.
 * Env codes are multi-use by nature; DB codes enforce maxUses and expiresAt inside the same
 * conditional UPDATE that spends them, so concurrent redemptions can never overspend.
 */
export async function redeemBetaCode(
  database: Database,
  user: BetaUser,
  rawCode: string,
  now: Date = new Date(),
): Promise<BetaRedeemResult> {
  const code = normalizeBetaCode(rawCode);
  if (code.length === 0 || code.length > 128) return { ok: false, reason: "invalid_code" };

  // The grant and the spend commit in one transaction: a crash between them must never burn a
  // single-use code without granting access, nor grant access without spending the use.
  const granted = await database.transaction(async (tx) => {
    let valid = matchesAnyEnvCode(code);
    if (!valid) {
      // Codes compare case-insensitively however an admin typed them into the table: the
      // submitted side is already lowercased, so folding the stored side down matches either way.
      const spent = await tx
        .update(betaAccessCodes)
        .set({ usedCount: sql`${betaAccessCodes.usedCount} + 1` })
        .where(
          and(
            sql`lower(${betaAccessCodes.code}) = ${code}`,
            sql`${betaAccessCodes.usedCount} < ${betaAccessCodes.maxUses}`,
            sql`(${betaAccessCodes.expiresAt} is null or ${betaAccessCodes.expiresAt} > ${now})`,
          ),
        )
        .returning({ code: betaAccessCodes.code });
      valid = spent.length > 0;
    }
    if (!valid) return false;

    await tx
      .update(users)
      .set({ betaAccessGrantedAt: now })
      .where(and(eq(users.id, user.id), isNull(users.betaAccessGrantedAt)));
    return true;
  });
  if (!granted) return { ok: false, reason: "invalid_code" };
  betaPassUntil.delete(user.id);
  return { ok: true };
}
