import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import type { Database } from "@/db/client";
import {
  identities,
  payments,
  profiles,
  telegramBotSessions,
  telegramWebhookUpdates,
} from "@/db/schema";
import type { ClaimChain } from "./api/contract";
import { normalizeAmount } from "./amount";
import { ARC_DAILY_FREE_LIMIT, getArcDailyQuota } from "./arc-quota";
import {
  bridgeUsesForwarding,
  cctpChainsForMode,
  fetchCctpV2Fees,
  fetchCctpV2ForwardFees,
  cctpTokenMessengerForMode,
  forwardMaxFeeUnits,
  pickForwardFeeTier,
  type CctpChainId,
} from "./cctp";
import { commaDecimal, formatUsdcCommas, parseUsdc, primaryChainIdForMode, USDC_ADDRESS, usdcAddressForMode } from "./chain";
import { assetCommas, rowSymbol } from "./payment-asset";
import { circleWalletProvider, getRelayerArcAddress } from "./circle";
import { nudgeClaimSettlement, nudgePendingDeposits, submitAndSettleClaim } from "./claim-bridge";
import { isBlockedClaimDestination, listClaimableEnriched, requestClaim } from "./claims";
import { claimToken } from "./escrow";
import { gatewayWalletAddressForMode } from "./gateway";
import { claimSignerAccount } from "./hot-keys";
import { claimLinkSecret, claimPolicy, getEscrowEnvironmentConfig } from "./env";
import { parseNetworkMode } from "./network-mode";
import { getSettings } from "./settings";
import { log } from "./log";
import { lookupAccount } from "./platform-services";
import { rateLimit } from "./rate-limit";
import { findDotsRecipient } from "./recipients";
import { usdcReader } from "./services";
import { computeBpsCeiling, isValidSolanaAddress } from "./solana-cctp";
import {
  editCaptionBody,
  editMessageBody,
  escapeHtml,
  extractForwardedUser,
  extractUsersShared,
  lookupTelegramUser,
  normalizeTelegramUsername,
  parseTelegramCommand,
  sendMessageBody,
  sendPhotoBody,
  telegramAnswerCallbackQuery,
  telegramDeleteMessage,
  telegramEditMessageCaption,
  telegramEditMessageText,
  telegramUsernameAccountId,
  telegramNumericUserId,
  telegramSendMessage,
  telegramSendPhoto,
  TELEGRAM_USER_ID_PATTERN,
  type InlineButton,
  type TelegramCallbackQuery,
  type TelegramMessage,
  type TelegramUpdate,
} from "./telegram";
import { encodeTmaSendStartParam } from "./telegram-web-app";
import { consumeSetupTokenForTelegram, createTwoStepOtp } from "./two-step";
import { ensureWallet, readUsdcBalance } from "./wallets";
import { UUID_SEGMENT } from "./uuid";

const SESSION_TTL_MS = 15 * 60 * 1000;

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

const monthDay = (date: Date) => `${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCDate()}`;

/** "Expires in 45m (Nov 24)", "Expires in 18h (Nov 24)", "Expires in 3d (Nov 27)", or "Expired". */
function expiryText(expiresAtIso: string, now: Date): string {
  const ms = new Date(expiresAtIso).getTime() - now.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return "Expired";
  const mins = Math.ceil(ms / 60_000);
  const rel = mins < 60 ? `${mins}m` : mins < 60 * 48 ? `${Math.ceil(mins / 60)}h` : `${Math.ceil(mins / 1440)}d`;
  return `Expires in ${rel} (${monthDay(new Date(expiresAtIso))})`;
}

/** "just now", "45m ago", "5h ago", or a date like "Nov 22" past 48h. */
function agoText(at: Date, now: Date): string {
  const mins = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 48) return `${Math.floor(mins / 60)}h ago`;
  return monthDay(at);
}

const BACK_BUTTON: InlineButton = { text: "← Back", callback_data: "clm:sum" };

/** The /start welcome card copy and its two-row keyboard (app on top, balance & guide below). */
function welcomeText(): string {
  return (
    "<b>Welcome to Fazer</b>\n\n" +
    "Send and receive USDC securely on Telegram.\n\n" +
    "<b>Quick Start:</b>\n" +
    "• <b>Open App</b>: Launch Fazer to activate your USDC wallet.\n" +
    "• /claim: Check and claim pending payments.\n" +
    "• /getuserid: Get your Telegram User ID.\n\n" +
    "Need help? Tap <b>How it works</b> below."
  );
}

function welcomeButtons(site: string): InlineButton[][] {
  return [
    [{ text: "Open Fazer App", web_app: { url: new URL("/?source=tg_start", site).toString() } }],
    [
      { text: "My Balance", callback_data: "nav:bal" },
      { text: "How it works", callback_data: "nav:how" },
    ],
  ];
}

function howItWorksText(): string {
  return (
    "How Fazer works\n\n" +
    "Open the Fazer App to send USDC securely with Passkey / Password / 2FA verification.\n" +
    "/send @username 10 or /send 0x... 10 opens the Send sheet inside Telegram. Nothing is sent from chat.\n" +
    "/receive opens your receive address inside Telegram.\n" +
    "/claim to see payments waiting for you and claim them to your Fazer wallet or an external wallet.\n" +
    "/balance to check your Fazer USDC balance and Arc free quota.\n" +
    "/history for your recent Fazer activity.\n" +
    "/link to connect Telegram on Fazer so payments land straight in your wallet.\n" +
    "/getuserid to look up a Telegram User ID.\n\n" +
    "Payments to people not on Fazer yet auto-refund after 24 hours. Claim passwords and payment approvals are only ever entered inside the Fazer app, never in chat."
  );
}

/** The balance card for a linked account, shared by /balance and the nav:bal step. */
async function dmBalanceText(rt: TelegramBotRuntime, tgUserId: string, now: Date): Promise<{ text: string; linked: boolean }> {
  const linked = await findLinkedUserByTelegramId(rt.db, tgUserId);
  if (!linked) return { text: "Link your Telegram account to Fazer first to check your balance.", linked: false };
  const userSettings = await getSettings(rt.db, linked.userId);
  const mode = parseNetworkMode(userSettings.selectedNetworkMode);
  const [wallet, arcQuota] = await Promise.all([
    ensureWallet(rt.db, linked.userId, circleWalletProvider, { networkMode: mode }).catch(() => null),
    getArcDailyQuota(rt.db, linked.userId, now, ARC_DAILY_FREE_LIMIT, mode),
  ]);
  const balance = wallet ? await readUsdcBalance(usdcReader(mode), wallet.address).catch(() => "Unavailable") : "Unavailable";
  return {
    linked: true,
    text:
      `Fazer Balance (Arc): ${balance} USDC\n` +
      `Arc Free Tx Quota Today: ${arcQuota.remaining} / ${ARC_DAILY_FREE_LIMIT} remaining`,
  };
}

/**
 * Sends a step as a new message, or rewrites the message the user tapped when `editId` is set,
 * the single-message navigation contract. Falls back to a new message when the edit is refused.
 */
async function sendStep(
  rt: TelegramBotRuntime,
  chatId: number,
  editId: number | undefined,
  text: string,
  opts: { buttons?: InlineButton[][]; parseMode?: "HTML" } = {},
) {
  if (typeof editId === "number") {
    const edit = rt.editMessage ?? telegramEditMessageText;
    const res = await edit(rt.botToken, editMessageBody(chatId, editId, text, opts));
    if (res.sent) return;
  }
  const send = rt.sendMessage ?? telegramSendMessage;
  await send(rt.botToken, sendMessageBody(chatId, text, opts));
}
const SEND_IN_APP_MESSAGE =
  "For your security, sending USDC is only available inside Fazer with Passkey / Password / 2FA verification.";
const SEND_USAGE_MESSAGE = "Use /send @username 10 or /send 10 @username. Nothing is sent from chat.";
const TELEGRAM_MAINNET_DISABLED_MSG = "Telegram bot payments and claims are currently available on Testnet only. Switch to Testnet in Fazer Settings or use the Fazer web app for Base Mainnet.";

/** True when the Telegram user is linked to a Fazer account whose selected network is mainnet. */
async function telegramUserModeIsMainnet(rt: TelegramBotRuntime, tgUserId: string): Promise<boolean> {
  const linked = await findLinkedUserByTelegramId(rt.db, tgUserId);
  if (!linked) return false;
  const userSettings = await getSettings(rt.db, linked.userId);
  return parseNetworkMode(userSettings.selectedNetworkMode) === "mainnet";
}

const MAX_TELEGRAM_SEND_AMOUNT_UNITS = 1_000_000n * 1_000_000n;

export type TelegramSendPrefill =
  // `display` is a presentation hint for the bot's own prompt text only: it is never encoded into
  // the Mini App link or the startapp parameter, so it can never influence who actually gets paid.
  | { kind: "telegram"; recipient: string; amount?: string; display?: string }
  | { kind: "crypto"; address: string; amount?: string };

export type TelegramSendArgsParse =
  | { ok: true; prefill: TelegramSendPrefill | null }
  | { ok: false };

const NON_USDC_ASSET_TOKENS = new Set(["btc", "eth", "eurc", "sol", "usdt"]);

/** A syntactically valid in-cap USDC amount token, or null. Bare numeric user IDs may also match. */
function telegramSendAmountToken(raw: string): string | null {
  const amount = normalizeAmount(raw.startsWith("$") ? raw.slice(1) : raw);
  if (!amount) return null;
  const units = parseUsdc(amount);
  if (units <= 0n || units > MAX_TELEGRAM_SEND_AMOUNT_UNITS) return null;
  return amount;
}

/** A Telegram handle, numeric user ID, or EVM address token. Bare asset tickers never count as recipients. */
function telegramSendRecipientToken(raw: string): TelegramSendPrefill | null {
  if (isAddress(raw)) return { kind: "crypto", address: getAddress(raw) };
  if (!raw.startsWith("@") && NON_USDC_ASSET_TOKENS.has(raw.toLowerCase())) return null;

  const unscoped = raw.replace(/^@/, "");
  const username = normalizeTelegramUsername(unscoped);
  const recipient = TELEGRAM_USER_ID_PATTERN.test(unscoped) ? unscoped : username;
  if (!recipient) return null;
  return { kind: "telegram", recipient };
}

function telegramSendPrefillWithAmount(recipient: TelegramSendPrefill, amount: string): TelegramSendPrefill {
  return { ...recipient, amount };
}

/** A lone amount with its optional unit suffix, used only when a group reply supplies the recipient. */
function telegramSendAmountOnlyArgs(raw: string): string | null {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return telegramSendAmountToken(parts[0]);
  if (parts.length === 2 && parts[1].toLowerCase() === "usdc") return telegramSendAmountToken(parts[0]);
  return null;
}

export function parseTelegramSendArgs(raw: string): TelegramSendArgsParse {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { ok: true, prefill: null };
  if (parts.length > 3) return { ok: false };

  let main = parts;
  if (parts.length === 3) {
    if (parts[2].toLowerCase() !== "usdc") return { ok: false };
    main = parts.slice(0, 2);
  }
  if (main.some((part) => part.toLowerCase() === "usdc")) return { ok: false };

  if (main.length === 1) {
    const recipient = telegramSendRecipientToken(main[0]);
    return recipient ? { ok: true, prefill: recipient } : { ok: false };
  }

  const [first, second] = main;
  // Numeric Telegram IDs can also look like integer amounts. Accept a pair only when exactly one
  // role assignment is possible; two possible assignments are ambiguous and fail closed.
  const firstAmount = telegramSendAmountToken(first);
  const secondAmount = telegramSendAmountToken(second);
  const firstRecipient = telegramSendRecipientToken(first);
  const secondRecipient = telegramSendRecipientToken(second);

  const recipientFirst = firstRecipient && secondAmount ? telegramSendPrefillWithAmount(firstRecipient, secondAmount) : null;
  const amountFirst = firstAmount && secondRecipient ? telegramSendPrefillWithAmount(secondRecipient, firstAmount) : null;
  if (recipientFirst && amountFirst) return { ok: false };
  const prefill = recipientFirst ?? amountFirst;
  return prefill ? { ok: true, prefill } : { ok: false };
}

export function telegramSendMiniAppUrl(site: string, prefill: TelegramSendPrefill | null = null): string {
  const url = new URL("/tma/send", site);
  url.searchParams.set("source", "tg_bot");
  if (prefill?.kind === "telegram") {
    url.searchParams.set("platform", "telegram");
    url.searchParams.set("to", prefill.recipient);
  } else if (prefill?.kind === "crypto") {
    url.searchParams.set("chain", "arc");
    url.searchParams.set("address", prefill.address);
  }
  if (prefill?.amount) url.searchParams.set("amount", prefill.amount);
  return url.toString();
}

function telegramSendPromptText(prefill: TelegramSendPrefill | null): string {
  if (!prefill) return SEND_IN_APP_MESSAGE;
  const target = prefill.kind === "crypto"
    ? `${prefill.address.slice(0, 6)}...${prefill.address.slice(-4)}`
    : prefill.display ?? (TELEGRAM_USER_ID_PATTERN.test(prefill.recipient) ? `user ${prefill.recipient}` : `@${prefill.recipient}`);
  const action = prefill.amount ? `Send ${prefill.amount} USDC to ${target}` : `Send USDC to ${target}`;
  return `${action} securely inside Fazer.\n\nVerification happens in the Mini App. Nothing is sent from chat.`;
}

function openFazerSendButton(
  site: string,
  opts?: { toTelegramId?: string; prefill?: TelegramSendPrefill | null },
): InlineButton {
  const prefill = opts?.prefill ?? (opts?.toTelegramId ? { kind: "telegram" as const, recipient: opts.toTelegramId } : null);
  return { text: "Open Fazer to Send", web_app: { url: telegramSendMiniAppUrl(site, prefill) } };
}

function telegramSendStartAppButton(botUsername: string, prefill: TelegramSendPrefill | null): InlineButton {
  return {
    text: "Open Fazer to Send",
    url: `https://t.me/${botUsername}?startapp=${encodeTmaSendStartParam(prefill)}`,
  };
}

function miniAppButton(text: string, url: string): InlineButton {
  return { text, web_app: { url } };
}

export const DM_CLAIM_CHAINS: { id: ClaimChain; label: string }[] = [
  { id: "arc", label: "Arc (Free)" },
  { id: "base", label: "Base" },
  { id: "arbitrum", label: "Arbitrum" },
  { id: "optimism", label: "Optimism" },
  { id: "polygon", label: "Polygon" },
  { id: "avalanche", label: "Avalanche" },
  { id: "solana", label: "Solana" },
];

export interface TelegramBotRuntime {
  db: Database;
  botToken: string;
  botUsername: string;
  site: string;
  /** Overrides the claim-link secret in tests; production falls back to CLAIM_LINK_SECRET env. */
  claimSecret?: string;
  now?: () => Date;
  sendMessage?: typeof telegramSendMessage;
  sendPhoto?: typeof telegramSendPhoto;
  editMessage?: typeof telegramEditMessageText;
  editCaption?: typeof telegramEditMessageCaption;
  answerCallback?: typeof telegramAnswerCallbackQuery;
  lookupUser?: typeof lookupTelegramUser;
  lookupAccount?: typeof lookupAccount;
  deleteMessage?: typeof telegramDeleteMessage;
}

/** Account IDs a DM participant may claim as: their numeric Telegram ID plus the pseudo
 * account ID bound to their *current* Telegram username. The webhook secret header
 * authenticates `from`, so both fields are trusted proof of the current account. */
export function telegramClaimAccountIds(from: { id?: unknown; username?: unknown } | undefined): string[] {
  const ids: string[] = [];
  const id = telegramNumericUserId(from?.id);
  if (id) ids.push(id);
  const username = typeof from?.username === "string" ? normalizeTelegramUsername(from.username) : null;
  if (username) ids.push(telegramUsernameAccountId(username));
  return ids;
}

/**
 * The SQL condition for payments this Telegram user owns as recipient. A username pseudo ID matches
 * only while the payment is unbound: once a numeric owner proved themselves, whoever later picks up
 * the recycled username must never list, claim, or even count what is no longer theirs - while the
 * bound owner keeps matching through `boundTelegramUserId` no matter how their username changes.
 */
function telegramClaimantWhere(from: { id?: unknown; username?: unknown } | undefined) {
  const numericId = telegramNumericUserId(from?.id);
  const username = typeof from?.username === "string" ? normalizeTelegramUsername(from.username) : null;
  const pseudo = username ? telegramUsernameAccountId(username) : null;
  const conds = [];
  if (numericId) {
    conds.push(eq(payments.recipientAccountId, numericId), eq(payments.boundTelegramUserId, numericId));
  }
  if (pseudo) {
    conds.push(and(eq(payments.recipientAccountId, pseudo), isNull(payments.boundTelegramUserId)));
  }
  return conds.length > 0 ? or(...conds) : sql`false`;
}

/** A claim-wizard network scope: "t" = Arc Testnet, "m" = Base Mainnet. Absent = auto. */
export type ClaimNetScope = "t" | "m";

export type ParsedClaimCallback =
  | { kind: "fazer"; paymentId: string }
  | { kind: "ext"; paymentId: string }
  | { kind: "chain"; chain: ClaimChain; paymentId: string }
  | { kind: "list"; which: "pub" | "priv"; scope?: ClaimNetScope }
  | { kind: "pick"; code: string }
  | { kind: "detail"; paymentId: string }
  | { kind: "network"; scope: ClaimNetScope }
  | { kind: "summary"; scope?: ClaimNetScope }
  | { kind: "cancel" };

const CLAIM_CHAIN_SET = new Set<string>(DM_CLAIM_CHAINS.map((c) => c.id));
const CLAIM_SCOPE_SET = new Set<string>(["t", "m"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parses inline button callback_data for the DM `/claim` wizard. */
export function parseTelegramClaimCallback(data: string): ParsedClaimCallback | null {
  if (data === "clm:cancel") return { kind: "cancel" };
  const parts = data.split(":");
  if (parts[0] !== "clm") return null;
  const scope = (v: string | undefined): ClaimNetScope | undefined =>
    v !== undefined && CLAIM_SCOPE_SET.has(v) ? (v as ClaimNetScope) : undefined;
  if (parts[1] === "sum" && (parts.length === 2 || (parts.length === 3 && scope(parts[2])))) {
    return { kind: "summary", scope: scope(parts[2]) };
  }
  if (parts[1] === "net" && parts.length === 3 && scope(parts[2])) {
    return { kind: "network", scope: scope(parts[2])! };
  }
  if (parts[1] === "pay" && parts.length === 3 && UUID_RE.test(parts[2])) {
    return { kind: "detail", paymentId: parts[2] };
  }
  if (parts[1] === "fazer" && parts.length === 3 && UUID_RE.test(parts[2])) {
    return { kind: "fazer", paymentId: parts[2] };
  }
  if (parts[1] === "ext" && parts.length === 3 && UUID_RE.test(parts[2])) {
    return { kind: "ext", paymentId: parts[2] };
  }
  if (parts[1] === "ch" && parts.length === 4 && CLAIM_CHAIN_SET.has(parts[2]) && UUID_RE.test(parts[3])) {
    return { kind: "chain", chain: parts[2] as ClaimChain, paymentId: parts[3] };
  }
  if (parts[1] === "list" && (parts.length === 3 || (parts.length === 4 && scope(parts[3]))) && (parts[2] === "pub" || parts[2] === "priv")) {
    return { kind: "list", which: parts[2], scope: scope(parts[3]) };
  }
  if (parts[1] === "pick" && parts.length === 3 && /^[0-9]{7,8}$/.test(parts[2])) {
    return { kind: "pick", code: parts[2] };
  }
  return null;
}

/** Strict destination address validation for DM external claims. */
export function validateClaimDestinationAddress(
  chain: ClaimChain,
  raw: string,
  inputMode?: unknown,
): { ok: true; normalized: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (chain === "solana") {
    if (!isValidSolanaAddress(trimmed)) {
      return { ok: false, error: "That doesn't look like a valid Solana address. Please paste a base58 Solana wallet address." };
    }
    return { ok: true, normalized: trimmed };
  }
  if (!isAddress(trimmed)) {
    return { ok: false, error: "That doesn't look like a valid EVM 0x address. Please paste a valid 0x... wallet address." };
  }
  const checksummed = getAddress(trimmed);
  const lower = checksummed.toLowerCase();
  if (lower === zeroAddress) {
    return { ok: false, error: "Zero address cannot receive funds. Please paste your own wallet address." };
  }

  const mode = parseNetworkMode(inputMode);
  const cfg = cctpChainsForMode(mode)[chain as CctpChainId];
  const forbidden = new Set<string>([
    zeroAddress,
    USDC_ADDRESS.toLowerCase(),
    usdcAddressForMode(mode).toLowerCase(),
    cctpTokenMessengerForMode(mode).toLowerCase(),
    gatewayWalletAddressForMode(mode).toLowerCase(),
  ]);
  if (cfg) {
    forbidden.add(cfg.usdcAddress.toLowerCase());
    if (cfg.gaslessRouter) forbidden.add(cfg.gaslessRouter.toLowerCase());
  }
  const escrowCandidates: Array<string | undefined> = [
    process.env.ESCROW_ADDRESS,
    process.env.MAINNET_ESCROW_ADDRESS,
    process.env.TESTNET_ESCROW_ADDRESS,
  ];
  try {
    const escrowEnv = getEscrowEnvironmentConfig(mode);
    escrowCandidates.push(escrowEnv.address, escrowEnv.previousAddress);
  } catch {
    // Escrow configuration is best-effort here; protocol contracts above are always blocked.
  }
  for (const candidate of escrowCandidates) {
    if (typeof candidate === "string" && isAddress(candidate)) forbidden.add(candidate.toLowerCase());
  }
  if (forbidden.has(lower) || isBlockedClaimDestination(lower)) {
    return { ok: false, error: "That is a protocol contract address, not a wallet. Please paste your own wallet address." };
  }
  return { ok: true, normalized: checksummed };
}

/**
 * Atomically claims a Telegram `update_id` in `telegram_webhook_updates`.
 * Returns `true` if this is the first delivery, `false` on Telegram retries.
 */
export async function claimTelegramWebhookUpdate(database: Database, updateId: bigint): Promise<boolean> {
  const [inserted] = await database
    .insert(telegramWebhookUpdates)
    .values({ updateId })
    .onConflictDoNothing({ target: telegramWebhookUpdates.updateId })
    .returning({ updateId: telegramWebhookUpdates.updateId });
  return Boolean(inserted);
}

/** Releases a claimed update_id when downstream processing fails so a retry is not dropped. */
export async function releaseTelegramWebhookUpdate(database: Database, updateId: bigint): Promise<void> {
  await database.delete(telegramWebhookUpdates).where(eq(telegramWebhookUpdates.updateId, updateId));
}

/** Pre-checks whether a non-Arc CCTP V2 claim amount covers the 0.05% Fazer fee + Circle Forwarding/Fast fee. */
export async function checkCrossChainClaimFeasibility(
  destChain: ClaimChain,
  netUnits: bigint,
  inputMode: unknown = "mainnet",
): Promise<{ feasible: true } | { feasible: false; minRecommendedUsdc: string }> {
  if (destChain === "arc") return { feasible: true };
  const mode = parseNetworkMode(inputMode);
  const chains = cctpChainsForMode(mode);
  const sourceCfg = chains.arc;
  const destCfg = chains[destChain as CctpChainId];
  if (!destCfg) return { feasible: false, minRecommendedUsdc: "1.00" };

  const platformFeeUnits = (netUnits * 5n) / 10_000n;
  const burnAmountUnits = netUnits - platformFeeUnits;
  if (burnAmountUnits <= 0n) return { feasible: false, minRecommendedUsdc: "1.00" };

  if (bridgeUsesForwarding("arc", destChain as CctpChainId, mode)) {
    const tiers = await fetchCctpV2ForwardFees(sourceCfg.domainId, destCfg.domainId, {
      includeRecipientSetup: destChain === "solana",
    networkMode: mode,
    }).catch(() => null);
    const tier = tiers ? pickForwardFeeTier(tiers, true) : null;
    if (tier) {
      const fwdMaxFee = forwardMaxFeeUnits(burnAmountUnits, tier);
      if (fwdMaxFee >= burnAmountUnits) {
        const minNeeded = fwdMaxFee + platformFeeUnits + 100_000n; // +$0.10 buffer
        return { feasible: false, minRecommendedUsdc: formatUsdcCommas(minNeeded) };
      }
      return { feasible: true };
    }
  }

  const cctpFees = await fetchCctpV2Fees(sourceCfg.domainId, destCfg.domainId, mode).catch(() => ({
    fastTransferSupported: false,
    fastFeeBps: 0,
  }));
  const rawFastFee =
    cctpFees.fastTransferSupported && cctpFees.fastFeeBps > 0
      ? computeBpsCeiling(burnAmountUnits, cctpFees.fastFeeBps) + 1_000n
      : 0n;
  if (rawFastFee >= burnAmountUnits) {
    return { feasible: false, minRecommendedUsdc: formatUsdcCommas(rawFastFee + platformFeeUnits + 100_000n) };
  }
  return { feasible: true };
}

async function findLinkedUserByTelegramId(database: Database, telegramUserId: string) {
  const [row] = await database
    .select({ userId: identities.userId, username: identities.username })
    .from(identities)
    .where(and(eq(identities.platform, "telegram"), eq(identities.accountId, telegramUserId), isNull(identities.unlinkedAt)))
    .limit(1);
  return row ?? null;
}

/** Keeps a linked account's stored Telegram username current, it powers every @username → user ID lookup. */
async function syncTelegramUsername(database: Database, telegramUserId: string, username: unknown) {
  const u = typeof username === "string" ? normalizeTelegramUsername(username) : null;
  if (!u) return;
  await database
    .update(identities)
    .set({ username: u })
    .where(
      and(
        eq(identities.platform, "telegram"),
        eq(identities.accountId, telegramUserId),
        isNull(identities.unlinkedAt),
        sql`lower(${identities.username}) <> ${u}`,
      ),
    );
}

/** A Fazer handle's linked Telegram user ID, the other verified handle → numeric ID mapping we hold. */
async function findTelegramIdByFazerHandle(database: Database, handle: string) {
  const [profile] = await database
    .select({ userId: profiles.userId, isPrivate: profiles.isPrivate })
    .from(profiles)
    .where(eq(sql`lower(${profiles.username})`, handle))
    .limit(1);
  if (!profile || profile.isPrivate) return null;
  const [ident] = await database
    .select({ accountId: identities.accountId, username: identities.username })
    .from(identities)
    .where(
      and(
        eq(identities.userId, profile.userId),
        eq(identities.platform, "telegram"),
        isNull(identities.unlinkedAt),
      ),
    )
    .limit(1);
  return ident ?? null;
}

async function setBotSession(
  database: Database,
  telegramUserId: string,
  state: string,
  payload: Record<string, unknown>,
  now: Date,
  ttlMs: number = SESSION_TTL_MS,
) {
  const expiresAt = new Date(now.getTime() + ttlMs);
  await database
    .insert(telegramBotSessions)
    .values({ telegramUserId, state, payload, expiresAt, updatedAt: now })
    .onConflictDoUpdate({
      target: telegramBotSessions.telegramUserId,
      set: { state, payload, expiresAt, updatedAt: now },
    });
}

async function getBotSession(database: Database, telegramUserId: string, now: Date) {
  const [row] = await database
    .select()
    .from(telegramBotSessions)
    .where(eq(telegramBotSessions.telegramUserId, telegramUserId))
    .limit(1);
  if (!row) return null;
  if (row.expiresAt < now) {
    await database.delete(telegramBotSessions).where(eq(telegramBotSessions.telegramUserId, telegramUserId));
    return null;
  }
  return row;
}

async function clearBotSession(database: Database, telegramUserId: string) {
  await database.delete(telegramBotSessions).where(eq(telegramBotSessions.telegramUserId, telegramUserId));
}

/** Whether an update can possibly do anything: a callback, a private-chat message, or a group message holding one of our commands. */
export function isActionableTelegramUpdate(update: TelegramUpdate, botUsername: string): boolean {
  if (update.callback_query) return true;
  const message = update.message;
  if (!message) return false;
  const chatType = message.chat?.type;
  if (chatType === "private") return true;
  if (chatType === "group" || chatType === "supergroup") {
    return typeof message.text === "string" && parseTelegramCommand(message, botUsername) !== null;
  }
  return false;
}

export async function handleTelegramWebhookUpdate(rt: TelegramBotRuntime, update: TelegramUpdate): Promise<void> {
  const now = rt.now?.() ?? new Date();

  // With group privacy off Telegram delivers EVERY group message. Chatter that is not one of our commands is
  // dropped before it costs a dedupe write: only callbacks, private chats and group commands are actionable.
  if (!isActionableTelegramUpdate(update, rt.botUsername)) return;

  let claimedUpdateId: bigint | null = null;
  if (typeof update.update_id === "number" && Number.isSafeInteger(update.update_id)) {
    const id = BigInt(update.update_id);
    const fresh = await claimTelegramWebhookUpdate(rt.db, id);
    if (!fresh) return;
    claimedUpdateId = id;
  }

  try {
    await processClaimedTelegramUpdate(rt, update, now);
  } catch (err) {
    if (claimedUpdateId !== null) {
      await releaseTelegramWebhookUpdate(rt.db, claimedUpdateId).catch(() => {});
    }
    throw err;
  }
}

async function processClaimedTelegramUpdate(
  rt: TelegramBotRuntime,
  update: TelegramUpdate,
  now: Date,
): Promise<void> {
  const send = rt.sendMessage ?? telegramSendMessage;

  if (update.callback_query) {
    await handleCallbackQuery(rt, update.callback_query, now);
    return;
  }

  const message = update.message;
  if (!message) return;
  const chatId = message.chat?.id;
  const messageId = message.message_id;
  const chatType = message.chat?.type;
  if (typeof chatId !== "number" || typeof messageId !== "number") return;

  const isGroup = chatType === "group" || chatType === "supergroup";
  const isPrivate = chatType === "private";

  if (isGroup) {
    if (typeof message.text !== "string") return;
    const parsed = parseTelegramCommand(message, rt.botUsername);
    if (!parsed) return;
    const groupLimit = await rateLimit(rt.db, `tg-group:${chatId}`, { limit: 20, windowMs: 60_000, now });
    if (!groupLimit.ok) return;
    const groupUserId = telegramNumericUserId(message.from?.id);
    if (groupUserId) {
      const userLimit = await rateLimit(rt.db, `tg-group-user:${groupUserId}`, { limit: 10, windowMs: 60_000, now });
      if (!userLimit.ok) return;
    }
    if (parsed.command === "claim") {
      // Never reveal anything in the group: the same text and only a DM deep link,
      // regardless of whether the code exists or belongs to the sender.
      const code = parsed.args.trim().match(/^#?([0-9]{7,8})$/)?.[1] ?? null;
      await send(
        rt.botToken,
        sendMessageBody(chatId, "Claims are private. Continue in a private chat with me.", {
          replyTo: messageId,
          button: {
            text: "Continue Claim in DM →",
            url: `https://t.me/${rt.botUsername}?start=${code ? `claim_${code}` : "claim"}`,
          },
        }),
      );
      return;
    }
    if (parsed.command !== "send" && parsed.command !== "pay") return;
    if (groupUserId && (await telegramUserModeIsMainnet(rt, groupUserId))) {
      await send(rt.botToken, sendMessageBody(chatId, TELEGRAM_MAINNET_DISABLED_MSG, { replyTo: messageId }));
      return;
    }
    let sendArgs = parseTelegramSendArgs(parsed.args);

    // In groups, a reply can supply the recipient when the command carries no recipient token:
    // "/pay 5" pays the replied-to user 5 USDC, and bare "/send" opens a recipient-only sheet.
    const amountOnly = telegramSendAmountOnlyArgs(parsed.args);
    const replyFrom = message.reply_to_message?.from;
    if (replyFrom && (parsed.args.trim() === "" || amountOnly !== null)) {
      if (replyFrom.is_bot === true) {
        await send(rt.botToken, sendMessageBody(chatId, "You can't pay a bot.", { replyTo: messageId }));
        return;
      }
      // The permanent numeric ID is the recipient, never the mutable @username: a username that
      // later changes hands must not drag the payment to its new holder. Service accounts - the
      // Telegram system account 777000 and the anonymous-admin / channel-post bot 1087968824 -
      // own nothing, so a reply to one carries no recipient at all and the command shows usage.
      const SERVICE_ACCOUNT_IDS = new Set(["777000", "1087968824"]);
      const rawReplyUserId = telegramNumericUserId(replyFrom.id);
      const replyUserId = rawReplyUserId && !SERVICE_ACCOUNT_IDS.has(rawReplyUserId) ? rawReplyUserId : null;
      if (replyUserId && groupUserId && replyUserId === groupUserId) {
        await send(rt.botToken, sendMessageBody(chatId, "You can't pay yourself.", { replyTo: messageId }));
        return;
      }
      const replyUsername = typeof replyFrom.username === "string" ? normalizeTelegramUsername(replyFrom.username) : null;
      sendArgs = replyUserId
        ? {
            ok: true,
            prefill: {
              kind: "telegram",
              recipient: replyUserId,
              ...(replyUsername ? { display: `@${replyUsername}` } : {}),
              ...(amountOnly ? { amount: amountOnly } : {}),
            },
          }
        : { ok: false };
    }

    await send(
      rt.botToken,
      sendMessageBody(
        chatId,
        sendArgs.ok
          ? telegramSendPromptText(sendArgs.prefill)
          : SEND_USAGE_MESSAGE,
        {
          replyTo: messageId,
          button: telegramSendStartAppButton(rt.botUsername, sendArgs.ok ? sendArgs.prefill : null),
        },
      ),
    );
    return;
  }

  if (!isPrivate) return;

  const tgUserId = telegramNumericUserId(message.from?.id);
  if (!tgUserId) return;

  const rl = await rateLimit(rt.db, `tg-dm:${tgUserId}`, { limit: 25, windowMs: 60_000, now });
  if (!rl.ok) {
    await send(rt.botToken, sendMessageBody(chatId, "Too many requests. Please wait a moment and try again."));
    return;
  }

  // Keep a linked account's stored Telegram username current, it's the only @username → user ID map we hold.
  await syncTelegramUsername(rt.db, tgUserId, message.from?.username);

  // Detect forwarded messages in private DM: show their Telegram User ID + safe deep-link to the Send mini app.
  const forwarded = extractForwardedUser(message);
  if (forwarded) {
    if (forwarded.isBot) {
      await send(rt.botToken, sendMessageBody(chatId, "Bots can't receive Fazer payments."));
      return;
    }
    const label = forwarded.username ? `${forwarded.name} (@${forwarded.username})` : forwarded.name;
    await send(
      rt.botToken,
      sendMessageBody(
        chatId,
        `${escapeHtml(label)}'s Telegram User ID:\n<code>${forwarded.id}</code>\n\n${SEND_IN_APP_MESSAGE}`,
        {
          parseMode: "HTML",
          button: openFazerSendButton(rt.site, { toTelegramId: forwarded.id }),
        },
      ),
    );
    return;
  }
  if (message.forward_origin?.type === "hidden_user") {
    await send(
      rt.botToken,
      sendMessageBody(
        chatId,
        `This user hides their Telegram account on forwards. Use /getuserid or open Fazer to send securely.`,
        { button: openFazerSendButton(rt.site) },
      ),
    );
    return;
  }

  // Native user-picker answer (`request_users` keyboard): the clean path to anyone's numeric ID.
  const shared = extractUsersShared(message);
  if (shared) {
    const label = shared.username ? `@${shared.username}` : shared.name;
    await send(
      rt.botToken,
      sendMessageBody(chatId, `${escapeHtml(label)}'s Telegram User ID:\n<code>${shared.userId}</code>`, {
        parseMode: "HTML",
        removeKeyboard: true,
      }),
    );
    await send(
      rt.botToken,
      sendMessageBody(chatId, `Send USDC to ${escapeHtml(label)}:`, {
        parseMode: "HTML",
        button: openFazerSendButton(rt.site, { toTelegramId: shared.userId }),
      }),
    );
    return;
  }

  if (typeof message.text !== "string") return;
  const parsed = parseTelegramCommand(message, rt.botUsername);
  if (parsed) {
    await handlePrivateCommand(rt, chatId, tgUserId, message, parsed.command, parsed.args, now);
    return;
  }

  // Non-command text in private DM: advance active claim wizard session if any.
  await handlePrivateSessionText(rt, chatId, tgUserId, message.text.trim(), now, message.from, messageId);
}

/**
 * `/start 2sv_<token>`: the deep link the Two-Step Verification setup/re-link sheet renders. Validates
 * the token (exists, unexpired, unconsumed), burns it in the same transaction while capturing the
 * permanent numeric Telegram user ID - never the changeable @username - then creates the 5-minute
 * 6-digit OTP and delivers it in chat. An invalid, expired, or reused token answers cleanly WITHOUT
 * any OTP, so a leaked or guessed link never spams codes and never reveals whether a token exists.
 */
async function handleTwoStepDeepLink(
  rt: TelegramBotRuntime,
  chatId: number,
  tgUserId: string,
  from: TelegramMessage["from"],
  rawToken: string,
  now: Date,
): Promise<void> {
  const send = rt.sendMessage ?? telegramSendMessage;
  const username = typeof from?.username === "string" ? from.username : null;

  const result = await consumeSetupTokenForTelegram(rt.db, {
    token: rawToken,
    telegramUserId: tgUserId,
    telegramUsername: username,
    now,
  });

  if (!result.ok) {
    await send(
      rt.botToken,
      sendMessageBody(
        chatId,
        result.reason === "used"
          ? "This verification link was already used. Open Settings → Login Protection on Fazer to start again."
          : "This verification link is invalid or expired. Open Settings → Login Protection on Fazer to start again.",
      ),
    );
    return;
  }

  const { otp } = await createTwoStepOtp(rt.db, {
    userId: result.token.userId,
    telegramUserId: tgUserId,
    purpose: result.token.purpose,
    setupTokenId: result.token.id,
    now,
  });

  await send(
    rt.botToken,
    sendMessageBody(
      chatId,
      `Your Fazer verification code: ${otp}\n\nIt expires in 5 minutes. Enter it on Fazer to finish ${result.token.purpose === "relink" ? "re-linking your Telegram account" : "setting up Two-Step Verification"}.\n\nNever share this code. Fazer will never ask for it in chat.`,
    ),
  );
}

async function handlePrivateCommand(
  rt: TelegramBotRuntime,
  chatId: number,
  tgUserId: string,
  message: TelegramMessage,
  command: string,
  args: string,
  now: Date,
): Promise<void> {
  const send = rt.sendMessage ?? telegramSendMessage;
  const settingsUrl = new URL("/settings", rt.site).toString();

  // /claim is deliberately ungated: the payment row's own networkMode drives every claim step, so a
  // mainnet-held payment claims on Base regardless of the user's selected network setting.
  if ((command === "send" || command === "pay" || command === "balance" || command === "history") && (await telegramUserModeIsMainnet(rt, tgUserId))) {
    await clearBotSession(rt.db, tgUserId);
    await send(rt.botToken, sendMessageBody(chatId, TELEGRAM_MAINNET_DISABLED_MSG, { button: miniAppButton("Open Fazer Settings", settingsUrl) }));
    return;
  }

  if (command === "send" || command === "pay") {
    await clearBotSession(rt.db, tgUserId);
    const sendArgs = parseTelegramSendArgs(args);
    await send(
      rt.botToken,
      sendMessageBody(
        chatId,
        sendArgs.ok
          ? telegramSendPromptText(sendArgs.prefill)
          : SEND_USAGE_MESSAGE,
        {
          button: openFazerSendButton(rt.site, { prefill: sendArgs.ok ? sendArgs.prefill : null }),
        },
      ),
    );
    return;
  }

  if (command === "start") {
    await clearBotSession(rt.db, tgUserId);
    const claimMatch = args.match(new RegExp(`^claim_(${UUID_SEGMENT})$`, "i"));
    if (claimMatch) {
      await startDmClaimByPaymentId(rt, chatId, tgUserId, message.from, claimMatch[1], now);
      return;
    }
    const codeMatch = args.match(/^claim_#?([0-9]{7,8})$/);
    if (codeMatch) {
      await startDmClaimByCode(rt, chatId, tgUserId, message.from, codeMatch[1], now);
      return;
    }
    // Two-Step Verification deep link: validate + burn the single-use token, capture the permanent
    // numeric Telegram user ID, and answer the 6-digit OTP the user enters back on fazer.pro.
    // Every other /start payload (empty, claim codes, garbage) falls through to the welcome card
    // and NEVER sends an OTP.
    const twoStepMatch = args.match(/^2sv_([A-Za-z0-9_-]{20,64})$/);
    if (twoStepMatch) {
      await handleTwoStepDeepLink(rt, chatId, tgUserId, message.from, twoStepMatch[1], now);
      return;
    }
    const welcome = welcomeText();
    const buttons = welcomeButtons(rt.site);
    const sendPhoto = rt.sendPhoto ?? telegramSendPhoto;
    const photo = await sendPhoto(
      rt.botToken,
      sendPhotoBody(chatId, `${rt.site}/banners/telegram-welcome.jpg`, welcome, { buttons, parseMode: "HTML" }),
    );
    // Fall back to plain text if the image can't be sent (e.g. Telegram can't fetch a localhost URL).
    if (!photo.sent) {
      await send(rt.botToken, sendMessageBody(chatId, welcome, { buttons, parseMode: "HTML" }));
    }
    return;
  }

  if (command === "claim") {
    await clearBotSession(rt.db, tgUserId);
    const codeMatch = args.trim().match(/^#?([0-9]{7,8})$/);
    if (codeMatch) {
      await startDmClaimByCode(rt, chatId, tgUserId, message.from, codeMatch[1], now);
      return;
    }
    await showClaimablePaymentsInDm(rt, chatId, tgUserId, message.from, now);
    return;
  }

  if (command === "link") {
    const linked = await findLinkedUserByTelegramId(rt.db, tgUserId);
    await send(
      rt.botToken,
      sendMessageBody(
        chatId,
        linked
          ? "Your Telegram account is linked to Fazer. Incoming Telegram payments land straight in your wallet."
          : "Connect your Telegram account on Fazer to auto-receive USDC and manage your account.",
        { button: miniAppButton(linked ? "Open Fazer Settings" : "Connect Telegram on Fazer", settingsUrl) },
      ),
    );
    return;
  }

  if (command === "getuserid") {
    await handleGetUserIdCommand(rt, chatId, tgUserId, args);
    return;
  }

  if (command === "receive") {
    await clearBotSession(rt.db, tgUserId);
    const receiveUrl = new URL("/tma/receive", rt.site);
    receiveUrl.searchParams.set("source", "tg_bot");
    await send(
      rt.botToken,
      sendMessageBody(chatId, "Open Fazer inside Telegram to receive USDC.", {
        button: miniAppButton("Open Receive", receiveUrl.toString()),
      }),
    );
    return;
  }

  if (command === "help") {
    await send(
      rt.botToken,
      sendMessageBody(
        chatId,
        "Fazer Bot Commands:\n\n" +
          "• /start: Open the Fazer App\n" +
          "• /send @username 10: Open a prefilled Send sheet\n" +
          "• /receive: Open your receive address\n" +
          "• /claim: See your unclaimed public & private payments\n" +
          "• /claim <code>: Claim a specific payment by its #code\n" +
          "• /balance: Check your Fazer USDC balance & Arc free quota\n" +
          "• /history: View your last 5 Fazer payments & claims\n" +
          "• /link: Connect your Telegram account on Fazer\n" +
          "• /getuserid: Get your own or a friend's Telegram User ID (tap-to-copy)\n\n" +
          "To send USDC securely with Passkey / Password / 2FA verification, open the Fazer App.",
        { button: openFazerSendButton(rt.site) },
      ),
    );
    return;
  }

  if (command === "balance") {
    const view = await dmBalanceText(rt, tgUserId, now);
    await send(
      rt.botToken,
      sendMessageBody(chatId, view.text, {
        button: view.linked
          ? miniAppButton("Manage Settings", settingsUrl)
          : miniAppButton("Connect Telegram on Fazer", settingsUrl),
      }),
    );
    return;
  }

  if (command === "history") {
    const linked = await findLinkedUserByTelegramId(rt.db, tgUserId);
    if (!linked) {
      await send(
        rt.botToken,
        sendMessageBody(chatId, "Link your Telegram account to Fazer first to view your history.", {
          button: miniAppButton("Connect Telegram on Fazer", settingsUrl),
        }),
      );
      return;
    }
    const rows = await rt.db
      .select({
        id: payments.id,
        senderUserId: payments.senderUserId,
        recipientHandle: payments.recipientHandle,
        amountUnits: payments.amountUnits,
        feeUnits: payments.feeUnits,
        status: payments.status,
        claimCode: payments.claimCode,
        tokenSymbol: payments.tokenSymbol,
        tokenDecimals: payments.tokenDecimals,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .where(
        and(
          eq(payments.recipientPlatform, "telegram"),
          or(
            eq(payments.senderUserId, linked.userId),
            telegramClaimantWhere(message.from),
          ),
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(5);

    if (rows.length === 0) {
      await send(rt.botToken, sendMessageBody(chatId, "No Telegram sends or claims yet."));
      return;
    }
    const lines = rows.map((r) => {
      const dir = r.senderUserId === linked.userId ? "Sent" : "Received";
      const amt = assetCommas(r.senderUserId === linked.userId ? r.amountUnits : r.amountUnits - r.feeUnits, r.tokenDecimals);
      const code = r.claimCode ? ` · #${r.claimCode}` : "";
      return `• ${dir} <b>${amt} ${rowSymbol(r)}</b> (${r.status})${code} · ${agoText(r.createdAt, now)}`;
    });
    await send(
      rt.botToken,
      sendMessageBody(chatId, `Last ${rows.length} Telegram Payments:\n\n${lines.join("\n")}`, {
        button: miniAppButton("View Full Activity", new URL("/activity", rt.site).toString()),
        parseMode: "HTML",
      }),
    );
    return;
  }

  await send(rt.botToken, sendMessageBody(chatId, "Unknown command. Type /help to see available commands."));
}

/**
 * `/getuserid`, someone's numeric Telegram User ID, three ways: no args is the caller's own,
 * `@username`/`handle` resolves a linked Telegram username or a Fazer handle, and anything else gets
 * Telegram's native `request_users` picker (the only way to read an ID the bot hasn't met).
 * Privacy: replies carry only the numeric ID and a display handle, never emails, wallets, or balances.
 */
async function handleGetUserIdCommand(rt: TelegramBotRuntime, chatId: number, tgUserId: string, args: string): Promise<void> {
  const send = rt.sendMessage ?? telegramSendMessage;
  const picker = { text: "Select a Telegram user", requestId: 1001 };

  const q = args.trim().replace(/^@/, "").split(/\s+/)[0] ?? "";
  if (!q) {
    await send(
      rt.botToken,
      sendMessageBody(
        chatId,
        `Your Telegram User ID:\n<code>${tgUserId}</code>\n\nNeed someone else's? Pick them below, I'll show their ID.`,
        { parseMode: "HTML", requestUsersPicker: picker },
      ),
    );
    return;
  }

  const tgHandle = normalizeTelegramUsername(q);
  const fazerHandle = /^[a-z0-9][a-z0-9_.]{1,18}[a-z0-9]$/.test(q.toLowerCase()) ? q.toLowerCase() : null;
  if (!tgHandle && !fazerHandle) {
    await send(rt.botToken, sendMessageBody(chatId, "That doesn't look like a valid @username or Fazer handle."));
    return;
  }

  // 1. A Telegram username verified by sign-in (stored on the linked identity).
  let found: { userId: string; label: string } | null = null;
  if (tgHandle) {
    const resolve = rt.lookupAccount ?? lookupAccount;
    const resolved = await resolve("telegram", tgHandle, { fresh: true });
    if (resolved.ok && !resolved.user.usernameBound) {
      found = { userId: resolved.user.userId, label: `@${tgHandle}` };
    }
  }
  // 2. A Fazer handle whose owner linked their Telegram account.
  if (!found && fazerHandle) {
    const linked = await findTelegramIdByFazerHandle(rt.db, fazerHandle);
    if (linked) found = { userId: linked.accountId, label: `@${linked.username}` };
  }

  if (found) {
    await send(
      rt.botToken,
      sendMessageBody(chatId, `${escapeHtml(found.label)}'s Telegram User ID:\n<code>${found.userId}</code>`, {
        parseMode: "HTML",
        ...(found.userId !== tgUserId
          ? {
              button: openFazerSendButton(rt.site, { toTelegramId: found.userId }),
            }
          : {}),
      }),
    );
    return;
  }

  await send(
    rt.botToken,
    sendMessageBody(
      chatId,
      `I don't know @${q} yet, Telegram only lets me look up users you pick yourself. Tap below and select them from your contacts.`,
      { requestUsersPicker: picker },
    ),
  );
}

const VERIFIED_CLAIM_TTL_MS = 5 * 60 * 1000;


/** The verified-password window the bot's sessions carry (`verifiedUntil` epoch ms). */
export function claimPasswordVerifiedUntil(payload: Record<string, unknown>, paymentId: string, now: Date): number | null {
  if (String(payload.paymentId ?? "") !== paymentId) return null;
  const until = typeof payload.verifiedUntil === "number" ? payload.verifiedUntil : null;
  return until !== null && until > now.getTime() ? until : null;
}

type DmClaimableItem = Awaited<ReturnType<typeof listClaimableEnriched>>[number];

/** A claimable item's network scope from its own row mode: Base Mainnet rows never hide under testnet. */
function claimNetScope(item: { networkMode?: unknown }): ClaimNetScope {
  return item.networkMode === "mainnet" ? "m" : "t";
}

const CLAIM_NET_LABEL: Record<ClaimNetScope, string> = { t: "Testnet", m: "Base Mainnet" };

/** The "pick a network" card for users with pending claims on both networks. */
function claimChooserView(testnetCount: number, mainnetCount: number): { text: string; buttons: InlineButton[][] } {
  return {
    text: `You have pending claims on both Testnet (${testnetCount}) and Base Mainnet (${mainnetCount}). Choose a network:`,
    buttons: [
      [{ text: "Claim on Testnet", callback_data: "clm:net:t" }],
      [{ text: "Claim on Mainnet", callback_data: "clm:net:m" }],
    ],
  };
}

/** All held escrow payments this DM user may claim: their numeric ID plus their current username's pseudo ID. */
async function dmClaimablePayments(
  rt: TelegramBotRuntime,
  from: { id?: unknown; username?: unknown } | undefined,
  now?: Date,
) {
  const ids = telegramClaimAccountIds(from);
  const byId = new Map<string, DmClaimableItem>();
  for (const accountId of ids) {
    const items = await listClaimableEnriched(
      rt.db,
      { platform: "telegram", accountId },
      { includePrivate: true, ...(now ? { now } : {}) },
    );
    for (const it of items) byId.set(it.id, it);
  }
  return [...byId.values()];
}

/** The Pub/Priv rows of a scoped summary, scoped when the scope is mainnet or both networks have claims. */
function dmClaimSummaryButtons(items: DmClaimableItem[], scope: ClaimNetScope, dual: boolean): InlineButton[][] {
  const suff = scope === "m" || dual ? `:${scope}` : "";
  const pub = items.filter((p) => !p.isPrivate);
  const priv = items.filter((p) => p.isPrivate);
  const buttons: InlineButton[][] = [];
  if (pub.length > 0) buttons.push([{ text: `Public Payments (${pub.length})`, callback_data: `clm:list:pub${suff}` }]);
  if (priv.length > 0) buttons.push([{ text: `Private Payments (${priv.length})`, callback_data: `clm:list:priv${suff}` }]);
  return buttons;
}

/**
 * The /claim summary card (counts + per-list buttons), shared by the command, Back and the
 * network chooser. `scope` pins one network; absent (auto) shows a two-button chooser when the
 * user has pending claims on BOTH networks, or the only network that does. A requested scope that
 * has nothing left degrades to auto so stale buttons never dead-end.
 */
async function dmClaimSummaryView(
  rt: TelegramBotRuntime,
  tgUserId: string,
  from: { id?: unknown; username?: unknown } | undefined,
  now: Date,
  scope?: ClaimNetScope,
): Promise<{ text: string; buttons?: InlineButton[][] }> {
  const account = { platform: "telegram" as const, accountId: tgUserId };
  await Promise.all([nudgePendingDeposits(rt.db, { account }), nudgeClaimSettlement(rt.db)]);

  const claimable = await dmClaimablePayments(rt, from, now);
  const testnetItems = claimable.filter((p) => claimNetScope(p) === "t");
  const mainnetItems = claimable.filter((p) => claimNetScope(p) === "m");
  const dual = testnetItems.length > 0 && mainnetItems.length > 0;

  if (claimable.length === 0) {
    return {
      text: "You have no pending payments to claim right now.\nLink your Telegram account on Fazer with /link to also receive payments straight into your Fazer wallet.",
    };
  }

  if (scope === undefined || (scope === "t" ? testnetItems : mainnetItems).length === 0) {
    if (dual) return claimChooserView(testnetItems.length, mainnetItems.length);
    scope = testnetItems.length > 0 ? "t" : "m";
  }

  const items = scope === "m" ? mainnetItems : testnetItems;
  const pub = items.filter((p) => !p.isPrivate);
  const priv = items.filter((p) => p.isPrivate);
  const buttons = dmClaimSummaryButtons(items, scope, dual);
  // Dual users can hop back to the network chooser; auto `clm:sum` lands there while both have claims.
  if (dual) buttons.push([{ text: "← Networks", callback_data: "clm:sum" }]);
  const networkTag = dual ? ` on ${CLAIM_NET_LABEL[scope]}` : "";
  return { text: `You have ${pub.length} public and ${priv.length} private unclaimed payments${networkTag}.`, buttons };
}

/** DM `/claim` with no args: public/private counts, then per-list buttons. */
async function showClaimablePaymentsInDm(
  rt: TelegramBotRuntime,
  chatId: number,
  tgUserId: string,
  from: { id?: unknown; username?: unknown } | undefined,
  now: Date,
) {
  const send = rt.sendMessage ?? telegramSendMessage;
  const view = await dmClaimSummaryView(rt, tgUserId, from, now);
  await send(rt.botToken, sendMessageBody(chatId, view.text, { buttons: view.buttons }));
}

/**
 * `clm:list:pub` / `clm:list:priv`: up to 10 payments, newest first, amount first, ID in parens.
 * When `editId` is set the list rewrites the summary's own message instead of posting a new one.
 * Buttons that would be ambiguous (two payments with the same amount) get a #code suffix.
 */
async function sendDmClaimList(
  rt: TelegramBotRuntime,
  chatId: number,
  from: { id?: unknown; username?: unknown } | undefined,
  which: "pub" | "priv",
  now: Date,
  editId?: number,
  scope?: ClaimNetScope,
) {
  const all = await dmClaimablePayments(rt, from, now);
  const testnetCount = all.filter((p) => claimNetScope(p) === "t").length;
  const mainnetCount = all.length - testnetCount;
  const dual = testnetCount > 0 && mainnetCount > 0;
  // An unscoped list tap with claims on both networks can't pick one - show the chooser instead.
  if (scope === undefined) {
    if (dual) {
      const chooser = claimChooserView(testnetCount, mainnetCount);
      await sendStep(rt, chatId, editId, chooser.text, { buttons: chooser.buttons });
      return;
    }
    scope = mainnetCount > 0 ? "m" : "t";
  }
  const claimable = all.filter((p) => claimNetScope(p) === scope && (which === "priv" ? p.isPrivate : !p.isPrivate));

  if (claimable.length === 0) {
    await sendStep(rt, chatId, editId, "None left to claim here. Type /claim to refresh.", { buttons: [[BACK_BUTTON]] });
    return;
  }

  const items = claimable.slice(0, 10);
  const amountCounts = new Map<string, number>();
  for (const p of items) amountCounts.set(p.receive, (amountCounts.get(p.receive) ?? 0) + 1);

  // Only a dual-network user needs the network tag on each card; single-network text stays as today.
  const netTag = dual ? ` · ${scope === "m" ? "Base" : "Arc"}` : "";
  const cards = items.map((p) => {
    const amt = commaDecimal(p.receive);
    const sym = (p.token ?? "USDC").toUpperCase();
    const idTag = `(Payment ID #${p.claimCode ?? p.id.slice(0, 8)})`;
    return which === "priv"
      ? `<b>${amt} ${sym}</b> ${idTag} · ${expiryText(p.expiresAt, now)}${netTag}`
      : `<b>${amt} ${sym}</b> from <b>@${escapeHtml(p.sender?.handle ?? "fazer")}</b> ${idTag} · ${expiryText(p.expiresAt, now)}${netTag}`;
  });

  const buttons: InlineButton[][] = items
    .filter((p) => p.claimCode)
    .map((p) => {
      const amt = commaDecimal(p.receive);
      const sym = (p.token ?? "USDC").toUpperCase();
      const dupe = (amountCounts.get(p.receive) ?? 0) > 1;
      const base = which === "priv" ? `Unlock & Claim ${amt} ${sym}` : `Claim ${amt} ${sym}`;
      return [{ text: dupe ? `${base} · #${p.claimCode}` : base, callback_data: `clm:pick:${p.claimCode}` }];
    });
  const backSuff = scope === "m" || dual ? `:${scope}` : "";
  buttons.push([{ text: "← Back", callback_data: `clm:sum${backSuff}` }]);

  await sendStep(rt, chatId, editId, cards.join("\n\n"), { buttons, parseMode: "HTML" });
}

/** Loads a held escrow telegram payment by claim code or id, authorized against this DM user. */
async function findDmClaimablePayment(
  rt: TelegramBotRuntime,
  from: { id?: unknown; username?: unknown } | undefined,
  where: { code?: string; id?: string },
) {
  const ownership = telegramClaimantWhere(from);
  const [row] = await rt.db
    .select()
    .from(payments)
    .where(
      and(
        where.code ? eq(payments.claimCode, where.code) : eq(payments.id, where.id!),
        eq(payments.route, "escrow"),
        eq(payments.status, "held"),
        ownership,
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The Mini App claim link for a payment. Password-protected payments always claim there, claim
 * passwords are never accepted in Telegram chat.
 */
function dmClaimUrl(rt: TelegramBotRuntime, paymentId: string): string {
  return new URL(`/claim/${claimToken(paymentId, rt.claimSecret ?? claimLinkSecret())}?source=tg_bot`, rt.site).toString();
}

/** Sends the "claim inside the Mini App" prompt with the payment's web_app button. */
async function sendDmClaimMiniAppButton(
  rt: TelegramBotRuntime,
  chatId: number,
  payment: typeof payments.$inferSelect,
  text: string,
  editId?: number,
) {
  const net = assetCommas(payment.amountUnits - payment.feeUnits, payment.tokenDecimals);
  const backToList: InlineButton = { text: "← Back", callback_data: `clm:list:${payment.isPrivate ? "priv" : "pub"}:${payment.networkMode === "mainnet" ? "m" : "t"}` };
  await sendStep(rt, chatId, editId, text, {
    parseMode: "HTML",
    buttons: [
      [{ text: `Claim ${net} ${rowSymbol(payment)}`, web_app: { url: dmClaimUrl(rt, payment.id) } }],
      [{ text: "Cancel", callback_data: "clm:cancel" }, backToList],
    ],
  });
}

/** The password-protected claim prompt shown above the Mini App claim button. */
function passwordProtectedClaimText(payment: typeof payments.$inferSelect): string {
  const net = assetCommas(payment.amountUnits - payment.feeUnits, payment.tokenDecimals);
  const sym = rowSymbol(payment);
  const id = payment.claimCode ?? payment.id.slice(0, 8);
  // $USDC only for USDC - a "$SPACEX" cashtag would auto-link as a ticker in chat.
  const amount = sym === "USDC" ? `${net} $USDC` : `${net} ${sym}`;
  return `Your <b>${amount}</b> is Protected With Password [ Payment #${id} ]\n\nOpen Fazer here in Telegram to enter Password securely\n\nNever send a claim password in chat.`;
}

async function startDmClaimByCode(
  rt: TelegramBotRuntime,
  chatId: number,
  tgUserId: string,
  from: { id?: unknown; username?: unknown } | undefined,
  code: string,
  now: Date,
  editId?: number,
) {
  const payment = await findDmClaimablePayment(rt, from, { code });
  if (!payment) {
    await sendStep(rt, chatId, editId, `No claimable payment #${code} for your Telegram account.`, { buttons: [[BACK_BUTTON]] });
    return;
  }
  await startDmClaimForPayment(rt, chatId, tgUserId, payment, now, editId);
}

async function startDmClaimByPaymentId(
  rt: TelegramBotRuntime,
  chatId: number,
  tgUserId: string,
  from: { id?: unknown; username?: unknown } | undefined,
  paymentId: string,
  now: Date,
  editId?: number,
) {
  const payment = await findDmClaimablePayment(rt, from, { id: paymentId });
  if (!payment) {
    await sendStep(rt, chatId, editId, "This payment is no longer available to claim (it may already be claimed or expired).", {
      buttons: [[BACK_BUTTON]],
    });
    return;
  }
  await startDmClaimForPayment(rt, chatId, tgUserId, payment, now, editId);
}

/** Entry point of the per-payment DM claim flow: password first, then the wallet choice. */
async function startDmClaimForPayment(
  rt: TelegramBotRuntime,
  chatId: number,
  tgUserId: string,
  payment: typeof payments.$inferSelect,
  now: Date,
  editId?: number,
) {
  if (payment.claimPasswordHash) {
    // The session stays armed: a password typed in chat anyway is deleted and redirected to the app.
    await setBotSession(rt.db, tgUserId, "awaiting_claim_password", { paymentId: payment.id }, now, VERIFIED_CLAIM_TTL_MS);
    await sendDmClaimMiniAppButton(rt, chatId, payment, passwordProtectedClaimText(payment), editId);
    return;
  }

  await setBotSession(rt.db, tgUserId, "claim_wallet", { paymentId: payment.id }, now, VERIFIED_CLAIM_TTL_MS);
  await sendDmWalletChoice(rt, chatId, tgUserId, payment, editId);
}

/** Wallet destination choice; `claim_wallet` session must already hold the paymentId + any verifiedUntil. */
async function sendDmWalletChoice(
  rt: TelegramBotRuntime,
  chatId: number,
  tgUserId: string,
  payment: typeof payments.$inferSelect,
  editId?: number,
) {
  const net = assetCommas(payment.amountUnits - payment.feeUnits, payment.tokenDecimals);
  const codeTag = payment.claimCode ? ` #${payment.claimCode}` : "";

  const fazerRecipient = await findDotsRecipient(rt.db, "telegram", tgUserId);
  const buttons: InlineButton[][] = [];
  if (fazerRecipient) {
    buttons.push([{ text: "Claim to My Fazer Wallet", callback_data: `clm:fazer:${payment.id}` }]);
  }
  buttons.push([{ text: "Claim to External Wallet", callback_data: `clm:ext:${payment.id}` }]);
  if (!fazerRecipient) {
    buttons.push([miniAppButton("Link Fazer Account", new URL("/settings", rt.site).toString())]);
  }
  buttons.push([{ text: "Cancel", callback_data: "clm:cancel" }, { text: "← Back", callback_data: `clm:list:${payment.isPrivate ? "priv" : "pub"}:${payment.networkMode === "mainnet" ? "m" : "t"}` }]);

  await sendStep(rt, chatId, editId, `Payment${codeTag}: ${net} ${rowSymbol(payment)}. Choose where to claim it:`, { buttons });
}

/** `nav:*` taps on the /start card: the same message morphs between welcome, balance and guide. */
async function handleNavCallback(
  rt: TelegramBotRuntime,
  query: TelegramCallbackQuery,
  chatId: number,
  tgUserId: string,
  data: string,
  now: Date,
): Promise<void> {
  const messageId = typeof query.message?.message_id === "number" ? query.message.message_id : undefined;
  const isPhoto = query.message?.photo !== undefined;
  const backHome: InlineButton[][] = [[{ text: "← Back", callback_data: "nav:home" }]];
  const settingsUrl = new URL("/settings", rt.site).toString();

  let text: string;
  let buttons: InlineButton[][];
  if (data === "nav:home") {
    text = welcomeText();
    buttons = welcomeButtons(rt.site);
  } else if (data === "nav:bal") {
    const view = await dmBalanceText(rt, tgUserId, now);
    text = view.text;
    buttons = [
      [miniAppButton(view.linked ? "Manage Settings" : "Connect Telegram on Fazer", settingsUrl)],
      ...backHome,
    ];
  } else if (data === "nav:how") {
    text = howItWorksText();
    buttons = backHome;
  } else {
    return;
  }

  if (typeof messageId !== "number") return;
  if (isPhoto) {
    await (rt.editCaption ?? telegramEditMessageCaption)(rt.botToken, editCaptionBody(chatId, messageId, text, { buttons, ...(data === "nav:home" ? { parseMode: "HTML" as const } : {}) }));
  } else {
    await (rt.editMessage ?? telegramEditMessageText)(rt.botToken, editMessageBody(chatId, messageId, text, { buttons, ...(data === "nav:home" ? { parseMode: "HTML" as const } : {}) }));
  }
}

async function handleCallbackQuery(rt: TelegramBotRuntime, query: TelegramCallbackQuery, now: Date): Promise<void> {
  const send = rt.sendMessage ?? telegramSendMessage;
  const answerCb = rt.answerCallback ?? telegramAnswerCallbackQuery;

  const cbId = typeof query.id === "string" ? query.id : null;
  const data = typeof query.data === "string" ? query.data : "";
  const chatId = query.message?.chat?.id;
  const chatType = query.message?.chat?.type;
  const tgUserId = telegramNumericUserId(query.from?.id);

  if (cbId) await answerCb(rt.botToken, cbId);
  if (chatType !== "private" || typeof chatId !== "number" || !tgUserId) return;

  const rl = await rateLimit(rt.db, `tg-dm:${tgUserId}`, { limit: 25, windowMs: 60_000, now });
  if (!rl.ok) {
    await send(rt.botToken, sendMessageBody(chatId, "Too many requests. Please wait a moment."));
    return;
  }

  if (data.startsWith("nav:")) {
    await handleNavCallback(rt, query, chatId, tgUserId, data, now);
    return;
  }

  if (data.startsWith("snd:")) {
    await clearBotSession(rt.db, tgUserId);
    await send(
      rt.botToken,
      sendMessageBody(chatId, SEND_IN_APP_MESSAGE, {
        button: openFazerSendButton(rt.site),
      }),
    );
    return;
  }

  const parsed = parseTelegramClaimCallback(data);
  if (!parsed) return;

  // The message this tap came on is the one every step rewrites, nothing new lands in chat.
  const editId = typeof query.message?.message_id === "number" ? query.message.message_id : undefined;

  if (parsed.kind === "cancel") {
    await clearBotSession(rt.db, tgUserId);
    await sendStep(rt, chatId, editId, "Cancelled. Type /claim anytime to start again.");
    return;
  }

  if (parsed.kind === "summary" || parsed.kind === "network") {
    const view = await dmClaimSummaryView(rt, tgUserId, query.from, now, parsed.scope);
    await sendStep(rt, chatId, editId, view.text, { buttons: view.buttons });
    return;
  }

  if (parsed.kind === "list") {
    await sendDmClaimList(rt, chatId, query.from, parsed.which, now, editId, parsed.scope);
    return;
  }

  if (parsed.kind === "pick") {
    await startDmClaimByCode(rt, chatId, tgUserId, query.from, parsed.code, now, editId);
    return;
  }

  if (parsed.kind === "detail") {
    await startDmClaimByPaymentId(rt, chatId, tgUserId, query.from, parsed.paymentId, now, editId);
    return;
  }

  // Same authorization as the pick/deep-link paths: recipient account ids OR the bound Telegram id.
  const payment = await findDmClaimablePayment(rt, query.from, { id: parsed.paymentId });

  if (!payment) {
    await clearBotSession(rt.db, tgUserId);
    await sendStep(rt, chatId, editId, "This payment is no longer available to claim (it may already be claimed or expired).", {
      buttons: [[BACK_BUTTON]],
    });
    return;
  }

  const backToDetail: InlineButton = { text: "← Back", callback_data: `clm:pay:${payment.id}` };

  // Password-protected payments claim inside the Mini App, never by typing the password in chat.
  // The session stays armed so a password typed here anyway is deleted and redirected.
  if (payment.claimPasswordHash) {
    await setBotSession(rt.db, tgUserId, "awaiting_claim_password", { paymentId: payment.id }, now, VERIFIED_CLAIM_TTL_MS);
    await sendDmClaimMiniAppButton(rt, chatId, payment, passwordProtectedClaimText(payment), editId);
    return;
  }

  if (parsed.kind === "fazer") {
    const linked = await findLinkedUserByTelegramId(rt.db, tgUserId);
    if (!linked) {
      await sendStep(rt, chatId, editId, "Your Telegram account isn't linked to Fazer yet.", {
        buttons: [
          [miniAppButton("Connect Telegram on Fazer", new URL("/settings", rt.site).toString())],
          [backToDetail],
        ],
      });
      return;
    }
    await executeDmClaim(rt, chatId, tgUserId, {
      mode: "fazer",
      paymentId: payment.id,
      accountId: payment.recipientAccountId,
      editId,
    });
    return;
  }

  if (parsed.kind === "ext") {
    // External claims settle on the payment's own primary chain (Arc testnet, Base mainnet):
    // ask for the EVM address straight away, no chain picker.
    await setBotSession(
      rt.db,
      tgUserId,
      "awaiting_address",
      { paymentId: payment.id, chain: primaryChainIdForMode(payment.networkMode), ...(typeof editId === "number" ? { promptMessageId: editId } : {}) },
      now,
    );
    await sendStep(
      rt,
      chatId,
      editId,
      `Paste your ${primaryChainIdForMode(payment.networkMode) === "base" ? "Base" : "Arc"} wallet address (0x...) for ${assetCommas(payment.amountUnits - payment.feeUnits, payment.tokenDecimals)} ${rowSymbol(payment)} below:`,
      { buttons: [[{ text: "Cancel", callback_data: "clm:cancel" }, backToDetail]] },
    );
    return;
  }

  if (parsed.kind === "chain") {
    // Mainnet claims are Base-only in the bot: no CCTP cross-chain options are ever offered here,
    // and any stale clm:ch:<other> button is refused (non-USDC assets cannot bridge at all).
    if (parseNetworkMode(payment.networkMode) === "mainnet" && parsed.chain !== primaryChainIdForMode("mainnet")) {
      await sendStep(rt, chatId, editId, "That claim option isn't available for this payment.", {
        buttons: [[backToDetail]],
      });
      return;
    }
    const netUnits = payment.amountUnits - payment.feeUnits;
    const feasibility = await checkCrossChainClaimFeasibility(parsed.chain, netUnits, payment.networkMode);
    if (!feasibility.feasible) {
      const home = primaryChainIdForMode(payment.networkMode) === "base" ? "base" : "arc";
      const homeLabel = home === "base" ? "Base" : "Arc";
      const buttons: InlineButton[][] = [
        [{ text: `Claim on ${homeLabel} (Free)`, callback_data: `clm:ch:${home}:${payment.id}` }],
        [miniAppButton("Link Fazer Account", new URL("/settings", rt.site).toString())],
        [backToDetail],
      ];
      await sendStep(
        rt,
        chatId,
        editId,
        `${assetCommas(netUnits, payment.tokenDecimals)} ${rowSymbol(payment)} is below the cross-chain bridge & forwarding fee threshold for ${parsed.chain} (recommended minimum: ~${feasibility.minRecommendedUsdc} USDC).\n\nClaim on ${homeLabel} for free or link a Fazer account instead:`,
        { buttons },
      );
      return;
    }

    await setBotSession(
      rt.db,
      tgUserId,
      "awaiting_address",
      { paymentId: payment.id, chain: parsed.chain, ...(typeof editId === "number" ? { promptMessageId: editId } : {}) },
      now,
    );
    const addrHint = parsed.chain === "solana" ? "Solana (base58)" : "EVM (0x...)";
    await sendStep(rt, chatId, editId, `Paste your ${addrHint} wallet address for ${parsed.chain} below:`, {
      buttons: [[{ text: "Cancel", callback_data: "clm:cancel" }, backToDetail]],
    });
  }
}

async function handlePrivateSessionText(
  rt: TelegramBotRuntime,
  chatId: number,
  tgUserId: string,
  text: string,
  now: Date,
  from: { id?: unknown; username?: unknown } | undefined,
  messageId?: number,
): Promise<void> {
  const send = rt.sendMessage ?? telegramSendMessage;
  const deleteMessage = rt.deleteMessage ?? telegramDeleteMessage;
  const session = await getBotSession(rt.db, tgUserId, now);
  if (!session) {
    await send(rt.botToken, sendMessageBody(chatId, "Type /claim to claim pending payments, or /help for all commands."));
    return;
  }

  if (session.state === "awaiting_claim_password") {
    // The message may be a password, so delete it best-effort and send the user to the app instead of
    // verifying it here. The session stays armed so later guesses get the same treatment.
    const paymentId = String(session.payload.paymentId ?? "");
    if (typeof messageId === "number") {
      await deleteMessage(rt.botToken, chatId, messageId).catch(() => {});
    }
    const payment = await findDmClaimablePayment(rt, from, { id: paymentId });
    if (!payment) {
      await clearBotSession(rt.db, tgUserId);
      await send(rt.botToken, sendMessageBody(chatId, "This payment is no longer available to claim."));
      return;
    }
    await sendDmClaimMiniAppButton(
      rt,
      chatId,
      payment,
      "Claim passwords are entered inside the Fazer app, never in chat. Open it to claim securely:",
    );
    return;
  }

  if (session.state === "awaiting_address") {
    const paymentId = String(session.payload.paymentId ?? "");
    const payment = await findDmClaimablePayment(rt, from, { id: paymentId });
    if (!payment) {
      await clearBotSession(rt.db, tgUserId);
      await send(rt.botToken, sendMessageBody(chatId, "This payment is no longer available."));
      return;
    }
    const chain = String(session.payload.chain ?? primaryChainIdForMode(payment.networkMode)) as ClaimChain;

    const validated = validateClaimDestinationAddress(chain, text, payment.networkMode);
    if (!validated.ok) {
      await send(rt.botToken, sendMessageBody(chatId, validated.error, { button: { text: "Cancel", callback_data: "clm:cancel" } }));
      return;
    }

    await clearBotSession(rt.db, tgUserId);
    const promptMessageId = typeof session.payload.promptMessageId === "number" ? session.payload.promptMessageId : undefined;
    await executeDmClaim(rt, chatId, tgUserId, {
      mode: "external",
      paymentId,
      accountId: payment.recipientAccountId,
      chain,
      externalAddress: validated.normalized,
      editId: promptMessageId,
    });
    return;
  }
}

async function executeDmClaim(
  rt: TelegramBotRuntime,
  chatId: number,
  tgUserId: string,
  p: {
    mode: "fazer" | "external";
    paymentId: string;
    accountId: string;
    chain?: ClaimChain;
    externalAddress?: string;
    editId?: number;
  },
) {
  const send = rt.sendMessage ?? telegramSendMessage;
  const [paymentModeRow] = await rt.db
    .select({ networkMode: payments.networkMode })
    .from(payments)
    .where(eq(payments.id, p.paymentId))
    .limit(1);
  // The payment row's own mode drives escrow env, signer, wallet rail and requestClaim's
  // network check - the user's selected network setting never matters for claims.
  const mode = parseNetworkMode(paymentModeRow?.networkMode);
  const now = rt.now?.() ?? new Date();
  const env = getEscrowEnvironmentConfig(mode);
  const escrows = {
    escrow: env.address as Address,
    previousEscrow: env.previousAddress as Address | undefined,
  };

  let to: Address;
  let targetChain: ClaimChain = p.chain ?? primaryChainIdForMode(mode);
  let externalAddress: string | undefined;

  if (p.mode === "fazer") {
    const linked = await findLinkedUserByTelegramId(rt.db, tgUserId);
    if (!linked) {
      await clearBotSession(rt.db, tgUserId);
      await send(rt.botToken, sendMessageBody(chatId, "Link your Telegram account to Fazer first."));
      return;
    }
    const arcWallet = await ensureWallet(rt.db, linked.userId, circleWalletProvider, { networkMode: mode });
    to = arcWallet.address;
    targetChain = primaryChainIdForMode(mode);
  } else if (targetChain === primaryChainIdForMode(mode)) {
    to = p.externalAddress as Address;
  } else {
    to = await getRelayerArcAddress(mode);
    externalAddress = p.externalAddress;
  }

  const signed = await requestClaim(
    rt.db,
    {
      signer: await claimSignerAccount(mode),
      ...escrows,
      policy: claimPolicy(),
    },
    {
      platform: "telegram",
      accountId: p.accountId,
      paymentId: p.paymentId,
      to,
      chain: targetChain,
      externalAddress,
      networkMode: mode,
    },
  );

  if (!signed.ok) {
    if (signed.reason === "password_invalid") {
      await send(
        rt.botToken,
        sendMessageBody(chatId, `Wrong password (${signed.attemptsLeft} attempt${signed.attemptsLeft === 1 ? "" : "s"} left). Try again or cancel:`, {
          button: { text: "Cancel", callback_data: "clm:cancel" },
        }),
      );
      return;
    }
    if (signed.reason === "password_required") {
      // The row gained a password after this flow started: claim passwords live in the app, not chat.
      const [pwRow] = await rt.db
        .select()
        .from(payments)
        .where(eq(payments.id, p.paymentId))
        .limit(1);
      if (pwRow) {
        await setBotSession(rt.db, tgUserId, "awaiting_claim_password", { paymentId: pwRow.id }, now, VERIFIED_CLAIM_TTL_MS);
        await sendDmClaimMiniAppButton(rt, chatId, pwRow, passwordProtectedClaimText(pwRow), p.editId);
        return;
      }
    }
    await clearBotSession(rt.db, tgUserId);
    const msg =
      signed.reason === "password_required"
        ? "This payment needs its claim password. Open it in the Fazer app to enter it securely."
        : signed.reason === "password_locked"
        ? "Too many wrong password guesses. This payment is temporarily locked."
        : signed.reason === "too_many_claims"
          ? "Daily claim limit reached. Try again later."
          : signed.reason === "claim_in_progress"
            ? "This claim is already being submitted on-chain."
            : `Couldn't claim this payment (${signed.reason}).`;
    await send(rt.botToken, sendMessageBody(chatId, msg));
    return;
  }

  await clearBotSession(rt.db, tgUserId);
  // The wallet-choice card becomes the progress note, its buttons can't be tapped twice.
  await sendStep(rt, chatId, p.editId, "Claim signed! Submitting on-chain now...");

  await submitAndSettleClaim(rt.db, p.paymentId).catch((err) => {
    log.warn("telegram DM claim submitAndSettleClaim failed", {
      paymentId: p.paymentId,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  const [updated] = await rt.db
    .select({
      amountUnits: payments.amountUnits,
      feeUnits: payments.feeUnits,
      claimCode: payments.claimCode,
      tokenSymbol: payments.tokenSymbol,
      tokenDecimals: payments.tokenDecimals,
      claimTxHash: payments.claimTxHash,
      claimBridgeTxHash: payments.claimBridgeTxHash,
      status: payments.status,
    })
    .from(payments)
    .where(eq(payments.id, p.paymentId))
    .limit(1);

  const claimedAmount = updated ? assetCommas(updated.amountUnits - updated.feeUnits, updated.tokenDecimals) : "";
  const claimedSymbol = updated ? rowSymbol(updated) : "USDC";
  const txHash = updated?.claimBridgeTxHash ?? updated?.claimTxHash;
  const chainLabel = targetChain === "base" ? "Base" : targetChain === "arc" ? "Arc" : targetChain;

  // The one bot message allowed a single emoji: the final claim confirmation. Hashes and
  // addresses sit in <code> so a tap copies them, each on its own line so nothing wraps mid-hash.
  const confirmLines = [`<b>✅ Claimed ${escapeHtml(claimedAmount)} ${escapeHtml(claimedSymbol)}</b>`];
  confirmLines.push("");
  if (p.mode === "fazer") {
    confirmLines.push(`Wallet: your Fazer wallet (${escapeHtml(chainLabel)})`);
  } else {
    confirmLines.push(`Network: ${escapeHtml(chainLabel)}`);
    if (p.externalAddress) confirmLines.push(`To: <code>${escapeHtml(p.externalAddress)}</code>`);
  }
  if (updated?.claimCode) confirmLines.push(`Claim: #${escapeHtml(updated.claimCode)}`);
  if (txHash) {
    confirmLines.push(`Tx: <code>${escapeHtml(txHash)}</code>`);
  } else {
    confirmLines.push("Settlement is confirming on-chain.");
  }

  await send(
    rt.botToken,
    sendMessageBody(chatId, confirmLines.join("\n"), {
      button: miniAppButton("Open Fazer", rt.site),
      parseMode: "HTML",
    }),
  );
}
