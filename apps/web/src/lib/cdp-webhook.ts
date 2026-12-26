import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { verifications } from "@/db/schema";

const MAX_SIGNATURE_AGE_SECONDS = 5 * 60;

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

const hmacHex = (secret: string, payload: string) => createHmac("sha256", secret).update(payload, "utf8").digest("hex");

/**
 * CDP signs every delivery as `X-Webhook-Signature: t=<unix>,v0=<hmac>,h=<header names>,v1=<hmac>`
 * (`X-Hook0-Signature` carries the identical value): v0 is HMAC-SHA256 over `<t>.<body>`, v1 over
 * `<t>.<h>.<header values>.<body>`. A delivery is accepted when either digest matches and the timestamp
 * is inside a five minute window. The bare-hex HMAC of the body stays accepted for older senders.
 */
export function verifySignature(
  rawBody: string,
  header: string,
  secret: string,
  headers?: Pick<Headers, "get">,
  nowMs: number = Date.now(),
  opts?: { allowUntimestamped?: boolean },
): boolean {
  const allowUntimestamped =
    opts?.allowUntimestamped ?? (process.env.NODE_ENV !== "production" || process.env.CDP_WEBHOOK_ALLOW_UNTIMESTAMPED === "1");
  const clean = header.trim().replace(/^sha256=/, "");
  if (!clean) return false;
  // The bare-hex form carries no timestamp and is replayable forever; production drops it unless
  // explicitly allowed (CDP_WEBHOOK_ALLOW_UNTIMESTAMPED=1).
  if (!clean.includes("=")) return allowUntimestamped && safeEqualHex(clean, hmacHex(secret, rawBody));

  const parts = new Map<string, string>();
  for (const part of clean.split(",")) {
    const i = part.indexOf("=");
    if (i > 0) parts.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  const t = parts.get("t");
  if (!t || !/^\d{9,12}$/.test(t)) return false;
  if (Math.abs(nowMs / 1000 - Number(t)) > MAX_SIGNATURE_AGE_SECONDS) return false;

  const v0 = parts.get("v0");
  if (v0 && safeEqualHex(v0, hmacHex(secret, `${t}.${rawBody}`))) return true;

  const v1 = parts.get("v1");
  const names = parts.get("h");
  if (v1 && names !== undefined && headers) {
    const values = names
      .split(" ")
      .filter(Boolean)
      .map((name) => headers.get(name) ?? "")
      .join(".");
    return safeEqualHex(v1, hmacHex(secret, `${t}.${names}.${values}.${rawBody}`));
  }
  return false;
}

export interface CdpTransferEvent {
  contractAddress?: string;
  contract_address?: string;
  tokenAddress?: string;
  asset?: string;
  to?: string;
  recipient?: string;
  from?: string;
  sender?: string;
  amount?: string;
  value?: string;
  transactionHash?: string;
  transaction_hash?: string;
  logIndex?: number;
  log_index?: number;
  network?: string;
  parameters?: { from?: string; to?: string; value?: string };
}

export interface NormalizedTransfer {
  contract: string;
  to: string;
  from: string;
  amount: string;
  transactionHash: string | undefined;
  logIndex: number | undefined;
}

export function normalizeEvent(event: CdpTransferEvent): NormalizedTransfer {
  return {
    contract: (event.contract_address ?? event.contractAddress ?? event.tokenAddress ?? event.asset ?? "").toLowerCase(),
    to: (event.parameters?.to ?? event.to ?? event.recipient ?? "").toLowerCase(),
    from: event.parameters?.from ?? event.from ?? event.sender ?? "",
    amount: event.parameters?.value ?? event.amount ?? event.value ?? "",
    transactionHash: event.transaction_hash ?? event.transactionHash,
    logIndex: event.log_index ?? event.logIndex,
  };
}

// Exact-replay protection: the whole signature value is fresh inside the 5-minute verify window,
// so a verbatim repeat of an accepted delivery is dropped. The signature itself is never logged.
const DELIVERY_TTL_MS = 6 * 60 * 1000;
const DELIVERY_MAX = 500;
const seenDeliveries = new Map<string, number>();

export function isReplayedDelivery(signatureHeader: string, nowMs = Date.now()): boolean {
  const at = seenDeliveries.get(signatureHeader);
  return at !== undefined && nowMs - at < DELIVERY_TTL_MS;
}

export function markDeliveryProcessed(signatureHeader: string, nowMs = Date.now()): void {
  if (seenDeliveries.size >= DELIVERY_MAX) {
    for (const [k, at] of seenDeliveries) if (nowMs - at >= DELIVERY_TTL_MS) seenDeliveries.delete(k);
    while (seenDeliveries.size >= DELIVERY_MAX) {
      const oldest = seenDeliveries.keys().next().value;
      if (oldest === undefined) break;
      seenDeliveries.delete(oldest);
    }
  }
  seenDeliveries.set(signatureHeader, nowMs);
}

function cdpDeliveryRowId(signatureHeader: string): string {
  const digest = createHash("sha256").update(signatureHeader, "utf8").digest("hex");
  return `cdp-wh:${digest.slice(0, 32)}`;
}

/**
 * Cross-instance DB-backed replay protection for CDP webhooks using the `verifications` table.
 * Returns `true` if this delivery is fresh and claimed; `false` if already seen on any instance.
 * Falls back to in-memory replay protection if the DB insert fails unexpectedly.
 */
export async function claimCdpDeliveryDb(
  database: Database,
  signatureHeader: string,
  nowMs = Date.now(),
): Promise<boolean> {
  if (isReplayedDelivery(signatureHeader, nowMs)) return false;
  const id = cdpDeliveryRowId(signatureHeader);
  try {
    const [inserted] = await database
      .insert(verifications)
      .values({
        id,
        identifier: "cdp-webhook-delivery",
        value: id,
        expiresAt: new Date(nowMs + DELIVERY_TTL_MS),
        createdAt: new Date(nowMs),
        updatedAt: new Date(nowMs),
      })
      .onConflictDoNothing({ target: verifications.id })
      .returning({ id: verifications.id });
    if (!inserted) {
      markDeliveryProcessed(signatureHeader, nowMs);
      return false;
    }
    return true;
  } catch {
    return !isReplayedDelivery(signatureHeader, nowMs);
  }
}

/** Releases a DB-claimed CDP delivery on handler error so CDP retries are not dropped. */
export async function releaseCdpDeliveryDb(database: Database, signatureHeader: string): Promise<void> {
  seenDeliveries.delete(signatureHeader);
  await database.delete(verifications).where(eq(verifications.id, cdpDeliveryRowId(signatureHeader))).catch(() => {});
}

// CDP delivers at least once, so a retried event must not email the user twice (per-instance memory).
const seenEvents = new Set<string>();
const SEEN_EVENTS_MAX = 500;

export function alreadySeen(transfer: NormalizedTransfer): boolean {
  if (!transfer.transactionHash) return false;
  const key = `${transfer.transactionHash}:${transfer.logIndex ?? ""}:${transfer.to}`;
  if (seenEvents.has(key)) return true;
  if (seenEvents.size >= SEEN_EVENTS_MAX) seenEvents.delete(seenEvents.values().next().value as string);
  seenEvents.add(key);
  return false;
}
