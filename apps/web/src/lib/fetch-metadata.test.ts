import { describe, expect, it } from "vitest";
import { isCrossSiteRequest } from "./fetch-metadata";

const HOST = "dots.example";
const refused = (method: string, headers: Record<string, string>) => isCrossSiteRequest(method, new Headers(headers), HOST);

describe("isCrossSiteRequest", () => {
  it("answers the site's own pages, including the wallet framed on X", () => {
    // The framed wallet's requests are same-origin: the frame is the Fazer site, wherever it's drawn.
    expect(refused("POST", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", origin: "https://dots.example" })).toBe(false);
    expect(refused("GET", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" })).toBe(false);
  });

  it("answers the person themselves, from the address bar", () => {
    expect(refused("GET", { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })).toBe(false);
  });

  it("refuses another site's form posts and fetches, which would carry the session cookie (CSRF)", () => {
    expect(refused("POST", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })).toBe(true);
    expect(refused("POST", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "empty" })).toBe(true);
    expect(refused("PUT", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" })).toBe(true);
  });

  it("refuses another site reading the API through a script, an image or a fetch", () => {
    expect(refused("GET", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" })).toBe(true);
    expect(refused("GET", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" })).toBe(true);
    expect(refused("GET", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "embed" })).toBe(true);
  });

  it("refuses another subdomain of the same site, too", () => {
    expect(refused("POST", { "sec-fetch-site": "same-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" })).toBe(true);
  });

  it("lets another site send people here, like the redirect back from Google or X sign-in", () => {
    expect(refused("GET", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })).toBe(false);
  });

  it("checks Origin where a browser predates Fetch Metadata", () => {
    expect(refused("POST", { origin: "https://evil.example" })).toBe(true);
    expect(refused("POST", { origin: "null" })).toBe(true);
    expect(refused("POST", { origin: "https://dots.example" })).toBe(false);
    expect(refused("GET", { origin: "https://evil.example" })).toBe(false);
  });

  it("lets through what doesn't come from a browser: Circle's webhooks and the cron job", () => {
    expect(refused("POST", {})).toBe(false);
    expect(refused("POST", { authorization: "Bearer cron" })).toBe(false);
  });
});
