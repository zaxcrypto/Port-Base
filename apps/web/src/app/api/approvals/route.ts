import { connection } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/db/client";
import { MOCK, mockMode } from "@/lib/api/mocks";
import { approvalStatus } from "@/lib/approval-password";
import { approvalsBody } from "@/lib/approvals";
import { guarded, mockResponse } from "@/lib/http";
import { requireUser } from "@/lib/session";
import { limitRequest } from "@/lib/rate-limit";

/** What can approve the signed-in user's payments and changes: their password and passkeys. Response: `approvalsResponse`. */
async function handleGet() {
  await connection();
  if (mockMode()) {
    const cookieStore = await cookies();
    const sessionCookie = cookieStore.get("fazer_mock_session")?.value;
    // During setup (setting first password), user has no passkeys or password set yet!
    if (sessionCookie === "setup") {
      return mockResponse({
        status: 200,
        body: { password: { set: false, lockedUntil: null, resetAfter: null }, passkeys: 0 },
      });
    }
    return mockResponse({ status: 200, body: MOCK.approvals });
  }

  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`approvals-read:${user.id}`, 60);
  if (limited) return limited;
  return Response.json(approvalsBody(await approvalStatus(db(), user.id)));
}

export async function GET() {
  return guarded("approvals", () => handleGet());
}
