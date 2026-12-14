import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { approvalGrants } from "@/db/schema";
import type { ApprovalsResponse } from "./api/contract";
import { approvalStatus, checkPassword, storePassword, type ApprovalStatus } from "./approval-password";
import { notifySafe } from "./notifications";
import { passwordProblem } from "./password-rules";
import { verifyStepUp, type StepUpAction, type StepUpRp } from "./step-up";

/**
 * Approvals (#122): what lets a payment, a looser setting, a new password or a change
 * of passkeys go ahead. A passkey (a step-up bound to that exact action) approves it, or the user's
 * password, except where only a passkey will do: inside another site's frame, where that page could draw a
 * password box of its own over Fazer's.
 */

/** GET /api/approvals' body, which the password/PIN routes answer too. */
export function approvalsBody(status: ApprovalStatus): ApprovalsResponse {
  const cooldown = status.outboundCooldownUntil?.toISOString() ?? null;
  return {
    password: {
      set: status.password,
      kind: status.kind,
      lockedUntil: status.lockedUntil?.toISOString() ?? null,
      resetAfter: status.resetAfter?.toISOString() ?? null,
      outboundCooldownUntil: cooldown,
    },
    pin: status.pin,
    outboundCooldownUntil: cooldown,
    passkeys: status.passkeys,
  };
}

/**
 * What came with a request to approve it: a passkey assertion for exactly this action, the password
 * (or 6-digit PIN), or a 2FA step-up challenge this request already completed (`verifiedMfaMethod`,
 * the consumed token's verify method - server-derived, never client-supplied).
 */
export interface Approval {
  passkeyAssertion?: string;
  password?: string;
  verifiedMfaMethod?: "passkey" | "totp" | "pin" | "password";
}

export type ApprovalFailure =
  | { reason: "approval_required" }
  | { reason: "passkey_required" }
  | { reason: "passkey_invalid" }
  | { reason: "password_not_set" }
  | { reason: "password_invalid"; attemptsLeft: number }
  | { reason: "password_locked"; lockedUntil: Date };

export type ApprovalResult = { ok: true } | ({ ok: false } & ApprovalFailure);

export async function verifyApproval(
  db: Database,
  p: { userId: string; action: StepUpAction; approval: Approval; passkeyOnly?: boolean; rp: StepUpRp; now?: Date },
): Promise<ApprovalResult> {
  if (p.approval.passkeyAssertion) {
    const verified = await verifyStepUp(db, { userId: p.userId, action: p.action, assertion: p.approval.passkeyAssertion, rp: p.rp, now: p.now });
    return verified.ok ? { ok: true } : { ok: false, reason: "passkey_invalid" };
  }
  // A completed step-up challenge is proof of possession, so it approves without asking twice.
  // Inside another site's frame it never counts (passkey assertion bound to this action only).
  // CRITICAL (3-Tier Policy): Google Authenticator (TOTP) is NEVER accepted to approve Tier 2
  // outbound payments or transfers, nor the security-posture changes that would let a single
  // synchronized-secret factor bootstrap stronger credentials - passkey changes and 2FA/2SV setup.
  const isTier2Outbound = p.action.type === "payment" || p.action.type === "transfer";
  const isSecurityPosture =
    p.action.type === "passkeys" ||
    p.action.type === "two_factor_setup" ||
    p.action.type === "two_step_setup" ||
    p.action.type === "account_unlink";
  if (
    p.approval.verifiedMfaMethod &&
    !p.passkeyOnly &&
    !((isTier2Outbound || isSecurityPosture) && p.approval.verifiedMfaMethod === "totp")
  ) {
    return { ok: true };
  }
  if (p.approval.password !== undefined && !p.passkeyOnly) {
    return checkPassword(db, { userId: p.userId, password: p.approval.password, now: p.now });
  }
  return { ok: false, reason: p.passkeyOnly ? "passkey_required" : "approval_required" };
}

/** How recently someone with nothing else to approve it must have signed in with Google to set a first password: as for a first passkey. */
export const FIRST_PASSWORD_SIGN_IN_MS = 24 * 60 * 60 * 1000;

export type PasswordChange =
  | { ok: true; status: ApprovalStatus }
  | ({ ok: false } & ApprovalFailure)
  | { ok: false; reason: "weak"; message: string }
  | { ok: false; reason: "fresh_sign_in_required" };

/**
 * Sets the user's password. Changing it needs the current one or a passkey, unless a reset has waited its
 * day. A first password needs a passkey's approval when there's a passkey, and otherwise a Google sign-in
 * from the last day, as Better Auth asks before adding a first passkey.
 */
export async function setPassword(
  db: Database,
  p: { userId: string; password: string; approval: Approval; signedInAt: Date; rp: StepUpRp; now?: Date },
): Promise<PasswordChange> {
  const now = p.now ?? new Date();
  const problem = passwordProblem(p.password);
  if (problem) return { ok: false, reason: "weak", message: problem };

  const status = await approvalStatus(db, p.userId, now);
  const resetReady = status.resetAfter !== null && status.resetAfter <= now;
  if (status.password ? !resetReady : status.passkeys > 0) {
    const approved = await verifyApproval(db, {
      userId: p.userId,
      action: { type: "password" },
      approval: p.approval,
      passkeyOnly: !status.password,
      rp: p.rp,
      now,
    });
    if (!approved.ok) return approved;
  } else if (!status.password && now.getTime() - p.signedInAt.getTime() > FIRST_PASSWORD_SIGN_IN_MS) {
    return { ok: false, reason: "fresh_sign_in_required" };
  }

  await storePassword(db, { userId: p.userId, password: p.password });
  await notifySafe(db, {
    userId: p.userId,
    type: "security",
    title: status.password ? "Approval Password Updated" : "Approval Password Set",
    body: status.password
      ? "Your payment approval password was changed."
      : "Your payment approval password is now active.",
    dedupeKey: status.password
      ? `security:password-updated:${p.userId}:${now.getTime()}`
      : `security:password-init:${p.userId}`,
  });
  return { ok: true, status: await approvalStatus(db, p.userId, now) };
}

/** How long a passkey grant lasts: long enough to go through the browser's passkey prompt, or to retry it. */
export const GRANT_TTL_MS = 5 * 60 * 1000;

/**
 * Lets the user add or remove a passkey in the next few minutes, once their password or a passkey approves
 * it. Without either there's nothing to approve with: the password comes first.
 */
export async function grantPasskeyChange(
  db: Database,
  p: { userId: string; approval: Approval; rp: StepUpRp; now?: Date },
): Promise<{ ok: true; expiresAt: Date } | ({ ok: false } & ApprovalFailure)> {
  const now = p.now ?? new Date();
  const status = await approvalStatus(db, p.userId, now);
  if (!status.password && status.passkeys === 0) return { ok: false, reason: "password_not_set" };

  const approved = await verifyApproval(db, { userId: p.userId, action: { type: "passkeys" }, approval: p.approval, rp: p.rp, now });
  if (!approved.ok) return approved;
  const expiresAt = new Date(now.getTime() + GRANT_TTL_MS);
  await db.insert(approvalGrants).values({ userId: p.userId, action: "passkeys", createdAt: now, expiresAt });
  return { ok: true, expiresAt };
}

const usableGrant = (userId: string, now: Date) =>
  and(eq(approvalGrants.userId, userId), eq(approvalGrants.action, "passkeys"), isNull(approvalGrants.consumedAt), gt(approvalGrants.expiresAt, now));

/** Whether the user holds an unused passkey grant that hasn't expired. */
export async function hasGrant(db: Database, userId: string, now: Date = new Date()): Promise<boolean> {
  const [row] = await db.select({ id: approvalGrants.id }).from(approvalGrants).where(usableGrant(userId, now)).limit(1);
  return Boolean(row);
}

/** Uses up the user's newest unused passkey grant. False when there's none, or another request took it first. */
export async function consumeGrant(db: Database, userId: string, now: Date = new Date()): Promise<boolean> {
  const newest = db
    .select({ id: approvalGrants.id })
    .from(approvalGrants)
    .where(usableGrant(userId, now))
    .orderBy(desc(approvalGrants.createdAt))
    .limit(1);
  // The outer condition is checked again once the row is locked, so two requests can't both use one grant.
  const [used] = await db
    .update(approvalGrants)
    .set({ consumedAt: now })
    .where(and(inArray(approvalGrants.id, newest), usableGrant(userId, now)))
    .returning({ id: approvalGrants.id });
  return Boolean(used);
}
