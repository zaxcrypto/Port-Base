import { createHmac, timingSafeEqual } from "node:crypto";
import { asc, eq, inArray, lt } from "drizzle-orm";
import type { Database } from "@/db/client";
import { usedSwapQuoteJtis } from "@/db/schema";
import { claimLinkSecret } from "./env";

/**
 * Integrity for swap quote tokens. The quote a user executes carries the sell token, buy token,
 * sell amount and slippage they reviewed; before this it was plain base64 JSON, so anyone could
 * forge or tamper with it (widen slippage to 49%, swap the pair, inflate amounts) and only the
 * passkey action binding limited the damage. Now the server HMAC-signs every token it mints and
 * execution refuses anything that does not verify. Server-only module: never import from client
 * components (`lib/swap.ts` stays secret-free because it ships to the browser).
 */
export interface SwapQuoteTokenPayload {
  v: number;
  /** The authenticated user the quote was minted for; execution refuses any other account. */
  userId: string;
  /** Single-use quote ID; execution consumes it so one quote can never swap twice. */
  jti: string;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  buyAmount: string;
  slippageBps: number;
  exp: number;
  provider?: string;
}

function swapQuoteSecret(explicitSecret?: string): string {
  if (explicitSecret && explicitSecret.length >= 16) return explicitSecret;
  return claimLinkSecret();
}

const hmacKey = (secret: string) => `fazer-swap-quote:v1:${secret}`;

/** Signs the exact quote payload; the token is `body.sig` like the send-quote tokens. */
export function signSwapQuotePayload(
  payload: SwapQuoteTokenPayload,
  options?: { secret?: string },
): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", hmacKey(swapQuoteSecret(options?.secret)))
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}

/**
 * Verifies a swap quote token's HMAC and decodes its payload. Returns null for anything
 * unsigned, tampered, or malformed - execution must treat null as a hard reject.
 */
export function verifySwapQuoteToken(
  token: string,
  options?: { secret?: string },
): SwapQuoteTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, sig] = parts;
  const expectedSig = createHmac("sha256", hmacKey(swapQuoteSecret(options?.secret)))
    .update(body)
    .digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (
    typeof parsed.userId !== "string" ||
    parsed.userId.length === 0 ||
    typeof parsed.jti !== "string" ||
    parsed.jti.length === 0 ||
    typeof parsed.sellToken !== "string" ||
    typeof parsed.buyToken !== "string" ||
    typeof parsed.sellAmount !== "string" ||
    typeof parsed.buyAmount !== "string" ||
    typeof parsed.slippageBps !== "number" ||
    typeof parsed.exp !== "number"
  ) {
    return null;
  }
  return {
    v: typeof parsed.v === "number" ? parsed.v : 1,
    userId: parsed.userId,
    jti: parsed.jti,
    sellToken: parsed.sellToken,
    buyToken: parsed.buyToken,
    sellAmount: parsed.sellAmount,
    buyAmount: parsed.buyAmount,
    slippageBps: parsed.slippageBps,
    exp: parsed.exp,
    ...(typeof parsed.provider === "string" ? { provider: parsed.provider } : {}),
  };
}

/**
 * Single-use quote replay protection, backed by the `used_swap_quote_jtis` primary key so the
 * claim is atomic across every Vercel instance - an in-memory map would let the same token
 * execute once per instance. Postgres errors fail closed (throw), never silently degrade.
 */

/** True when this quote ID already executed (or is mid-execution) and must not run again. */
export async function isSwapQuoteJtiUsed(database: Database, jti: string): Promise<boolean> {
  const rows = await database
    .select({ jti: usedSwapQuoteJtis.jti })
    .from(usedSwapQuoteJtis)
    .where(eq(usedSwapQuoteJtis.jti, jti))
    .limit(1);
  return rows.length > 0;
}

/**
 * Atomically claims a quote ID: true for the first caller, false for every later one. Called
 * only after the user's approval has passed so a wrong PIN or cancelled passkey never burns
 * the quote - but always before any on-chain work, so two concurrent executions of the same
 * token can never both proceed. `expiresAt` mirrors the token's `exp` for the pruner.
 */
export async function claimSwapQuoteJti(database: Database, jti: string, expiresAt: Date): Promise<boolean> {
  const rows = await database
    .insert(usedSwapQuoteJtis)
    .values({ jti, expiresAt })
    .onConflictDoNothing({ target: usedSwapQuoteJtis.jti })
    .returning({ jti: usedSwapQuoteJtis.jti });
  return rows.length > 0;
}

/** Deletes a bounded batch of dead rows so the table stays small off the hot path. */
export async function pruneExpiredSwapQuoteJtis(database: Database, now: Date = new Date(), limit = 100): Promise<number> {
  const expired = await database
    .select({ jti: usedSwapQuoteJtis.jti })
    .from(usedSwapQuoteJtis)
    .where(lt(usedSwapQuoteJtis.expiresAt, now))
    .orderBy(asc(usedSwapQuoteJtis.expiresAt))
    .limit(limit);
  if (expired.length === 0) return 0;
  const jtis = expired.map((row) => row.jti);
  await database.delete(usedSwapQuoteJtis).where(inArray(usedSwapQuoteJtis.jti, jtis));
  return jtis.length;
}
