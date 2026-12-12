import { connection } from "next/server";
import { db } from "@/db/client";
import {
  BalanceVerificationUnavailableError,
  checkAccountBalanceForDeletion,
} from "@/lib/account-balance-check";
import { approvalStatus } from "@/lib/approval-password";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

export async function GET() {
  return guarded("account/delete-check", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`account-delete-check:${user.id}`, 20);
    if (limited) return limited;

    try {
      const [result, approval] = await Promise.all([
        checkAccountBalanceForDeletion(user.id),
        approvalStatus(db(), user.id),
      ]);
      return Response.json({ ...result, approvalKind: approval.kind });
    } catch (err) {
      if (err instanceof BalanceVerificationUnavailableError) {
        return apiError(503, "SERVICE_UNAVAILABLE", "Couldn't verify live wallet balances right now. Try again in a moment.");
      }
      throw err;
    }
  });
}
