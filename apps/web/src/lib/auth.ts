import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { emailOTP } from "better-auth/plugins";
import { z } from "zod";
import { db, type Database } from "@/db/client";
import * as schema from "@/db/schema";
import { consumeGrant, hasGrant } from "./approvals";
import { isPinResetEnrollmentRestricted } from "./approval-password";
import { createSendVerificationOTP, OTP_EXPIRES_IN_S, type DeliverOtp } from "./email-otp";
import { sessionMfaVerificationFlags } from "./mfa";
import { notifySafe } from "./notifications";
import { CLIENT_IP_HEADER } from "./rate-limit";

/**
 * Sign-in with Better Auth: Google, or an email + 6-digit code through the emailOTP plugin
 * (email-otp.ts mails it). Sessions live in Postgres and the browser holds a signed, httpOnly
 * cookie. There is no password sign-in: the password Fazer keeps approves payments, and never
 * signs anyone in (approval-password.ts).
 */

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

const authEnvSchema = z.object({
  // openssl rand -base64 32
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  // The site's public origin; https everywhere except local development.
  BETTER_AUTH_URL: z.url().refine((u) => u.startsWith("https://") || LOCAL.test(u), "BETTER_AUTH_URL must use https"),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  // Resend delivers the email sign-in codes (email-otp.ts). Optional so auth still builds where the
  // mailer isn't configured; the code-sending endpoint then answers 503 instead of lying that a code
  // is on its way (requestGuards).
  RESEND_API_KEY: z.string().min(1).optional(),
  // The From header on the code emails; email-otp.ts defaults to "Fazer <login@fazer.pro>".
  EMAIL_FROM: z.string().min(1).optional(),
});

export type AuthEnv = z.infer<typeof authEnvSchema>;

export function authEnv(env: Record<string, string | undefined> = process.env): AuthEnv {
  return authEnvSchema.parse(env);
}

/**
 * A passkey approves payments as the password does (#122), so adding or removing one needs an approval
 * the user just gave (POST /api/passkey/grant). Starting to register only checks there is one, so a
 * passkey prompt the person cancels can be tried again; finishing uses it up, as removing does.
 */
const PASSKEY_CHANGES: Record<string, "check" | "use"> = {
  "/passkey/generate-register-options": "check",
  "/passkey/verify-registration": "use",
  "/passkey/delete-passkey": "use",
};

/**
 * Before every auth request: the code-sending endpoint fails closed when the mailer isn't
 * configured, Better Auth would still answer success even though the email can't leave
 * (runInBackgroundOrAwait only logs the sender's failure), and passkey changes need an approval.
 */
function requestGuards(database: Database, env: AuthEnv) {
  return createAuthMiddleware(async (ctx) => {
    if (ctx.path === "/email-otp/send-verification-otp" && !env.RESEND_API_KEY) {
      throw new APIError("SERVICE_UNAVAILABLE", { code: "EMAIL_NOT_CONFIGURED", message: "Email sign-in isn't available" });
    }
    const step = PASSKEY_CHANGES[ctx.path];
    // While MFA or 2SV is pending the session is half-authenticated, so every Better Auth endpoint is
    // denied by default - reading account metadata, revoking sessions, editing the profile, unlinking
    // OAuth accounts or pulling access tokens all wait for the second step. Only signing out and the
    // client's own read-only session poll stay reachable; Fazer's verify/status routes are plain
    // Next.js routes outside this handler, so they are unaffected.
    const PENDING_ALLOWED = new Set(["/sign-out", "/get-session"]);
    if (!step && PENDING_ALLOWED.has(ctx.path)) return;
    // Signed out: the route's own session check answers.
    const session = await getSessionFromCtx(ctx);
    if (!session) return;
    const mfaPending = (session.session as { mfaVerified?: boolean }).mfaVerified === false;
    const twoStepPending = (session.session as { twoStepVerified?: boolean }).twoStepVerified === false;
    if ((mfaPending || twoStepPending) && !PENDING_ALLOWED.has(ctx.path)) {
      throw new APIError("FORBIDDEN", {
        code: twoStepPending ? "TWO_STEP_REQUIRED" : "MFA_REQUIRED",
        message: twoStepPending ? "Two-Step Verification is required to continue" : "Two-factor authentication is required to continue",
      });
    }
    if (!step) return;
    const userId = session.user.id;
    // A grant minted just before an email-code PIN reset must not slip a passkey change through
    // inside its 5-minute validity: the restriction is re-checked here, at the credential write.
    if (await isPinResetEnrollmentRestricted(database, userId)) {
      throw new APIError("FORBIDDEN", {
        code: "PIN_RESET_COOLDOWN",
        message: "Passkey changes are paused for 24 hours after an email-code PIN reset.",
      });
    }
    if (!(step === "check" ? await hasGrant(database, userId) : await consumeGrant(database, userId))) {
      throw new APIError("FORBIDDEN", { code: "APPROVAL_REQUIRED", message: "Approve this change with your password or a passkey first" });
    }
  });
}

function passkeyChangeNotify(database: Database) {
  return createAuthMiddleware(async (ctx) => {
    if (ctx.path !== "/passkey/verify-registration" && ctx.path !== "/passkey/delete-passkey") return;
    const returned = ctx.context.returned;
    if (isAPIError(returned) || returned instanceof Error) return;
    if (returned instanceof Response && !returned.ok) return;

    const session = ctx.context.session ?? (await getSessionFromCtx(ctx));
    const userId = session?.user?.id;
    if (!userId) return;

    if (ctx.path === "/passkey/verify-registration") {
      const reg =
        returned && typeof returned === "object" && !(returned instanceof Response)
          ? (returned as { id?: unknown; name?: unknown })
          : null;
      const passkeyId = typeof reg?.id === "string" ? reg.id : `${Date.now()}`;
      const bodyName = (ctx.body as { name?: unknown } | undefined)?.name;
      const rawName = typeof reg?.name === "string" ? reg.name : typeof bodyName === "string" ? bodyName : "";
      const name = rawName.trim();
      await notifySafe(database, {
        userId,
        type: "security",
        title: "Passkey Added",
        body: name
          ? `Passkey "${name}" was added to your Fazer account.`
          : "A new biometric passkey was added to your Fazer account.",
        dedupeKey: `security:passkey-added:${userId}:${passkeyId}`,
      });
    } else {
      const passkeyId =
        typeof (ctx.body as { id?: unknown } | undefined)?.id === "string"
          ? ((ctx.body as { id: string }).id)
          : `${Date.now()}`;
      await notifySafe(database, {
        userId,
        type: "security",
        title: "Passkey Removed",
        body: "A passkey was removed from your Fazer account.",
        dedupeKey: `security:passkey-removed:${userId}:${passkeyId}`,
      });
    }
  });
}

export function createAuth(p: { db: Database; env: AuthEnv; testOnlyEmailSignUp?: boolean; testOnlyDeliverOtp?: DeliverOtp }) {
  return betterAuth({
    hooks: { before: requestGuards(p.db, p.env), after: passkeyChangeNotify(p.db) },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            // Fails closed: a policy read error mints the session with both flags false, never
            // verified - the existing gates then demand verification once they can read again.
            const flags = await sessionMfaVerificationFlags(p.db, session.userId);
            return {
              data: {
                ...session,
                mfaVerified: flags.mfaVerified,
                twoStepVerified: flags.twoStepVerified,
              },
            };
          },
        },
      },
    },
    secret: p.env.BETTER_AUTH_SECRET,
    baseURL: p.env.BETTER_AUTH_URL,
    trustedOrigins: [p.env.BETTER_AUTH_URL],
    database: drizzleAdapter(p.db, { provider: "pg", schema, usePlural: true }),
    socialProviders: {
      google: {
        clientId: p.env.GOOGLE_CLIENT_ID,
        clientSecret: p.env.GOOGLE_CLIENT_SECRET,
        prompt: "select_account",
      },
    },
    // Tests mint real sessions through email sign-up; the deployed site never enables it.
    emailAndPassword: { enabled: p.testOnlyEmailSignUp === true },
    // Better Auth's own limiter for its sign-in endpoints (per instance); the API routes use rate-limit.ts.
    rateLimit: { enabled: true, window: 60, max: 100 },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      freshAge: 60 * 60 * 24,
      additionalFields: {
        // Set only on sessions minted from Telegram Mini App init data (session.ts). Those never count as a
        // fresh sign-in, so they can't set a first password or start a reset (requireSignIn).
        viaTelegram: { type: "boolean", required: false, defaultValue: false, input: false },
        // False on login for users with 2FA enabled until they pass the server-side 2FA gate.
        mfaVerified: { type: "boolean", required: false, defaultValue: true, input: false },
        // False on login for users with Two-Step Verification enabled until they pass the 2SV gate.
        twoStepVerified: { type: "boolean", required: false, defaultValue: true, input: false },
      },
    },
    advanced: {
      // Better Auth skips origin checks when it detects a test environment. Keep them on everywhere, so a
      // misconfigured NODE_ENV can never turn off open-redirect and cross-site request protection.
      disableOriginCheck: false,
      // Count callers by the header Vercel's edge sets (CLIENT_IP_HEADER in rate-limit.ts: x-real-ip, the true
      // client IP, never forwarded from outside). Better Auth's default reads only an X-Forwarded-For with a
      // single address and would put everyone in one bucket, where its sign-in limit of 3 tries in 10 seconds
      // would apply to the whole site.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      useSecureCookies: p.env.BETTER_AUTH_URL.startsWith("https://"),
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      cookies: {
        // The one cookie the wallet the extension draws on X needs: there the site is a frame inside x.com,
        // and only a SameSite=None cookie reaches it. The cookie no longer stops other sites' requests, so
        // proxy.ts refuses them instead (fetch-metadata.ts). Secure is required for SameSite=None, and
        // browsers allow it on http://localhost.
        session_token: { attributes: { sameSite: "none", secure: true } },
      },
    },
    plugins: [
      // Passkeys approve every payment (step-up.ts). Registering one needs a fresh
      // session and an approval (passkeyChangeGuard); approvals always demand user verification.
      passkey({
        rpID: new URL(p.env.BETTER_AUTH_URL).hostname,
        rpName: "Fazer",
        origin: new URL(p.env.BETTER_AUTH_URL).origin,
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      }),
      /**
       * Email + 6-digit code sign-in. An address already on file signs that same user in, one
       * account per email, no duplicates, and a new one creates it. The session it mints is a real
       * sign-in (viaTelegram stays false), so a first password can be set under the usual rules.
       * Codes are hashed at rest, single use, 5 tries, 10 minutes; sends are limited per IP here and
       * per mailbox inside the sender (email-otp.ts), which only ever mails "sign-in" codes.
       */
      emailOTP({
        otpLength: 6,
        expiresIn: OTP_EXPIRES_IN_S,
        allowedAttempts: 5,
        storeOTP: "hashed",
        rateLimit: { window: 60, max: 5 },
        sendVerificationOTP: createSendVerificationOTP({ env: p.env, db: p.db, deliver: p.testOnlyDeliverOtp }),
      }),
      // Must stay last: lets server actions set the session cookie.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

let instance: Auth | undefined;

/** The app's auth instance, created on first use so `next build` needs no secrets. */
export function auth(): Auth {
  instance ??= createAuth({ db: db(), env: authEnv() });
  return instance;
}
