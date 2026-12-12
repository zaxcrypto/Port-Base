import { NextResponse } from "next/server";
import { resetMockClaimed, mockMode } from "@/lib/api/mocks";
import { apiError } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const ipLimited = await limitRequest(`claim-reset-ip:${clientIp(request.headers)}`, 30);
  if (ipLimited) return ipLimited;
  if (process.env.NODE_ENV === "production") return apiError(404, "NOT_FOUND", "Not found");
  if (mockMode()) {
    resetMockClaimed();
    return NextResponse.json({ ok: true, message: "Mock fixtures reset" });
  }
  return apiError(404, "NOT_FOUND", "Not available outside mock mode");
}
