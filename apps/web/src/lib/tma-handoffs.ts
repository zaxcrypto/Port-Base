import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { tmaHandoffs } from "@/db/schema";

/**
 * Telegram Mini App sign-in handoffs (`tma_handoffs` in schema.ts). Google refuses OAuth inside
 * Telegram's WebView, so sign-in there works in two browsers:
 *
 * 1. The mini app, proving its Telegram user with signed init data, asks for a handoff token and opens
 *    the system browser on /api/auth/tma/google?t=<token>.
 * 2. Google sign-in finishes there; /api/auth/tma/complete binds the token to that Fazer user and mints
 *    a fresh one-time exchange code, storing only its SHA-256.
 * 3. The browser goes back into Telegram with `startapp=auth_<code>`, and the mini app trades the code,
 *    once, for a session, proving with init data that it is the same Telegram user who started.
 *
 * The token travels in a link anyone could be handed, so it is never exchangeable: someone who made a
 * handoff and talked a victim into finishing it learns nothing that /exchange accepts. Only the browser
 * that finished the sign-in sees the code. And the code only works for the Telegram user who started the
 * handoff, so nobody can sign someone else's mini app into their own account by sending them a code
 * (login CSRF). Everything dies ten minutes after the token was made.
 */

/** How long a handoff stays usable: enough to open a browser, sign in, and come back. */
export const TMA_HANDOFF_TTL_MS = 10 * 60 * 1000;

/** Handoff tokens and exchange codes are both 32-byte random base64url strings (43 chars). */
export const TMA_HANDOFF_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const TMA_EXCHANGE_CODE_PATTERN = TMA_HANDOFF_TOKEN_PATTERN;

const randomCode = () => randomBytes(32).toString("base64url");
const codeHash = (code: string) => createHash("sha256").update(code).digest("hex");

/** A fresh single-use handoff token for the verified Telegram user `telegramUserId`, for /api/auth/tma/google?t=. */
export async function createHandoff(db: Database, telegramUserId: string, now: Date = new Date()): Promise<string> {
  const token = randomCode();
  await db.insert(tmaHandoffs).values({ token, telegramUserId, expiresAt: new Date(now.getTime() + TMA_HANDOFF_TTL_MS) });
  return token;
}

export async function readHandoff(db: Database, token: string) {
  const [row] = await db.select().from(tmaHandoffs).where(eq(tmaHandoffs.token, token));
  return row ?? null;
}

/** Whether an external-browser sign-in may use this token to continue to Google. */
export function handoffUsable(row: { expiresAt: Date; usedAt: Date | null }, now: Date = new Date()): boolean {
  return row.usedAt === null && row.expiresAt.getTime() > now.getTime();
}

/**
 * Binds the handoff to the user whose Google sign-in just finished and returns a fresh exchange code
 * for /complete to send into Telegram, or null when the token is unknown, expired, already exchanged,
 * or bound to someone else (a second person finishing sign-in on a shared link never takes over the
 * first one's handoff). A retry by the same user, while unused and unexpired, succeeds with a new code
 * that replaces the old one, which stops working.
 */
export async function bindHandoff(db: Database, token: string, userId: string, now: Date = new Date()): Promise<string | null> {
  const code = randomCode();
  const bound = await db
    .update(tmaHandoffs)
    .set({ userId, exchangeCodeHash: codeHash(code) })
    .where(
      and(
        eq(tmaHandoffs.token, token),
        or(isNull(tmaHandoffs.userId), eq(tmaHandoffs.userId, userId)),
        isNull(tmaHandoffs.usedAt),
        gt(tmaHandoffs.expiresAt, now),
      ),
    )
    .returning({ token: tmaHandoffs.token });
  return bound.length > 0 ? code : null;
}

export type HandoffConsumeResult =
  | { ok: true; userId: string }
  | { ok: false; reason: "unknown" | "expired" | "used" | "wrong_telegram_user" };

/**
 * Exchanges an exchange code (never a handoff token) for its bound user, when `telegramUserId`, verified
 * from the caller's init data, is the Telegram user who started the handoff. The check and the "used"
 * mark are one conditional write, so two exchanges can never both mint a session, and a wrong Telegram
 * user leaves the code untouched for the right one.
 */
export async function consumeHandoff(
  db: Database,
  code: string,
  telegramUserId: string,
  now: Date = new Date(),
): Promise<HandoffConsumeResult> {
  if (!TMA_EXCHANGE_CODE_PATTERN.test(code)) return { ok: false, reason: "unknown" };
  const hash = codeHash(code);
  const [consumed] = await db
    .update(tmaHandoffs)
    .set({ usedAt: now })
    .where(
      and(
        eq(tmaHandoffs.exchangeCodeHash, hash),
        eq(tmaHandoffs.telegramUserId, telegramUserId),
        isNull(tmaHandoffs.usedAt),
        gt(tmaHandoffs.expiresAt, now),
        sql`${tmaHandoffs.userId} is not null`,
      ),
    )
    .returning({ userId: tmaHandoffs.userId });
  if (consumed?.userId) return { ok: true, userId: consumed.userId };

  const [row] = await db.select().from(tmaHandoffs).where(eq(tmaHandoffs.exchangeCodeHash, hash));
  if (!row) return { ok: false, reason: "unknown" };
  if (row.usedAt !== null) return { ok: false, reason: "used" };
  if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  return { ok: false, reason: "wrong_telegram_user" };
}
