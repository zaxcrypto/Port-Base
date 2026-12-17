import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { generateAuthenticationOptions, verifyAuthenticationResponse, type AuthenticationResponseJSON } from "@simplewebauthn/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { passkeys, stepUpChallenges } from "@/db/schema";
import type { NetworkMode } from "./network-mode";
import type { stepUpRequest } from "./api/contract";
import { parseUsdc } from "./chain";
import { parseAssetUnits } from "./parse-asset-units";
import { registryEntryBySymbol } from "./tokenized-stock-registry";
import type { Platform } from "./platforms";

/**
 * Passkey step-up: a fresh fingerprint, face or PIN check for one specific action. Each approval is
 * bound to a hash of that action (a payment's recipient, amount and idempotency key, a settings change,
 * setting a new password, or changing the account's passkeys), used once and valid for a few minutes, so
 * an approval captured for one payment can never authorise a different one. A new password is never part
 * of the hash: a fast hash of it must not be stored.
 */

export const STEP_UP_TTL_MS = 3 * 60 * 1000;

export type StepUpAction =
  | {
      type: "payment";
      platform: Platform;
      handle: string;
      amountUnits: bigint;
      idempotencyKey: string;
      /** Asset symbol for non-USDC mainnet sends (ETH or a live B20 stock); absent/USDC hashes as before. */
      token?: string;
      networkMode?: NetworkMode;
    }
  | {
      type: "transfer";
      kind: "crypto_send" | "bridge" | "gateway_deposit" | "gateway_mint" | "fazer_send" | "vault" | "swap";
      chain: string;
      recipient: string;
      amountUnits: bigint;
      idempotencyKey: string;
      /** Asset symbol for non-USDC-denominated sends/swaps (ETH or a live B20 stock); absent/USDC hashes as before. */
      token?: string;
      networkMode?: NetworkMode;
    }
  | {
      type: "settings";
      dailyLimitUnits: bigint;
      passkeyThresholdUnits: bigint;
      socialPayLimitUnits?: bigint;
      xReplies?: boolean;
      applyLimitsInternal?: boolean;
      xReplyLimitUnits?: bigint | null;
      telegramBot?: boolean;
      telegramPerTxLimitUnits?: bigint | null;
      telegramDailyLimitUnits?: bigint;
      telegramRequireWebApprovalAboveUnits?: bigint;
      appLockEnabled?: boolean;
      appLockTimeoutMinutes?: 30 | 60 | 120 | 300;
    }
  | { type: "password" }
  | { type: "passkeys" }
  | { type: "two_step_setup" }
  | { type: "two_factor_setup" }
  | { type: "profile_privacy"; isPrivate: boolean }
  | { type: "wallet_privacy"; walletPublic: boolean }
  | { type: "account_unlink"; platform: Platform };


/**
 * Builds the exact action a passkey approval binds from a step-up request body. Lives here (not in
 * the route) so tests can prove the hash the client signs equals the hash the executing route
 * reconstructs - the unit semantics (USDC envelope vs asset-native precision) must never drift.
 */
export function stepUpActionFromRequest(body: z.infer<typeof stepUpRequest>, mode: NetworkMode): StepUpAction {
  switch (body.type) {
    case "payment": {
      // The approval must bind the exact asset typed: a non-USDC token hashes its own base units
      // and symbol, while USDC keeps the historical 6-decimal parse.
      const token = body.token?.trim().toUpperCase();
      const decimals = !token || token === "USDC" ? 6 : token === "ETH" ? 18 : (registryEntryBySymbol(token)?.decimals ?? 6);
      return {
        type: "payment",
        platform: body.platform,
        handle: body.handle,
        amountUnits: decimals === 6 ? parseUsdc(body.amount) : parseAssetUnits(body.amount, decimals),
        idempotencyKey: body.idempotencyKey,
        token,
        networkMode: mode,
      };
    }
    case "transfer": {
      // USDC-denominated kinds (bridge, gateway, vault, sends) keep the historical 6-decimal parse;
      // a tokenised action (a swap's sell asset) must hash the exact asset precision the executing
      // route reconstructs, or the approval never matches - and rounded input never silently signs.
      const token = body.token?.trim().toUpperCase();
      const decimals = !token || token === "USDC" ? 6 : token === "ETH" ? 18 : (registryEntryBySymbol(token)?.decimals ?? 6);
      return {
        type: "transfer",
        kind: body.kind,
        chain: body.chain,
        recipient: body.recipient,
        amountUnits: parseAssetUnits(body.amount, decimals),
        idempotencyKey: body.idempotencyKey,
        token,
        networkMode: mode,
      };
    }
    case "settings":
      return {
        type: "settings",
        dailyLimitUnits: parseUsdc(body.dailyLimit),
        // Deprecated field: the approval threshold is pinned to 0 (every transfer authenticates), so
        // the action hash always uses 0n and PUT /api/settings verifies against the same value.
        passkeyThresholdUnits: 0n,
        socialPayLimitUnits: body.socialPayLimit !== undefined ? parseUsdc(body.socialPayLimit) : undefined,
        xReplies: body.xReplies,
        applyLimitsInternal: body.applyLimitsInternal,
        xReplyLimitUnits: body.xReplyLimit !== undefined && body.xReplyLimit !== null ? parseUsdc(body.xReplyLimit) : null,
        telegramBot: body.telegramBot,
        telegramPerTxLimitUnits:
          body.telegramPerTxLimit !== undefined && body.telegramPerTxLimit !== null
            ? parseUsdc(body.telegramPerTxLimit)
            : null,
        telegramDailyLimitUnits: body.telegramDailyLimit !== undefined ? parseUsdc(body.telegramDailyLimit) : undefined,
        telegramRequireWebApprovalAboveUnits:
          body.telegramRequireWebApprovalAbove !== undefined ? parseUsdc(body.telegramRequireWebApprovalAbove) : undefined,
        appLockEnabled: body.appLockEnabled,
        appLockTimeoutMinutes: body.appLockTimeoutMinutes,
      };
    case "password":
    case "passkeys":
    case "two_step_setup":
    case "two_factor_setup":
      return { type: body.type };
    case "profile_privacy":
      return { type: "profile_privacy", isPrivate: body.isPrivate };
    case "wallet_privacy":
      return { type: "wallet_privacy", walletPublic: body.walletPublic };
    case "account_unlink":
      return { type: "account_unlink", platform: body.platform };
  }
}

/** Where passkeys are valid: the site's hostname and origin. */
export interface StepUpRp {
  rpId: string;
  origin: string;
}

export function stepUpRp(siteUrl: string): StepUpRp {
  const url = new URL(siteUrl);
  return { rpId: url.hostname, origin: url.origin };
}

/** X recipients hash as they did before other platforms, so approvals in flight across a deploy still match. */
const recipientOf = (platform: Platform, handle: string) => (platform === "x" ? handle.toLowerCase() : `${platform}:${handle.toLowerCase()}`);

function canonical(action: StepUpAction): string {
  // Mainnet keeps the pre-network-mode canonical form so a three-minute approval already in flight
  // across a deploy is not invalidated. Testnet carries an explicit suffix; therefore an approval
  // created in either mode can never verify against the other mode.
  const networkSuffix = (a: { networkMode?: NetworkMode }) => (a.networkMode === "testnet" ? "|testnet" : "");
  switch (action.type) {
    case "payment":
      // USDC payments keep the exact historical hash; a different asset changes what is approved.
      return `payment|${recipientOf(action.platform, action.handle)}|${action.amountUnits}|${action.idempotencyKey.toLowerCase()}${action.token && action.token !== "USDC" ? `|${action.token.toUpperCase()}` : ""}${networkSuffix(action)}`;
    case "transfer":
      return `transfer|${action.kind}|${action.chain}|${action.recipient.toLowerCase()}|${action.amountUnits}|${action.idempotencyKey.toLowerCase()}${action.token && action.token !== "USDC" ? `|${action.token.toUpperCase()}` : ""}${networkSuffix(action)}`;
    case "settings":
      // Unset fields hash as they did before. A null channel override means "inherit the social pay
      // limit", which resolves to the same stored state as an absent override, so it hashes the same.
      return (
        `settings|${action.dailyLimitUnits}|${action.passkeyThresholdUnits}` +
        `${action.socialPayLimitUnits !== undefined ? `|social:${action.socialPayLimitUnits}` : ""}` +
        `${action.xReplies ? "|x-replies" : ""}` +
        `${action.applyLimitsInternal ? "|internal-limits" : ""}` +
        `${action.xReplyLimitUnits !== undefined && action.xReplyLimitUnits !== null ? `|x-limit:${action.xReplyLimitUnits}` : ""}` +
        `${action.telegramBot ? "|tg-bot" : ""}` +
        `${action.telegramPerTxLimitUnits !== undefined && action.telegramPerTxLimitUnits !== null ? `|tg-tx:${action.telegramPerTxLimitUnits}` : ""}` +
        `${action.telegramDailyLimitUnits !== undefined ? `|tg-day:${action.telegramDailyLimitUnits}` : ""}` +
        `${action.telegramRequireWebApprovalAboveUnits !== undefined ? `|tg-web:${action.telegramRequireWebApprovalAboveUnits}` : ""}` +
        `${action.appLockEnabled !== undefined ? `|app-lock:${action.appLockEnabled ? "on" : "off"}` : ""}` +
        `${action.appLockTimeoutMinutes !== undefined ? `|app-lock-min:${action.appLockTimeoutMinutes}` : ""}`
      );
    case "password":
    case "passkeys":
    case "two_step_setup":
    case "two_factor_setup":
      return action.type.replace(/_/g, "-");
    case "profile_privacy":
      return `profile-privacy|${action.isPrivate ? "private" : "public"}`;
    case "wallet_privacy":
      return `wallet-privacy|${action.walletPublic ? "public" : "private"}`;
    case "account_unlink":
      return `account-unlink|${action.platform}`;
  }
}

export function actionHash(action: StepUpAction): string {
  return createHash("sha256").update(canonical(action)).digest("hex");
}

export async function createStepUp(db: Database, p: { userId: string; action: StepUpAction; rp: StepUpRp; now?: Date }) {
  const now = p.now ?? new Date();
  const creds = await db
    .select({ id: passkeys.credentialID, transports: passkeys.transports })
    .from(passkeys)
    .where(eq(passkeys.userId, p.userId));
  if (creds.length === 0) return { ok: false, reason: "no_passkey" } as const;

  const options = await generateAuthenticationOptions({
    rpID: p.rp.rpId,
    challenge: randomBytes(32),
    userVerification: "required",
    timeout: STEP_UP_TTL_MS,
    allowCredentials: creds.map((c) => ({
      id: c.id,
      transports: c.transports ? (c.transports.split(",").filter(Boolean) as AuthenticatorTransport[]) : undefined,
    })),
  });

  await db.insert(stepUpChallenges).values({
    userId: p.userId,
    challenge: options.challenge,
    actionHash: actionHash(p.action),
    createdAt: now,
    expiresAt: new Date(now.getTime() + STEP_UP_TTL_MS),
  });
  return { ok: true, options: { ...options, hints: ["client-device"] as const } } as const;
}

type AuthenticatorTransport = "ble" | "cable" | "hybrid" | "internal" | "nfc" | "smart-card" | "usb";

export type StepUpFailure =
  | "malformed"
  | "no_challenge"
  | "already_used"
  | "expired"
  | "action_mismatch"
  | "unknown_credential"
  | "invalid_signature";

const assertionSchema = z.object({
  id: z.string().min(1),
  rawId: z.string().min(1),
  type: z.literal("public-key"),
  response: z.object({
    clientDataJSON: z.string().min(1),
    authenticatorData: z.string().min(1),
    signature: z.string().min(1),
    userHandle: z.string().optional(),
  }),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
});

function readChallenge(clientDataJSON: string): string | null {
  try {
    const parsed = JSON.parse(Buffer.from(clientDataJSON, "base64url").toString("utf8")) as { challenge?: unknown };
    return typeof parsed.challenge === "string" && parsed.challenge.length > 0 ? parsed.challenge : null;
  } catch {
    return null;
  }
}

const sameHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function verifyStepUp(
  db: Database,
  p: { userId: string; action: StepUpAction; assertion: string; rp: StepUpRp; now?: Date },
): Promise<{ ok: true } | { ok: false; reason: StepUpFailure }> {
  const now = p.now ?? new Date();

  let response: AuthenticationResponseJSON;
  try {
    response = assertionSchema.parse(JSON.parse(p.assertion)) as AuthenticationResponseJSON;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const challenge = readChallenge(response.response.clientDataJSON);
  if (!challenge) return { ok: false, reason: "malformed" };

  // Consume first, atomically, while fetching the passkey credential in parallel: whatever happens
  // next, this approval cannot be tried again, and we save a full DB round-trip.
  const [[row], [cred]] = await Promise.all([
    db
      .update(stepUpChallenges)
      .set({ consumedAt: now })
      .where(and(eq(stepUpChallenges.userId, p.userId), eq(stepUpChallenges.challenge, challenge), isNull(stepUpChallenges.consumedAt)))
      .returning(),
    db
      .select()
      .from(passkeys)
      .where(and(eq(passkeys.userId, p.userId), eq(passkeys.credentialID, response.id))),
  ]);
  if (!row) {
    const [used] = await db
      .select({ id: stepUpChallenges.id })
      .from(stepUpChallenges)
      .where(and(eq(stepUpChallenges.userId, p.userId), eq(stepUpChallenges.challenge, challenge)));
    return { ok: false, reason: used ? "already_used" : "no_challenge" };
  }
  if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  if (!sameHex(row.actionHash, actionHash(p.action))) return { ok: false, reason: "action_mismatch" };
  if (!cred) return { ok: false, reason: "unknown_credential" };

  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: row.challenge,
      expectedOrigin: p.rp.origin,
      expectedRPID: p.rp.rpId,
      requireUserVerification: true,
      credential: {
        id: cred.credentialID,
        publicKey: new Uint8Array(Buffer.from(cred.publicKey, "base64")),
        counter: cred.counter,
        transports: cred.transports ? (cred.transports.split(",").filter(Boolean) as AuthenticatorTransport[]) : undefined,
      },
    });
    if (!result.verified) return { ok: false, reason: "invalid_signature" };
    if (result.authenticationInfo.newCounter !== cred.counter || cred.counter > 0) {
      await db.update(passkeys).set({ counter: result.authenticationInfo.newCounter }).where(eq(passkeys.id, cred.id));
    }
    return { ok: true };
  } catch {
    // Bad signature, wrong origin or RP, no user verification, or a counter that went backwards.
    return { ok: false, reason: "invalid_signature" };
  }
}
