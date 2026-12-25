/** The public X profile behind a handle, as `GET /api/x/resolve` returns it (`xResolveResponse`). */
export type XProfile = {
  handle: string;
  /** Immutable numeric/canonical platform account ID returned by resolve, pinned on send (#135). */
  userId?: string;
  name: string;
  /** Only https URLs are kept; anything else falls back to a generated avatar. */
  avatarUrl: string | null;
  /** True when the account is linked to Fazer, so a payment lands in their wallet at once. */
  onDots: boolean;
  /** True when the platform couldn't describe the account (Telegram's bot hasn't met them), only the ID. */
  unverified?: boolean;
  /** True when paying this account escrows to an unlinked Telegram @username (private + password + 24h refund required). */
  usernameBound?: boolean;
};

/** X serves 48px "_normal" photos by default, which blur on a sharp screen; ask for its 200px size instead. */
function sharper(url: string): string {
  return url.replace(/_normal(\.[a-z]+)$/i, "_200x200$1");
}

/** Reads a resolve response. Anything but a well-formed 200 means the profile isn't known yet. */
export function toXProfile(status: number, body: unknown): XProfile | null {
  if (status !== 200 || typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.handle !== "string" || typeof b.name !== "string" || typeof b.onDots !== "boolean") return null;
  const avatar = typeof b.avatarUrl === "string" && b.avatarUrl.startsWith("https://") ? sharper(b.avatarUrl) : null;
  const profile: XProfile = { handle: b.handle, name: b.name, avatarUrl: avatar, onDots: b.onDots };
  if (typeof b.userId === "string" && b.userId.length > 0) profile.userId = b.userId;
  if (b.unverifiedProfile === true) profile.unverified = true;
  if (b.usernameBound === true) profile.usernameBound = true;
  return profile;
}

/** True when X itself says no account has this handle (404 `HANDLE_NOT_FOUND`), as opposed to a lookup that failed. */
export function isMissingHandle(status: number, body: unknown): boolean {
  if (status !== 404 || typeof body !== "object" || body === null) return false;
  const error = (body as { error?: { code?: unknown } }).error;
  return error?.code === "HANDLE_NOT_FOUND";
}

/** The bot a not-found answer names (Telegram's, which only knows people who started it), when it's a bot username. */
export function unseenBot(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const bot = (body as { error?: { bot?: unknown } }).error?.bot;
  return typeof bot === "string" && /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(bot) ? bot : null;
}
