import { createHmac, createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Receiver } from "@upstash/qstash";

const CURRENT = "sig_current_test_key";
const NEXT = "sig_next_test_key";
const SITE = "https://fazer.example";
const PATH = "/api/jobs/refund-payment";

const b64u = (buf: Buffer | string) => Buffer.from(buf).toString("base64url");

/** Mint a QStash-style HS256 JWT: iss "Upstash", sub = published URL, body = base64url sha256. */
function mintJwt(url: string, body: string, key = CURRENT): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64u(
    JSON.stringify({
      iss: "Upstash",
      sub: url,
      exp: now + 300,
      nbf: now - 5,
      iat: now,
      jti: randomBytes(8).toString("hex"),
      body: createHash("sha256").update(body).digest("base64url"),
    }),
  );
  const sig = createHmac("sha256", key).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

describe("verifyQstashRequest URL binding", () => {
  const receiver = new Receiver({ currentSigningKey: CURRENT, nextSigningKey: NEXT });
  const body = JSON.stringify({ paymentId: "p1", hop: 0 });
  const jobUrl = `${SITE}${PATH}`;

  async function verify(signature: string, requestUrl = jobUrl, b = body) {
    const { verifyQstashRequest } = await import("./qstash");
    return verifyQstashRequest({ signature, body: b, requestUrl, path: PATH, receiver });
  }

  it("accepts a signature minted for this route's URL", async () => {
    expect(await verify(mintJwt(jobUrl, body))).toBe(true);
  });

  it("rejects a signature minted for a different route's URL", async () => {
    const other = mintJwt(`${SITE}/api/jobs/chain-sync`, body);
    expect(await verify(other)).toBe(false);
  });

  it("rejects a tampered body", async () => {
    expect(await verify(mintJwt(jobUrl, body), jobUrl, body + "x")).toBe(false);
  });

  it("accepts the canonical site URL even when the request URL differs", async () => {
    // Signature minted for the configured origin; request arrives at a different host spelling.
    const old = {
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
      GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
      RESEND_API_KEY: process.env.RESEND_API_KEY,
    };
    process.env.BETTER_AUTH_SECRET = "x".repeat(40);
    process.env.BETTER_AUTH_URL = SITE;
    process.env.GOOGLE_CLIENT_ID = "gid";
    process.env.GOOGLE_CLIENT_SECRET = "gsec";
    try {
      expect(await verify(mintJwt(jobUrl, body), `https://internal.example${PATH}`)).toBe(true);
    } finally {
      for (const [k, v] of Object.entries(old)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("rejects a signature under an unknown key and a null signature", async () => {
    expect(await verify(mintJwt(jobUrl, body, "wrong_key"))).toBe(false);
    const { verifyQstashRequest } = await import("./qstash");
    expect(await verifyQstashRequest({ signature: null, body, requestUrl: jobUrl, path: PATH, receiver })).toBe(false);
  });
});
