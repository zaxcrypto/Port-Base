import { describe, expect, it, vi } from "vitest";
import { recipientKey } from "./escrow";
import {
  canonicalGoogleEmail,
  googleEmailAccountId,
  googleOAuthProvider,
} from "./google";
import { isPlatformClaimConfigured } from "./platform-services";
import { ACCOUNT_ID, atHandle, handleLabel, isPlatformTemporarilyDisabled } from "./platforms";

describe("google platform", () => {
  it("canonicalizes Gmail dot/plus/googlemail aliases to the same account ID while keeping workspace domains distinct", () => {
    expect(canonicalGoogleEmail("  Alex.Smith+fazer@googlemail.com ")).toBe("alexsmith@gmail.com");
    expect(canonicalGoogleEmail("alexsmith@gmail.com")).toBe("alexsmith@gmail.com");
    expect(googleEmailAccountId("Alex.Smith+fazer@googlemail.com")).toBe(
      googleEmailAccountId("alexsmith@gmail.com"),
    );

    // Custom Google Workspace domains preserve dots in local part.
    expect(canonicalGoogleEmail("alex.smith@fazer.pro")).toBe("alex.smith@fazer.pro");
    expect(googleEmailAccountId("alex.smith@fazer.pro")).not.toBe(
      googleEmailAccountId("alexsmith@fazer.pro"),
    );

    const id = googleEmailAccountId("alex@gmail.com");
    expect(ACCOUNT_ID.test(id)).toBe(true);
    expect(() =>
      recipientKey("google", id, `0x${"33".repeat(32)}`),
    ).not.toThrow();

    expect(canonicalGoogleEmail("not-an-email")).toBeNull();
    expect(canonicalGoogleEmail("@gmail.com")).toBeNull();
    expect(canonicalGoogleEmail("+tag@gmail.com")).toBeNull();
  });

  it("rejects emails with non-printable-ASCII characters so Unicode homoglyphs can't steal a mailbox", () => {
    // U+212A KELVIN SIGN lowercases to ASCII "k".
    expect("K".toLowerCase()).toBe("k");
    expect(canonicalGoogleEmail("KelvinK@gmail.com")).toBeNull();
    // Cyrillic lookalikes (U+0430, U+0399).
    expect(canonicalGoogleEmail("аlexsmith@gmail.com")).toBeNull();
    expect(canonicalGoogleEmail("alexsmith@gmaiΙ.com")).toBeNull();
    // Fullwidth Latin.
    expect(canonicalGoogleEmail("ａlex@gmail.com")).toBeNull();
    // Control / whitespace inside the address.
    expect(canonicalGoogleEmail("alex smith@gmail.com")).toBeNull();
    expect(canonicalGoogleEmail("alex\t@gmail.com")).toBeNull();

    // Plain ASCII still canonicalizes.
    expect(canonicalGoogleEmail("alex.smith+tag@googlemail.com")).toBe("alexsmith@gmail.com");
    expect(canonicalGoogleEmail("Alex@Fazer.Pro")).toBe("alex@fazer.pro");
  });

  it("formats Google email labels without a leading @ and keeps Telegram enabled", () => {
    expect(atHandle("google", "alex@gmail.com")).toBe("alex@gmail.com");
    expect(handleLabel("google", "alex@gmail.com")).toBe("alex@gmail.com on Google");
    expect(isPlatformTemporarilyDisabled("telegram")).toBe(false);
    expect(isPlatformTemporarilyDisabled("google")).toBe(false);
    expect(isPlatformTemporarilyDisabled("x")).toBe(false);
  });

  it("verifies Google OAuth code exchange only when email_verified is true and revokes the token", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(url);
      if (url === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "goog_tok_123" });
      }
      if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
        return Response.json({
          sub: "107691503500061507151",
          email: "Alex.Smith@Gmail.com",
          email_verified: true,
        });
      }
      if (url === "https://oauth2.googleapis.com/revoke") {
        return new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const provider = googleOAuthProvider({
      env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csec" },
      redirectUri: "http://localhost:3000/api/oauth/google/callback",
      fetchImpl: fetchMock,
    });

    const authUrl = new URL(provider.authorizeUrl({ state: "c.state1", challenge: "chal1" }));
    expect(authUrl.origin).toBe("https://accounts.google.com");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("prompt")).toBe("select_account");

    const identity = await provider.exchange({ code: "auth_code", verifier: "verif1" });
    expect(identity).toEqual({
      id: googleEmailAccountId("alexsmith@gmail.com"),
      username: "alex.smith@gmail.com",
      accountCreatedAt: null,
    });
    expect(calls).toContain("https://oauth2.googleapis.com/revoke");
  });

  it("refuses unverified Google emails", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "goog_tok_unverified" });
      }
      if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
        return Response.json({ email: "alex@gmail.com", email_verified: false });
      }
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;

    const provider = googleOAuthProvider({
      env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csec" },
      redirectUri: "http://localhost:3000/api/oauth/google/callback",
      fetchImpl: fetchMock,
    });

    await expect(provider.exchange({ code: "c", verifier: "v" })).rejects.toThrow(/verified email/);
  });

  it("checks claim credential readiness per platform", () => {
    expect(isPlatformClaimConfigured("google", {})).toBe(false);
    expect(
      isPlatformClaimConfigured("google", {
        GOOGLE_CLIENT_ID: "id",
        GOOGLE_CLIENT_SECRET: "secret",
      }),
    ).toBe(true);
    expect(isPlatformClaimConfigured("github", {})).toBe(false);
    expect(
      isPlatformClaimConfigured("github", {
        GITHUB_CLIENT_ID: "id",
        GITHUB_CLIENT_SECRET: "secret",
      }),
    ).toBe(true);
  });
});
