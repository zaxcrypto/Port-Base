export const VERIFICATION_INTENT_TTL_MS = 5 * 60 * 1000;
export const VERIFY_RESULT_MESSAGE_TYPE = "fazer/verify-result";

export type VerificationChannel = "extension" | "telegram" | "mcp";
export type VerificationNetworkMode = "mainnet" | "testnet";
export type VerificationIntentStatus = "pending" | "verifying" | "executed" | "cancelled" | "expired" | "failed";
export type VerificationMethodSummary = { hasPasskey: boolean; hasPin: boolean };

export type SanitizedVerificationIntent = {
  id: string;
  channel: VerificationChannel;
  networkMode: VerificationNetworkMode;
  recipientPlatform: string;
  recipientHandleOrAddress: string;
  recipientAccountId: string;
  quotedFeeUnits: string;
  quotedDebitUnits: string;
  quotedReceiveUnits: string;
  quotedSponsored: boolean;
  refundDays: number;
  replyClaim: boolean;
  isPrivate: boolean;
  amount: string;
  asset: string;
  chain: string;
  status: VerificationIntentStatus;
  txHash: string | null;
  explorerUrl: string | null;
  errorMessage: string | null;
  expiresAt: string;
  createdAt: string;
  executedAt: string | null;
};

export type VerifyResultMessage = {
  type: typeof VERIFY_RESULT_MESSAGE_TYPE;
  intentId: string;
  status: "executed" | "cancelled" | "failed" | "expired";
  txHash: string | null;
  explorerUrl: string | null;
  paymentId?: string | null;
  claimUrl?: string | null;
  claimCode?: string | null;
  route?: "direct" | "escrow" | null;
  recipientDmStatus?: "delivered" | "unreachable" | null;
  telegramShareUrl?: string | null;
};

export function isIntentExpired(expiresAtMs: number, nowMs: number): boolean {
  return nowMs >= expiresAtMs;
}

export function resolveVerificationStartMode(
  methods: VerificationMethodSummary,
  webAuthnAvailable: boolean,
): "passkey" | "pin" | "setup" {
  if (methods.hasPasskey && webAuthnAvailable) return "passkey";
  if (methods.hasPin) return "pin";
  if (methods.hasPasskey) return "passkey";
  return "setup";
}

export function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(Math.max(0, remainingMs) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

const RESULT_STATUSES = new Set(["executed", "cancelled", "failed", "expired"]);
const nullableString = (value: unknown) => value === null || value === undefined || typeof value === "string";

export function isVerifyResultMessage(value: unknown): value is VerifyResultMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as Record<string, unknown>;
  if (msg.type !== VERIFY_RESULT_MESSAGE_TYPE) return false;
  if (typeof msg.intentId !== "string" || msg.intentId.length === 0) return false;
  if (typeof msg.status !== "string" || !RESULT_STATUSES.has(msg.status)) return false;
  if (!(msg.txHash === null || typeof msg.txHash === "string")) return false;
  if (!(msg.explorerUrl === null || typeof msg.explorerUrl === "string")) return false;
  if (!nullableString(msg.paymentId) || !nullableString(msg.claimUrl) || !nullableString(msg.claimCode) || !nullableString(msg.telegramShareUrl)) return false;
  if (
    msg.recipientDmStatus !== undefined &&
    msg.recipientDmStatus !== null &&
    msg.recipientDmStatus !== "delivered" &&
    msg.recipientDmStatus !== "unreachable"
  ) {
    return false;
  }
  if (msg.route !== undefined && msg.route !== null && msg.route !== "direct" && msg.route !== "escrow") return false;
  return true;
}
