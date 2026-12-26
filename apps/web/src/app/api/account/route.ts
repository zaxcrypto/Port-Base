import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import {
  bridgeTransfers,
  chainWallets,
  cryptoTransfers,
  deletedWalletRecords,
  fazerTransfers,
  gatewayDeposits,
  gatewayMints,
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
import { checkPassword, getActiveOutboundCooldown } from "@/lib/approval-password";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { authEnv } from "@/lib/auth";
import { dissociateDeletedUserCircleWallets } from "@/lib/circle";
import { renderFazerEmailLayout } from "@/lib/email-templates";
import { apiError, badRequest, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { sendLockKey } from "@/lib/payments";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { stepUpRp, verifyStepUp } from "@/lib/step-up";
import { sendFazerEmail } from "@/lib/transactional-emails";

const bodySchema = z
  .object({
    confirmation: z.literal("Delete My Account"),
    password: z.string().min(1).optional(),
    pin: z.string().regex(/^\d{6}$/).optional(),
    passkeyAssertion: z.string().min(1).optional(),
  })
  .refine((d) => Boolean(d.pin || d.password || d.passkeyAssertion), {
    message: "Passkey, PIN, or password is required",
  });

export async function DELETE(request: Request) {
  return guarded("account/delete", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`account-delete:${user.id}`, 10);
    if (limited) return limited;

    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const cooldownUntil = await getActiveOutboundCooldown(db(), user.id);
    if (cooldownUntil) {
      return apiError(
        403,
        "OUTBOUND_COOLDOWN",
        `Account deletion is paused during the 24-hour security cooldown (until ${cooldownUntil.toISOString()}).`,
      );
    }

    const raw = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    if (parsed.data.passkeyAssertion) {
      const verified = await verifyStepUp(db(), {
        userId: user.id,
        action: { type: "password" },
        assertion: parsed.data.passkeyAssertion,
        rp: stepUpRp(authEnv().BETTER_AUTH_URL),
      });
      if (!verified.ok) {
        return apiError(403, "UNAUTHORIZED", "Passkey verification failed. Please try again.");
      }
    } else {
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
        return "Cannot delete account while payments are pending or held";
      }

      const [[inFlightBridge], [inFlightGatewayDep], [inFlightGatewayMint], [pendingFazer], [pendingCrypto]] =
        await Promise.all([
          tx
            .select({ id: bridgeTransfers.id })
            .from(bridgeTransfers)
            .where(and(eq(bridgeTransfers.userId, user.id), eq(bridgeTransfers.status, "burned")))
            .limit(1),
          tx
            .select({ id: gatewayDeposits.id })
            .from(gatewayDeposits)
            .where(
              and(
                eq(gatewayDeposits.userId, user.id),
                inArray(gatewayDeposits.status, ["submitted", "indexing"]),
              ),
            )
            .limit(1),
          tx
            .select({ id: gatewayMints.id })
            .from(gatewayMints)
            .where(
              and(
                eq(gatewayMints.userId, user.id),
                inArray(gatewayMints.status, ["signed", "attested", "minting"]),
              ),
            )
            .limit(1),
          tx
            .select({ id: fazerTransfers.id })
            .from(fazerTransfers)
            .where(
              and(
                or(eq(fazerTransfers.senderUserId, user.id), eq(fazerTransfers.recipientUserId, user.id)),
                eq(fazerTransfers.status, "pending"),
              ),
            )
            .limit(1),
          tx
            .select({ id: cryptoTransfers.id })
            .from(cryptoTransfers)
            .where(and(eq(cryptoTransfers.userId, user.id), eq(cryptoTransfers.status, "pending")))
            .limit(1),
        ]);

      if (inFlightBridge || inFlightGatewayDep || inFlightGatewayMint || pendingFazer || pendingCrypto) {
        return "Cannot delete account while bridges, gateway transfers, or pending sends are in progress";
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
      // F-02: keep an immutable record of every deleted wallet AND chain wallet (including Solana
      // and Circle/CDP wallet IDs) so stranded on-chain funds can always be attributed & recovered.
      const [deletedWallets, deletedChainWallets] = await Promise.all([
        tx
          .select({
            userId: wallets.userId,
            networkMode: wallets.networkMode,
            blockchain: wallets.blockchain,
            circleWalletId: wallets.circleWalletId,
            address: wallets.address,
          })
          .from(wallets)
          .where(eq(wallets.userId, user.id)),
        tx
          .select({
            userId: chainWallets.userId,
            networkMode: chainWallets.networkMode,
            chain: chainWallets.chain,
            circleWalletId: chainWallets.circleWalletId,
            address: chainWallets.address,
          })
          .from(chainWallets)
          .where(eq(chainWallets.userId, user.id)),
      ]);
      const archiveRows = [
        ...deletedWallets.map((w) => ({
          userId: w.userId,
          networkMode: w.networkMode,
          provider: `${w.blockchain}:${w.circleWalletId}`,
          address: w.address,
        })),
        ...deletedChainWallets.map((cw) => ({
          userId: cw.userId,
          networkMode: cw.networkMode,
          provider: `chain:${cw.chain}:${cw.circleWalletId}`,
          address: cw.address,
        })),
      ];
      if (archiveRows.length > 0) {
        await tx.insert(deletedWalletRecords).values(archiveRows);
      }
      await tx.delete(wallets).where(eq(wallets.userId, user.id));
      await tx.delete(users).where(eq(users.id, user.id));
      return null;
    });

    if (abortedForActiveEscrow) {
      return apiError(409, "CONFLICT", abortedForActiveEscrow);
    }

    await dissociateDeletedUserCircleWallets(user.id).catch((err) => {
      log.warn("failed to dissociate Circle wallets on account deletion", {
        userId: user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    log.info("user account permanently deleted", { userId: user.id });

    const recipientEmail = user.email?.trim();
    if (recipientEmail && !recipientEmail.includes("placeholder")) {
      const html = renderFazerEmailLayout({
        preheader: "Your Fazer account has been permanently deleted.",
        heading: "Account deleted",
        bodyHtml:
          "<p style=\"margin:0;font-size:14px;line-height:22px;color:#475569;\">Your Fazer account was permanently deleted. If you did not authorize this action, contact Fazer support immediately.</p>",
      });
      void sendFazerEmail({
        to: recipientEmail,
        rendered: {
          subject: "Your Fazer account was deleted",
          html,
          text: "Your Fazer account was permanently deleted. If you did not authorize this action, contact Fazer support immediately.",
        },
      }).catch(() => {});
    }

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
