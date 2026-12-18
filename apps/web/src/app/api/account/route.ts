import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import {
  cryptoTransfers,
  deletedWalletRecords,
  fazerTransfers,
  identities,
  payments,
  users,
  wallets,
  xMentions,
} from "@/db/schema";
import {
  BalanceVerificationUnavailableError,
  checkAccountBalanceForDeletion,
} from "@/lib/account-balance-check";
import { checkPassword } from "@/lib/approval-password";
import { dissociateDeletedUserCircleWallets } from "@/lib/circle";
import { apiError, badRequest, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { sendLockKey } from "@/lib/payments";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const bodySchema = z
  .object({
    confirmation: z.literal("Delete My Account"),
    password: z.string().min(1).optional(),
    pin: z.string().regex(/^\d{6}$/).optional(),
  })
  .refine((d) => Boolean(d.pin || d.password), { message: "PIN or password is required" });

export async function DELETE(request: Request) {
  return guarded("account/delete", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`account-delete:${user.id}`, 10);
    if (limited) return limited;

    const raw = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    // Strictly verify Payment PIN or legacy password (uses scrypt + 5-guess lockout in approval-password.ts)
    const secret = parsed.data.pin ?? parsed.data.password ?? "";
    const pwResult = await checkPassword(db(), {
      userId: user.id,
      password: secret,
    });

    if (!pwResult.ok) {
      const label = parsed.data.pin ? "Payment PIN" : "password";
      if (pwResult.reason === "password_not_set") {
        return apiError(
          400,
          "BAD_REQUEST",
          "Set a 6-digit Payment PIN in Security Settings before deleting your account.",
        );
      }
      if (pwResult.reason === "password_locked") {
        return apiError(
          429,
          "RATE_LIMITED",
          `Too many wrong ${label} attempts. Try again after ${pwResult.lockedUntil.toLocaleTimeString()}.`,
        );
      }
      return apiError(
        403,
        "UNAUTHORIZED",
        `Incorrect ${label} (${pwResult.attemptsLeft} ${pwResult.attemptsLeft === 1 ? "attempt" : "attempts"} left).`,
      );
    }

    // Safety guard: refuse deletion if user still holds > 1 USDC across chains/Gateway or has active escrow deposits
    let balanceCheck;
    try {
      balanceCheck = await checkAccountBalanceForDeletion(user.id);
    } catch (err) {
      if (err instanceof BalanceVerificationUnavailableError) {
        return apiError(
          503,
          "SERVICE_UNAVAILABLE",
          "Couldn't verify live wallet balances right now. Try again before deleting your account.",
        );
      }
      throw err;
    }

    if (!balanceCheck.canDelete) {
      if (balanceCheck.hasActiveEscrow) {
        return apiError(
          409,
          "CONFLICT",
          "Cannot delete account while payments are pending, held, or settling.",
        );
      }
      if (balanceCheck.hasActiveMorpho) {
        return apiError(
          409,
          "CONFLICT",
          "Cannot delete account while Morpho vault deposits or borrow positions are open. Withdraw and repay them first.",
        );
      }
      if (balanceCheck.hasUnpricedAssets) {
        return apiError(
          409,
          "CONFLICT",
          "Cannot delete account while some held assets cannot be priced. Try again later.",
        );
      }
      return apiError(
        400,
        "BAD_REQUEST",
        `Your wallet still holds ${balanceCheck.totalUsdc.toFixed(2)} USDC. Withdraw your funds until your total balance is ${balanceCheck.maxAllowedUsdc.toFixed(2)} USDC or less before deleting your account.`,
      );
    }

    const abortedForActiveEscrow = await db().transaction(async (tx) => {
      // Serialize with concurrent payment creation so no new pending/held payment can race deletion.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${sendLockKey(user.id)}))`);

      const [activeEscrow] = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            eq(payments.senderUserId, user.id),
            or(
              inArray(payments.status, ["pending", "held"]),
              and(
                eq(payments.status, "claimed"),
                isNotNull(payments.claimChain),
                ne(payments.claimChain, "arc"),
                isNull(payments.claimBridgeTxHash),
              ),
            ),
          ),
        )
        .limit(1);

      if (activeEscrow) {
        return true;
      }

      const sentPayments = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(eq(payments.senderUserId, user.id));
      const sentIds = sentPayments.map((p) => p.id);

      if (sentIds.length > 0) {
        await tx
          .update(xMentions)
          .set({ paymentId: null })
          .where(inArray(xMentions.paymentId, sentIds));
        await tx.delete(payments).where(eq(payments.senderUserId, user.id));
      }

      await tx
        .update(payments)
        .set({ recipientUserId: null })
        .where(eq(payments.recipientUserId, user.id));

      await tx
        .delete(fazerTransfers)
        .where(
          or(
            eq(fazerTransfers.senderUserId, user.id),
            eq(fazerTransfers.recipientUserId, user.id),
          ),
        );

      await tx.delete(cryptoTransfers).where(eq(cryptoTransfers.userId, user.id));

      await tx.delete(identities).where(eq(identities.userId, user.id));
      // F-02: keep an immutable record of every deleted wallet so stranded on-chain funds can
      // be traced back to the (now removed) account if support ever needs to recover them.
      const deletedWallets = await tx
        .select({
          userId: wallets.userId,
          networkMode: wallets.networkMode,
          provider: wallets.blockchain,
          address: wallets.address,
        })
        .from(wallets)
        .where(eq(wallets.userId, user.id));
      if (deletedWallets.length > 0) {
        await tx.insert(deletedWalletRecords).values(deletedWallets);
      }
      await tx.delete(wallets).where(eq(wallets.userId, user.id));
      await tx.delete(users).where(eq(users.id, user.id));
      return false;
    });

    if (abortedForActiveEscrow) {
      return apiError(
        409,
        "CONFLICT",
        "Cannot delete account while payments are pending or held",
      );
    }

    await dissociateDeletedUserCircleWallets(user.id).catch((err) => {
      log.warn("failed to dissociate Circle wallets on account deletion", {
        userId: user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    log.info("user account permanently deleted", { userId: user.id });

    const res = Response.json({ deleted: true });
    res.headers.append(
      "Set-Cookie",
      "better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=None; Secure",
    );
    res.headers.append(
      "Set-Cookie",
      "__Secure-better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=None; Secure",
    );
    return res;
  });
}
