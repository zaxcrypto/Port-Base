import { connection } from "next/server";
import { db } from "@/db/client";
import { authEnv } from "@/lib/auth";
import { apiError, guarded } from "@/lib/http";
import { createMfaPasskeyChallenge } from "@/lib/mfa-passkey";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";
import { getVerificationIntentForOwner, verificationIntentActionScope } from "@/lib/verification-intents";

export async function POST(request: Request, { params }: { params: Promise<{ intentId: string }> }) {
  return guarded("verify/intents:passkey", async () => {
    await connection();
    const [user, { intentId }] = await Promise.all([requireUser(), params]);
    if (user instanceof Response) return user;
    const database = db();
    const [limited, result] = await Promise.all([
      limitRequest(`verify-intent-options:${user.id}`, 20),
      getVerificationIntentForOwner(database, { intentId, userId: user.id }),
    ]);
    if (limited) return limited;
    if (!result) return apiError(404, "NOT_FOUND", "Verification intent not found.");
    if (result.intent.status !== "pending") return apiError(409, "INTENT_NOT_PENDING", "Verification intent is no longer pending.");
    if (result.intent.networkMode !== networkModeFromRequest(request)) {
      return apiError(409, "NETWORK_MODE_MISMATCH", "Payment belongs to a different network mode");
    }
    const challenge = await createMfaPasskeyChallenge(database, {
      userId: user.id, mode: "step-up", actionScope: verificationIntentActionScope(result.intent),
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });
    if (!challenge.ok) return apiError(409, "NO_PASSKEY", "Use your Payment PIN instead.");
    return Response.json({ options: challenge.options }, { headers: { "Cache-Control": "private, no-store" } });
  });
}
