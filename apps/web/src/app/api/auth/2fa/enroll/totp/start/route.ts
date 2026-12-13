import { connection } from "next/server";
import { renderSVG } from "uqr";
import { db } from "@/db/client";
import { isPinResetEnrollmentRestricted } from "@/lib/approval-password";
import { apiError, guarded } from "@/lib/http";
import { buildTotpUri, generateTotpSecret, isTwoFactorEnabled, savePendingTotpSecret } from "@/lib/mfa";
import { getOwnProfile } from "@/lib/profiles";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

/**
 * POST /api/auth/2fa/enroll/totp/start
 * Generates a fresh RFC 6238 TOTP secret, encrypts it at rest with AES-256-GCM, and returns
 * the otpauth URI, manual key, and scannable SVG QR code.
 */
export async function POST() {
  return guarded("auth/2fa/enroll/totp/start", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`mfa-enroll:${user.id}`, 10, 15 * 60 * 1000);
    if (limited) return limited;

    if (await isTwoFactorEnabled(db(), user.id)) {
      return apiError(409, "CONFLICT", "Two-factor authentication is already enabled.");
    }

    if (await isPinResetEnrollmentRestricted(db(), user.id)) {
      return apiError(
        403,
        "FORBIDDEN",
        "Two-factor setup is paused for 24 hours after an email-code PIN reset. This protects your account if someone else requested the reset.",
      );
    }

    const profile = await getOwnProfile(db(), user.id);
    const accountName = profile?.username ? `@${profile.username}` : user.email;
    const secret = generateTotpSecret();
    const otpauthUri = buildTotpUri({ secret, accountName, issuer: "Fazer" });
    await savePendingTotpSecret(db(), user.id, secret);

    const qrSvg = renderSVG(otpauthUri, { ecc: "M", border: 2 });
    return Response.json({ secret, otpauthUri, qrSvg });
  });
}
