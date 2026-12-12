import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { cancelVerificationIntent } from "@/lib/verification-intents";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ intentId: string }> },
) {
  return guarded("verify/intents:cancel", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`verify-intent-cancel:${user.id}`, 30);
    if (limited) return limited;
    const { intentId } = await params;
    const result = await cancelVerificationIntent(db(), { intentId, userId: user.id });
    if (!result.ok) {
      if (result.reason === "not_found") return apiError(404, "NOT_FOUND", "Verification intent not found.");
      return apiError(409, "INTENT_NOT_PENDING", "Verification intent is no longer pending.");
    }
    return Response.json({ status: "cancelled", intentId });
  });
}
