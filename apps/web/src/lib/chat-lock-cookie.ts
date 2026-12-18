import { createHmac, timingSafeEqual } from "node:crypto";

export const CHAT_LOCK_COOKIE = "fazer_chat_lock";
/** How long a successful Chat Lock PIN verify unlocks the Locked Chats folder. */
export const CHAT_LOCK_TTL_MS = 15 * 60_000;

function signingSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for chat lock");
  return secret;
}

function signature(payload: string): string {
  return createHmac("sha256", signingSecret()).update(`fazer:chat-lock:v1:${payload}`).digest("base64url");
}

/** Mints the chat-lock unlock cookie value for `userId`, valid for CHAT_LOCK_TTL_MS from `nowMs`. */
export function signChatLockCookie(userId: string, nowMs: number = Date.now()): string {
  const payload = `${userId}.${nowMs + CHAT_LOCK_TTL_MS}`;
  return `${payload}.${signature(payload)}`;
}

/** Verifies the unlock cookie: correct signature, correct user, not expired. */
export function verifyChatLockCookie(
  cookieValue: string | undefined | null,
  userId: string,
  nowMs: number = Date.now(),
): boolean {
  if (!cookieValue) return false;
  const parts = cookieValue.split(".");
  if (parts.length !== 3) return false;
  const [id, expRaw, sig] = parts;
  if (id !== userId) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp <= nowMs) return false;
  const expected = signature(`${id}.${expRaw}`);
  const a = Buffer.from(sig ?? "", "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  return true;
}

/** Reads the chat-lock cookie from a request's cookie header without pulling in next/headers. */
export function readChatLockCookie(request: Request): string | undefined {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx < 0) continue;
    if (part.slice(0, eqIdx).trim() === CHAT_LOCK_COOKIE) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function buildChatLockSetCookieHeader(userId: string): string {
  const value = signChatLockCookie(userId);
  const expiresAtMs = Date.now() + CHAT_LOCK_TTL_MS;
  return [
    `${CHAT_LOCK_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    ...(process.env.NODE_ENV === "production" ? ["Secure"] : []),
    "SameSite=Lax",
    `Expires=${new Date(expiresAtMs).toUTCString()}`,
  ].join("; ");
}

export function buildChatLockClearCookieHeader(): string {
  return [
    `${CHAT_LOCK_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    ...(process.env.NODE_ENV === "production" ? ["Secure"] : []),
    "SameSite=Lax",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ].join("; ");
}
