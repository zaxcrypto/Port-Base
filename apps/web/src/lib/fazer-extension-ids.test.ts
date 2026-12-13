import { afterEach, describe, expect, it } from "vitest";
import {
  isPinnedExtensionOrigin,
  pinnedExtensionIds,
  resolvePinnedExtensionIds,
} from "./fazer-extension-ids";
import { isOnAnotherSite } from "./on-another-site";

const PROD_ID = "abcdefghijklmnopabcdefghijklmnop";
const DEV_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FOREIGN_ID = "pppponmlkjihgfedpppponmlkjihgfed";
const PROD = `chrome-extension://${PROD_ID}`;
const FOREIGN = `chrome-extension://${FOREIGN_ID}`;
const OWN = "https://fazer.example";

const ORIGINAL_ENV = { ...process.env };

function installEnv(vars: Record<string, string | undefined>): void {
  for (const key of ["FAZER_EXTENSION_IDS", "FAZER_EXTENSION_IDS_DEV", "ALLOWED_EXTENSION_IDS", "NODE_ENV"]) {
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
}

afterEach(() => {
  for (const key of ["FAZER_EXTENSION_IDS", "FAZER_EXTENSION_IDS_DEV", "ALLOWED_EXTENSION_IDS", "NODE_ENV"]) {
    if (ORIGINAL_ENV[key] === undefined) delete process.env[key];
    else process.env[key] = ORIGINAL_ENV[key];
  }
});

describe("resolvePinnedExtensionIds", () => {
  it("parses the production list and drops malformed entries", () => {
    const resolved = resolvePinnedExtensionIds({
      FAZER_EXTENSION_IDS: `${PROD_ID}, not-an-id ,${PROD_ID}`,
      NODE_ENV: "production",
    });
    expect(resolved.ids).toEqual([PROD_ID]);
    expect(resolved.invalid).toEqual(["not-an-id"]);
    expect(resolved.wildcard).toBe(false);
  });

  it("honors the deprecated ALLOWED_EXTENSION_IDS only when the canonical list is empty", () => {
    const fallback = resolvePinnedExtensionIds({ ALLOWED_EXTENSION_IDS: PROD_ID, NODE_ENV: "production" });
    expect(fallback.ids).toEqual([PROD_ID]);
    const canonicalWins = resolvePinnedExtensionIds({
      FAZER_EXTENSION_IDS: DEV_ID,
      ALLOWED_EXTENSION_IDS: PROD_ID,
      NODE_ENV: "production",
    });
    expect(canonicalWins.ids).toEqual([DEV_ID]);
  });

  it("merges dev IDs outside production and ignores them in production", () => {
    const dev = resolvePinnedExtensionIds({
      FAZER_EXTENSION_IDS: PROD_ID,
      FAZER_EXTENSION_IDS_DEV: DEV_ID,
      NODE_ENV: "development",
    });
    expect(dev.ids.sort()).toEqual([DEV_ID, PROD_ID].sort());
    const prod = resolvePinnedExtensionIds({
      FAZER_EXTENSION_IDS: PROD_ID,
      FAZER_EXTENSION_IDS_DEV: DEV_ID,
      NODE_ENV: "production",
    });
    expect(prod.ids).toEqual([PROD_ID]);
  });

  it("honors the wildcard only outside production", () => {
    expect(
      resolvePinnedExtensionIds({ FAZER_EXTENSION_IDS_DEV: "*", NODE_ENV: "development" }).wildcard,
    ).toBe(true);
    expect(
      resolvePinnedExtensionIds({ FAZER_EXTENSION_IDS: "*", NODE_ENV: "production" }).wildcard,
    ).toBe(false);
  });
});

describe("isPinnedExtensionOrigin", () => {
  it("trusts only the pinned ID and fails closed when nothing is configured", () => {
    installEnv({ FAZER_EXTENSION_IDS: PROD_ID, NODE_ENV: "production" });
    expect(isPinnedExtensionOrigin(PROD)).toBe(true);
    expect(isPinnedExtensionOrigin(FOREIGN)).toBe(false);
    expect(isPinnedExtensionOrigin("https://evil.example")).toBe(false);
    expect(isPinnedExtensionOrigin(null)).toBe(false);
    expect(isPinnedExtensionOrigin(undefined)).toBe(false);

    installEnv({ NODE_ENV: "production" });
    expect(isPinnedExtensionOrigin(PROD)).toBe(false);
  });

  it("rejects near-miss origins that merely carry the ID as a substring or path", () => {
    installEnv({ FAZER_EXTENSION_IDS: PROD_ID, NODE_ENV: "production" });
    expect(isPinnedExtensionOrigin(`${PROD}/`)).toBe(false); // a trailing slash is not an origin
    expect(isPinnedExtensionOrigin(`${PROD}/panel.html`)).toBe(false);
    expect(isPinnedExtensionOrigin(`chrome-extension://${PROD_ID}x`)).toBe(false);
    expect(isPinnedExtensionOrigin(`chrome-extension://x${PROD_ID}`)).toBe(false);
    expect(isPinnedExtensionOrigin(`chrome-extension://${PROD_ID.toUpperCase()}`)).toBe(false);
  });
});

describe("framing protection against non-pinned extensions", () => {
  it("treats a frame from any non-pinned extension as another site", () => {
    installEnv({ FAZER_EXTENSION_IDS: PROD_ID, NODE_ENV: "production" });
    // The pinned extension alone never counts as another site, same as before pinning existed.
    expect(isOnAnotherSite(true, [PROD], OWN)).toBe(false);
    // A hostile or unrelated extension framing Fazer keeps every money protection engaged.
    expect(isOnAnotherSite(true, [FOREIGN], OWN)).toBe(true);
    expect(isOnAnotherSite(true, [PROD, FOREIGN], OWN)).toBe(true);
    expect(isOnAnotherSite(true, [FOREIGN, PROD], OWN)).toBe(true);
    // And when nothing is pinned at all, even a former-trusted ID no longer softens anything.
    installEnv({ NODE_ENV: "production" });
    expect(isOnAnotherSite(true, [PROD], OWN)).toBe(true);
  });

  it("pinnedExtensionIds reflects the live env without caching", () => {
    installEnv({ FAZER_EXTENSION_IDS: PROD_ID, NODE_ENV: "production" });
    expect(pinnedExtensionIds().ids).toEqual([PROD_ID]);
    installEnv({ FAZER_EXTENSION_IDS: DEV_ID, NODE_ENV: "production" });
    expect(pinnedExtensionIds().ids).toEqual([DEV_ID]);
  });
});
