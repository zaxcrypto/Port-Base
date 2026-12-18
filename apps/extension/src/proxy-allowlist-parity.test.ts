import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const extSrc = readFileSync(new URL("./sync-store.ts", import.meta.url), "utf8");
const webSrc = readFileSync(new URL("../../web/src/lib/extension-proxy-allowlist.ts", import.meta.url), "utf8");

/**
 * The web page's in-frame bridge and the extension worker's proxy must admit the exact same
 * route set: a route allowlisted on one side but not the other either dead-ends a legitimate
 * embedded call or opens an unguarded mutation path. Compare the literal block contents.
 */
function section(src: string, name: string): string {
  const start = src.indexOf(`const ${name} = `);
  assert.notEqual(start, -1, `${name} missing`);
  const end = src.indexOf(";", start);
  // Comments may describe the same rule in different words; the route matrix must match exactly.
  return src
    .slice(start, end)
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

const SECTIONS = [
  "ALLOWED_PROXY_GET_EXACT",
  "ALLOWED_PROXY_GET_PATTERNS",
  "ALLOWED_PROXY_PUT_EXACT",
  "ALLOWED_PROXY_POST_EXACT",
  "ALLOWED_PROXY_POST_PATTERNS",
  "ALLOWED_PROXY_DELETE_EXACT",
];

test("extension worker proxy allowlist is byte-identical to the web bridge allowlist", () => {
  for (const name of SECTIONS) {
    assert.equal(section(extSrc, name), section(webSrc, name), `${name} drifted between sync-store.ts and extension-proxy-allowlist.ts`);
  }
});

test("POST /api/wallet/refresh is allowlisted on both sides", () => {
  for (const src of [extSrc, webSrc]) {
    assert.ok(section(src, "ALLOWED_PROXY_POST_EXACT").includes('"/api/wallet/refresh"'));
  }
});
