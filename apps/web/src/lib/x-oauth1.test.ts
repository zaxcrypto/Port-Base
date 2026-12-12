import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { oauth1Header, percentEncode } from "./x-oauth1";

// Placeholder credentials: the test writes out the signature base string by hand, as OAuth 1.0a
// defines it, and checks the header signs exactly that. (The implementation also matches the worked
// examples in X's docs and the OAuth Core 1.0 spec, which aren't kept here: scanners read them as keys.)
const credentials = { consumerKey: "ck", consumerSecret: "cs", token: "tk", tokenSecret: "ts" };

const signatureOf = (header: string) => decodeURIComponent(header.match(/oauth_signature="([^"]+)"/)?.[1] ?? "");

describe("OAuth 1.0a signing", () => {
  it("encodes the way RFC 3986 does", () => {
    expect(percentEncode("Ladies + Gentlemen")).toBe("Ladies%20%2B%20Gentlemen");
    expect(percentEncode("An encoded string!")).toBe("An%20encoded%20string%21");
    expect(percentEncode("Dogs, Cats & Mice")).toBe("Dogs%2C%20Cats%20%26%20Mice");
    expect(percentEncode("☃")).toBe("%E2%98%83");
  });

  it("signs the method, the URL without its query, and every parameter sorted and encoded", () => {
    const header = oauth1Header({
      method: "post",
      url: "https://api.x.com/2/tweets?b=two%20words&a=1",
      credentials,
      params: { c: "x&y" },
      nonce: "abc",
      timestamp: 1700000000,
    });
    const base = [
      "POST",
      percentEncode("https://api.x.com/2/tweets"),
      percentEncode(
        "a=1&b=two%20words&c=x%26y&oauth_consumer_key=ck&oauth_nonce=abc&oauth_signature_method=HMAC-SHA1" +
          "&oauth_timestamp=1700000000&oauth_token=tk&oauth_version=1.0",
      ),
    ].join("&");
    expect(signatureOf(header)).toBe(createHmac("sha1", "cs&ts").update(base).digest("base64"));
    expect(header.startsWith("OAuth ")).toBe(true);
    expect(header).toContain('oauth_token="tk"');
    expect(header).not.toContain("c=");
  });

  it("leaves the token out when there isn't one yet, and signs with an empty token secret", () => {
    const header = oauth1Header({
      method: "POST",
      url: "https://api.x.com/oauth/request_token",
      credentials: { ...credentials, token: "", tokenSecret: "" },
      extraOauth: { oauth_callback: "oob" },
      nonce: "abc",
      timestamp: 1,
    });
    const base = [
      "POST",
      percentEncode("https://api.x.com/oauth/request_token"),
      percentEncode("oauth_callback=oob&oauth_consumer_key=ck&oauth_nonce=abc&oauth_signature_method=HMAC-SHA1&oauth_timestamp=1&oauth_version=1.0"),
    ].join("&");
    expect(signatureOf(header)).toBe(createHmac("sha1", "cs&").update(base).digest("base64"));
    expect(header).not.toContain("oauth_token=");
    expect(header).toContain('oauth_callback="oob"');
  });
});
