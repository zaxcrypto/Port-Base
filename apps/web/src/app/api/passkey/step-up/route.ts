import { db } from "@/db/client";
import { stepUpRequest, type StepUpResponse } from "@/lib/api/contract";
import { mockMode } from "@/lib/api/mocks";
import { authEnv } from "@/lib/auth";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireUser } from "@/lib/session";
import { createStepUp, stepUpActionFromRequest, stepUpRp, type StepUpAction } from "@/lib/step-up";
import { limitRequest } from "@/lib/rate-limit";


/**
 * WebAuthn options for approving one payment, settings change, new password or change of passkeys with a
 * passkey. Body: `stepUpRequest`. Response: `stepUpResponse`; 409 PASSKEY_NOT_REGISTERED if the user has none.
 */
async function handlePost(request: Request) {
  const mocked = mockMode();
  const user = mocked ? null : await requireUser();
  if (user instanceof Response) return user;
  const [limited, raw] = await Promise.all([
    user ? limitRequest(`step-up:${user.id}`, 30) : Promise.resolve(null),
    request.json().catch(() => null),
  ]);
  if (limited) return limited;

  const parsed = stepUpRequest.safeParse(raw);
  if (!parsed.success) return badRequest(parsed.error);
  if (mocked || !user) {
    return Response.json({ options: { challenge: "mock-challenge", rpId: "localhost", userVerification: "required" } } satisfies StepUpResponse);
  }

  const mode = networkModeFromRequest(request);
  let action: StepUpAction;
  try {
    action = stepUpActionFromRequest(parsed.data, mode);
  } catch {
    return apiError(400, "BAD_REQUEST", "Amount has more decimal places than the asset supports.");
  }
  const started = await createStepUp(db(), { userId: user.id, action, rp: stepUpRp(authEnv().BETTER_AUTH_URL) });
  if (!started.ok) return apiError(409, "PASSKEY_NOT_REGISTERED", "You haven't added a passkey yet");
  return Response.json({ options: { ...started.options } } satisfies StepUpResponse);
}

export async function POST(request: Request) {
  return guarded("step-up", () => handlePost(request));
}
