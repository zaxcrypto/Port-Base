import { farcasterCastIntentUrl, xPostIntentUrl } from "./share";
import { X_USER_ID, X_USERNAME } from "./x-handle";

/**
 * Where a payment's recipient has their account, and everything the app says or checks about each
 * platform, in one place. Fazer pays an account by its numeric ID on its platform (X's user ID, a Farcaster
 * account's FID), never by its handle. Browser-safe, like x-handle.ts; the server's side of each platform
 * (looking people up, signing in) is in platform-services.ts.
 *
 * A new platform starts here: every `Record<Platform, …>` and every switch over platforms then fails to
 * compile until it handles the new one.
 */
export const PLATFORMS = ["x", "farcaster", "github", "discord", "telegram", "google"] as const;
export type Platform = (typeof PLATFORMS)[number];

/**
 * Platforms temporarily paused in the UI & send routes.
 */
export const TEMPORARILY_DISABLED_PLATFORMS: ReadonlySet<Platform> = new Set();

/**
 * Platforms removed from Fazer. They stay in `PLATFORMS`, the DB enum and history rows keep
 * them, but pickers hide them, and send/claim/resolve reject them like a disabled platform.
 */
export const SUNSET_PLATFORMS: ReadonlySet<Platform> = new Set<Platform>(["farcaster"]);

export function isPlatformSunset(platform: Platform): boolean {
  return SUNSET_PLATFORMS.has(platform);
}

export function isPlatformTemporarilyDisabled(platform: Platform): boolean {
  return TEMPORARILY_DISABLED_PLATFORMS.has(platform) || SUNSET_PLATFORMS.has(platform);
}

export interface PlatformInfo {
  /** Its name in a sentence: "X", "Farcaster". */
  name: string;
  /** What a recipient is typed as, in a sentence: a handle, a username, an email, or (Discord, Telegram) their user ID. */
  handleWord: "handle" | "username" | "user ID" | "user ID or @username" | "email";
  /** A username there, without the @: what a sender types. */
  usernamePattern: RegExp;
  /**
   * The platform's numeric account ID, where typed handles may also be something else (Telegram
   * @usernames). Defaults to usernamePattern; set only where the two differ.
   */
  idPattern?: RegExp;
  /**
   * An account's username as Fazer shows it, where that differs from what senders type: on Discord and
   * Telegram, people are typed by user ID but shown by username.
   */
  shownPattern?: RegExp;
  /** The same rule, for people. */
  usernameRule: string;
  /**
   * What the send page says when the platform shows no account for what was typed, where "no account
   * has this" would mislead: Telegram's bot only sees people who started it or share a group with it.
   * `help` is the recipient card's explanation and what to do, with the bot's username and the amount
   * being sent where known; `field` is the error under the field, which doesn't repeat it.
   */
  unseen?: { field: string; help: (p: UnseenHelp) => string };
  /** Usernames there are lowercase, so what's typed is lowercased. */
  lowercase: boolean;
  /** Recipients read as a bare "@jack" (X, which came first), or as "@alice on Farcaster". */
  bareLabel: boolean;
  /**
   * How a recipient proves the account to claim or link it: by signing in on the platform's own site
   * (OAuth, a full-page trip). The legacy "farcaster" value stays for history rows, which no longer have a sign-in.
   */
  signIn: "oauth" | "farcaster";
  /** What signing in reads, for the claim steps. */
  proof: string;
  /** Whether Fazer reads replies there, so a sender may let the recipient claim by replying (X only). */
  replyClaims: boolean;
  /**
   * Whether the platform says when an account was made, for the claim's minimum account age. Telegram
   * doesn't, and its payments go by permanent ID to the person the sender replied to, so the check is
   * skipped there (#103).
   */
  accountAge: boolean;
  /**
   * How the sender tells someone a payment waits for them: a post in the platform's own composer
   * (`intent`), or, where there's none, a message to copy and paste there (`copy`).
   */
  share:
    | { kind: "intent"; label: string; intentUrl: (text: string) => string }
    | { kind: "copy"; label: string; mention?: (account: { accountId: string; handle: string }) => string | null };
}

export const PLATFORM_INFO: Record<Platform, PlatformInfo> = {
  x: {
    name: "X",
    handleWord: "handle",
    usernamePattern: X_USERNAME,
    usernameRule: "X handles are up to 15 letters, numbers or underscores.",
    lowercase: false,
    bareLabel: true,
    signIn: "oauth",
    proof: "Sign in with X. Fazer reads your X user ID, never your password.",
    replyClaims: true,
    accountAge: true,
    share: { kind: "intent", label: "Post on X", intentUrl: xPostIntentUrl },
  },
  farcaster: {
    name: "Farcaster",
    handleWord: "username",
    // An fname, from Farcaster's name registry. Names from ENS (alice.eth) aren't supported yet.
    usernamePattern: /^[a-z0-9][a-z0-9-]{0,15}$/,
    usernameRule: "Farcaster usernames are up to 16 lowercase letters, numbers or hyphens.",
    lowercase: true,
    bareLabel: false,
    signIn: "farcaster",
    proof: "Sign in with Farcaster. Fazer reads your Farcaster ID, never your keys.",
    replyClaims: false,
    accountAge: true,
    share: { kind: "intent", label: "Cast on Farcaster", intentUrl: farcasterCastIntentUrl },
  },
  github: {
    name: "GitHub",
    handleWord: "username",
    // 1 to 39 letters, digits or single hyphens, not starting or ending with a hyphen.
    usernamePattern: /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/,
    usernameRule: "GitHub usernames are up to 39 letters, numbers or single hyphens, not starting or ending with one.",
    lowercase: false,
    bareLabel: false,
    signIn: "oauth",
    proof: "Sign in with GitHub. Fazer reads your GitHub user ID, never your password or your code.",
    replyClaims: false,
    accountAge: true,
    // GitHub has no composer to fill in: the sender pastes the message into an issue or pull request, where the @mention reaches them.
    share: { kind: "copy", label: "Copy a comment for GitHub" },
  },
  discord: {
    name: "Discord",
    // Discord can't look anyone up by username, so people are paid by their user ID, which the Fazer bot's /pay fills in.
    handleWord: "user ID",
    usernamePattern: /^[1-9][0-9]{16,18}$/,
    // Its username (2 to 32 lowercase letters, digits, _ or ., no ..), or its ID for an account still on a legacy name.
    shownPattern: /^(?:(?!.*\.\.)[a-z0-9_.]{2,32}|[1-9][0-9]{16,18})$/,
    usernameRule: "Discord user IDs are 17 to 19 digits. Use /pay in a server with the Fazer bot, or copy theirs in Discord.",
    lowercase: false,
    bareLabel: false,
    signIn: "oauth",
    proof: "Sign in with Discord. Fazer reads your Discord user ID, never your password or your messages.",
    replyClaims: false,
    // Every Discord user ID carries when the account was made.
    accountAge: true,
    // Pasted in Discord, <@id> mentions them, so they see it.
    share: { kind: "copy", label: "Copy a message for Discord", mention: ({ accountId }) => `<@${accountId}>` },
  },
  telegram: {
    name: "Telegram",
    // People are paid by their user ID (which the Fazer bot's /pay fills in) or their @username.
    handleWord: "user ID or @username",
    // A positive number of at most 52 bits, or a username (a letter, then letters, digits or _, 4 to 32 in all).
    usernamePattern: /^(?:[1-9][0-9]{0,15}|[A-Za-z][A-Za-z0-9_]{3,31})$/,
    // What counts as the platform's numeric account ID for display (typed handles may be usernames too).
    idPattern: /^[1-9][0-9]{0,15}$/,
    // Its username, or its ID for an account without one.
    shownPattern: /^(?:[A-Za-z][A-Za-z0-9_]{3,31}|[1-9][0-9]{0,15})$/,
    usernameRule: "Enter their numeric Telegram user ID (from their Telegram or iMe profile) or their @username.",
    unseen: {
      field: "Fazer can't pay this Telegram account until its bot has met them.",
      help: ({ bot, amount }) =>
        `Fazer's bot hasn't met them yet. Ask them to open ${bot ? `t.me/${bot}` : "a chat with the Fazer bot"} and tap Start, ` +
        `or in a group with the bot, reply to their message with /pay ${amount ?? "and the amount"}.`,
    },
    lowercase: false,
    bareLabel: false,
    signIn: "oauth",
    proof: "Sign in with Telegram. Fazer reads your Telegram user ID, never your phone number or your messages.",
    replyClaims: false,
    accountAge: false,
    // Telegram can't mention by ID in a pasted message: @username where they have one, and no mention where they don't.
    share: { kind: "copy", label: "Copy a message for Telegram", mention: ({ accountId, handle }) => (handle === accountId ? null : `@${handle}`) },
  },
  google: {
    name: "Google",
    handleWord: "email",
    usernamePattern: /^[A-Za-z0-9](?:[A-Za-z0-9._+-]{0,62}[A-Za-z0-9])?@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/,
    usernameRule: "Enter a valid email address (for example, alex@gmail.com).",
    lowercase: true,
    bareLabel: false,
    signIn: "oauth",
    proof: "Sign in with Google. Fazer verifies your email address, never your password or your inbox.",
    replyClaims: false,
    accountAge: false,
    share: { kind: "copy", label: "Copy a message to email", mention: () => null },
  },
};

/** One property of every platform, by platform. */
const byPlatform = <T>(pick: (info: PlatformInfo) => T) =>
  Object.fromEntries(PLATFORMS.map((p) => [p, pick(PLATFORM_INFO[p])])) as Record<Platform, T>;

export const PLATFORM_NAMES = byPlatform((info) => info.name);

/** Every platform in a sentence: "X, Farcaster, GitHub, Discord or Telegram". */
export const PLATFORMS_OR = `${PLATFORMS.slice(0, -1)
  .map((p) => PLATFORM_NAMES[p])
  .join(", ")} or ${PLATFORM_NAMES[PLATFORMS[PLATFORMS.length - 1]]}`;

export function isPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (PLATFORMS as readonly string[]).includes(value);
}

/**
 * Who a link asks to pay, from its `?platform=` and `?to=`: what the extension writes for a profile,
 * and what the Discord bot's /pay links to. No platform means X, which links from before other platforms
 * leave out. A platform this site doesn't know, say from an extension newer than the site, names nobody:
 * read as X, the same name could be someone else's.
 */
export function linkRecipient(platform: string | null, to: string | null): { platform: Platform; handle: string } {
  if (platform === null) return { platform: "x", handle: cleanUsername("x", to ?? "") };
  if (!isPlatform(platform)) return { platform: "x", handle: "" };
  return { platform, handle: cleanUsername(platform, to ?? "") };
}

/** A Farcaster username (an fname), 1 to 16 lowercase letters, digits or hyphens, not starting with a hyphen. */
export const FARCASTER_USERNAME = PLATFORM_INFO.farcaster.usernamePattern;

/** A username on each platform, without the @, as a sender types it. */
export const HANDLE_PATTERNS = byPlatform((info) => info.usernamePattern);

/** An account's username on each platform, without the @, as Fazer shows it: in payments and claim links. */
export const SHOWN_HANDLE_PATTERNS = byPlatform((info) => info.shownPattern ?? info.usernamePattern);

/** An account's ID on its platform: X user IDs and Farcaster FIDs are both 64-bit numbers. */
export const ACCOUNT_ID = X_USER_ID;

/**
 * What someone typed as a username on that platform: no @ or spaces, and lowercase where the platform is.
 * A Discord mention pasted whole (`<@80351110224678912>`) becomes the user ID inside it.
 */
export function cleanUsername(platform: Platform, raw: string): string {
  // An email is never @-prefixed: strip a single leading @ (a pasted "@alex@gmail.com") and lowercase.
  if (platform === "google") return raw.trim().replace(/^@/, "").toLowerCase();
  const handle = raw.trim().replace(/^<@!?([0-9]+)>$/, "$1").replace(/^@/, "");
  return PLATFORM_INFO[platform].lowercase ? handle.toLowerCase() : handle;
}

/**
 * An account's handle in a sentence: "@alice", "alex@gmail.com" for Google, or "user 5000000001" for one
 * Fazer shows by its ID, because it has no username there (Telegram) or only a legacy one (Discord).
 */
/**
 * Whether `handle` reads as the platform's numeric account ID for display: a Telegram user ID shows as
 * digits / "user 123", while a Telegram @username shows as "@name".
 */
export function isNumericAccountId(platform: Platform, handle: string): boolean {
  const idPattern = PLATFORM_INFO[platform].idPattern;
  if (idPattern !== undefined) return idPattern.test(handle);
  return typedById(platform) && HANDLE_PATTERNS[platform].test(handle);
}

export function atHandle(platform: Platform, handle: string): string {
  if (platform === "google") return handle;
  return isNumericAccountId(platform, handle) ? `user ${handle}` : `@${handle}`;
}

/** How a recipient reads: "@jack" on X, "@alice on Farcaster" elsewhere. */
export function handleLabel(platform: Platform, handle: string): string {
  return PLATFORM_INFO[platform].bareLabel ? atHandle(platform, handle) : `${atHandle(platform, handle)} on ${PLATFORM_NAMES[platform]}`;
}

/** What helps reach someone a platform's bot hasn't met: the bot's username, and the amount being sent. */
export interface UnseenHelp {
  bot: string | null;
  amount: string | null;
}

/** What the recipient card says when the platform shows no account for what was typed. */
export function notFoundText(platform: Platform, help: UnseenHelp = { bot: null, amount: null }): string {
  const { name, handleWord, unseen } = PLATFORM_INFO[platform];
  return unseen ? unseen.help(help) : `No ${name} account has this ${handleWord}.`;
}

/** A Settings row's hint before an account is linked there. */
export function linkHint(platform: Platform): string {
  const { name, handleWord } = PLATFORM_INFO[platform];
  return `Link your ${name} account and payments to your ${handleWord} land in your wallet at once.`;
}

/** Whether senders type the recipient's user ID there (Discord, Telegram), not a username with an @. */
export function typedById(platform: Platform): boolean {
  return PLATFORM_INFO[platform].handleWord === "user ID";
}

/** What the sender typed, as it reads: "@jack", an email as-is, or a Discord/Telegram user ID as it is. */
export function typedRecipient(platform: Platform, handle: string): string {
  if (platform === "google") return handle;
  return typedById(platform) || PLATFORM_INFO[platform].idPattern?.test(handle) ? handle : `@${handle}`;
}
