import { generateKeyPairSync, randomBytes } from "node:crypto";
import type { Frame, Page, Route } from "@playwright/test";

/**
 * Fakes for the routes the API fixtures don't cover. Everything else answers from src/lib/api/mocks.ts,
 * where /api/me is signed in as "Test User", the wallet holds 125.5 USDC, jack is on Fazer, handles that
 * start with "nobody" don't exist, and everyone else, newuser included, isn't on Fazer yet.
 */

export const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

export const apiError = (route: Route, status: number, code: string, message: string) =>
  json(route, status, { error: { code, message } });

/**
 * Chrome's virtual authenticator, holding one passkey for localhost, so the real WebAuthn step runs in
 * the test with no prompt. The mock step-up challenge asks for any passkey on this site. `target` is the
 * page, or the frame the site is in when another page frames it.
 */
export async function addPasskey(target: Page | Frame) {
  const page = "page" in target ? target.page() : target;
  // A frame from another site has a session of its own where the browser runs it in its own process
  // (Chrome); where it runs in the page's process (Playwright's headless Chromium), the page's session covers it.
  const cdp = await page
    .context()
    .newCDPSession(target)
    .catch(() => page.context().newCDPSession(page));
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  await cdp.send("WebAuthn.addCredential", {
    authenticatorId,
    credential: {
      credentialId: randomBytes(16).toString("base64"),
      isResidentCredential: true,
      rpId: "localhost",
      privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
      userHandle: randomBytes(16).toString("base64"),
      signCount: 0,
    },
  });
}

/** A visitor with no session. */
export async function signedOut(page: Page) {
  await page.route("**/api/me", (route) => apiError(route, 401, "UNAUTHORIZED", "Sign in to continue"));
}

/** A visitor signed into the mock Fazer wallet with setup finished. */
export async function signedIn(page: Page) {
  await page.context().addCookies([
    { name: "fazer_mock_session", value: "ready", domain: "localhost", path: "/" },
  ]);
}

/** A 1 × 1 PNG. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

/**
 * Gives an X handle a profile picture, served like X's image server serves them: refused to any request
 * that names another site as its referrer.
 */
export async function xPicture(page: Page, handle: string) {
  const picture = `https://pbs.twimg.com/profile_images/1/${handle}_400x400.png`;
  await page.route(picture, async (route) => {
    const { referer } = await route.request().allHeaders();
    await route.fulfill(referer ? { status: 403, contentType: "text/html", body: "Forbidden" } : { contentType: "image/png", body: PIXEL });
  });
  await page.route(
    (url) => url.pathname === "/api/resolve/x" && url.searchParams.get("handle") === handle,
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), avatarUrl: picture } });
    },
  );
  return picture;
}

/** The claim link everyone shares: 43 base64url characters. */
export const TOKEN = "ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkj";
export const PAYMENT_ID = "8c3e4b8e-1d2f-4a6b-9c7d-0e1f2a3b4c5d";

const held = { id: PAYMENT_ID, amount: "25", fee: "0.2", receive: "24.8", createdAt: "2026-10-09T10:00:00.000Z", expiresAt: "2026-11-08T10:00:00.000Z" };

/**
 * The claim API. `x` is the X account this browser proved (null before signing in), or `farcaster` the
 * Farcaster one; `linkTo` is the platform the claim link's payment went to (X, to @newuser, unless it says
 * Farcaster, to @alice, GitHub, to @octocat, Discord, to @nelly, or Telegram, to @alice). `status` is what the link reports, and flips
 * to "claimed" a moment after a claim is posted.
 * `refuse` makes posting a claim fail with that error instead. Returns what was posted.
 */
export async function fakeClaims(
  page: Page,
  opts: {
    x?: string | null;
    farcaster?: string | null;
    linkTo?: "x" | "farcaster" | "github" | "discord" | "telegram";
    payments?: "held" | "none";
    link?: "held" | "missing";
    refuse?: { status: number; code: string; message: string };
  },
) {
  const posted: unknown[] = [];
  let status = "held";
  const x = opts.x === undefined ? null : opts.x;
  const account = opts.farcaster
    ? { platform: "farcaster", accountId: "3", username: opts.farcaster }
    : x
      ? { platform: "x", accountId: "1712345678901234567", username: x }
      : null;
  const linkTo = opts.linkTo ?? "x";

  await page.route(`**/api/claim/link/**`, (route) => {
    if (opts.link === "missing") return apiError(route, 404, "NOT_FOUND", "This claim link isn't valid");
    return json(route, 200, {
      payment: {
        id: PAYMENT_ID,
        platform: linkTo,
        handle: { x: "newuser", farcaster: "alice", github: "octocat", discord: "nelly", telegram: "alice" }[linkTo],
        amount: "25",
        fee: "0.2",
        receive: "24.8",
        status,
        expiresAt: held.expiresAt,
      },
    });
  });

  await page.route(/\/api\/claim(\?.*)?$/, async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { paymentId: string; destination?: string };
      posted.push(body);
      if (opts.refuse) return apiError(route, opts.refuse.status, opts.refuse.code, opts.refuse.message);
      setTimeout(() => (status = "claimed"), 1_500);
      return json(route, 200, {
        paymentId: body.paymentId,
        to: body.destination ?? "0x1111111111111111111111111111111111111111",
        deadline: "2026-10-10T10:15:00.000Z",
      });
    }
    return json(route, 200, {
      account,
      payments: account && opts.payments !== "none" ? [held] : [],
    });
  });

  return posted;
}

export const SECOND_ID = "9d4f5c9f-2e3a-4b7c-8d8e-1f2a3b4c5d6e";

const alsoHeld = { id: SECOND_ID, amount: "5", fee: "0.04", receive: "4.96", createdAt: "2026-10-11T16:30:00.000Z", expiresAt: "2026-11-10T16:30:00.000Z" };

/**
 * The linked claim API (`/api/claim/linked`): the signed-in user's linked X account, @testuser, with two
 * payments waiting for it, 24.80 and 4.96 USDC (none if `payments` is "none"), and nothing else linked.
 * `refuse` makes claiming fail with that error instead. Returns what was posted.
 */
export async function fakeLinkedClaims(
  page: Page,
  opts: {
    payments?: "held" | "none";
    refuse?: { status: number; code: string; message: string };
    /** The last payment to the linked X account that went straight into the wallet. */
    lastDirect?: { receive: string; at: string } | null;
  } = {},
) {
  const posted: unknown[] = [];
  await page.route("**/api/claim/linked", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { platform: string; paymentId: string };
      posted.push(body);
      if (opts.refuse) return apiError(route, opts.refuse.status, opts.refuse.code, opts.refuse.message);
      return json(route, 200, { paymentId: body.paymentId, to: "0x1111111111111111111111111111111111111111", deadline: "2026-10-10T10:15:00.000Z" });
    }
    return json(route, 200, {
      accounts: [
        {
          platform: "x",
          accountId: "1449000000000000000",
          username: "testuser",
          payments: opts.payments === "none" ? [] : [held, alsoHeld],
          lastDirect: opts.lastDirect ?? null,
        },
      ],
    });
  });
  return posted;
}

/** The mock user's password, which approves in mock mode (MOCK_PASSWORD in src/lib/api/mocks.ts). */
export const MOCK_PASSWORD = "correct horse battery";

/**
 * What can approve the mock user's payments (GET /api/approvals): a password and one passkey unless the
 * test says otherwise.
 */
export async function approvals(
  page: Page,
  over: { password?: boolean; passkeys?: number; lockedUntil?: string | null; resetAfter?: string | null } = {},
) {
  await page.route("**/api/approvals", (route) =>
    json(route, 200, {
      password: { set: over.password ?? true, lockedUntil: over.lockedUntil ?? null, resetAfter: over.resetAfter ?? null },
      passkeys: over.passkeys ?? 1,
    }),
  );
}

/**
 * Signed in as the mock user, who hasn't set a password yet (#122), until PUT /api/password saves one:
 * /api/me says so from then on, as the real one would.
 */
export async function withoutPassword(page: Page) {
  let set = false;
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, security: { password: set, resetAfter: null } } });
  });
  // A first password needs no approval when there is no passkey (a fresh sign-in is enough).
  await page.route("**/api/password", async (route) => {
    set = true;
    await json(route, 200, { password: { set: true, lockedUntil: null, resetAfter: null }, passkeys: 0 });
  });
  await approvals(page, { password: false, passkeys: 0 });
}
