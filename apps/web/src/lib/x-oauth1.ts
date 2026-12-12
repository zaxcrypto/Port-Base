import { createHmac, randomBytes } from "node:crypto";

/**
 * OAuth 1.0a request signing (HMAC-SHA1), for the one thing Fazer does as an X account: the bot's replies
 * (x-bot.ts). OAuth 1.0a tokens don't expire, so the bot needs no refresh token. JSON bodies aren't
 * signed, only the query string and form fields, as OAuth 1.0a defines.
 */

export interface OAuth1Credentials {
  consumerKey: string;
  consumerSecret: string;
  token: string;
  tokenSecret: string;
}

/** RFC 3986 percent-encoding, which OAuth 1.0a signs with: encodeURIComponent leaves !'()* alone. */
export function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * The Authorization header for one request. `params` are form fields that are signed too; the URL's
 * query string is read from `url`. `nonce` and `timestamp` are only passed by tests.
 */
export function oauth1Header(p: {
  method: string;
  url: string;
  credentials: OAuth1Credentials;
  params?: Record<string, string>;
  /** Only for requests that get a token (oauth_callback, oauth_verifier). */
  extraOauth?: Record<string, string>;
  nonce?: string;
  timestamp?: number;
}): string {
  const url = new URL(p.url);
  const oauth: Record<string, string> = {
    oauth_consumer_key: p.credentials.consumerKey,
    oauth_nonce: p.nonce ?? randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(p.timestamp ?? Math.floor(Date.now() / 1000)),
    oauth_version: "1.0",
    ...(p.credentials.token ? { oauth_token: p.credentials.token } : {}),
    ...p.extraOauth,
  };
  const signed: [string, string][] = [...Object.entries(oauth), ...url.searchParams.entries(), ...Object.entries(p.params ?? {})].map(
    ([k, v]) => [percentEncode(k), percentEncode(v)],
  );
  signed.sort(([ak, av], [bk, bv]) => (ak === bk ? (av < bv ? -1 : av > bv ? 1 : 0) : ak < bk ? -1 : 1));
  const base = [
    p.method.toUpperCase(),
    percentEncode(`${url.origin}${url.pathname}`),
    percentEncode(signed.map(([k, v]) => `${k}=${v}`).join("&")),
  ].join("&");
  const key = `${percentEncode(p.credentials.consumerSecret)}&${percentEncode(p.credentials.tokenSecret)}`;
  const signature = createHmac("sha1", key).update(base).digest("base64");
  const header = { ...oauth, oauth_signature: signature };
  return `OAuth ${Object.entries(header)
    .map(([k, v]) => `${percentEncode(k)}="${percentEncode(v)}"`)
    .join(", ")}`;
}
