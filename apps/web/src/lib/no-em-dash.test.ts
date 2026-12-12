import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Copy typography guard: em dashes (U+2014) and en dashes (U+2013) never appear in source -
 * copy, error messages, emails, bot text, comments - only the plain ASCII hyphen (-). This test
 * is the enforcement; the characters below are written as escapes so the guard doesn't flag itself.
 */
const emDash = String.fromCharCode(0x2014);
const enDash = String.fromCharCode(0x2013);
const patterns: [string, RegExp][] = [
  ["em dash (U+2014)", new RegExp(emDash)],
  ["en dash (U+2013)", new RegExp(enDash)],
  ["&mdash;/&ndash; entity", /&mdash;|&ndash;|&#8212;|&#8211;/],
  ["escaped \u2014/\u2013 literal", /\u2014|\u2013/i],
];

const SRC_ROOT = join(__dirname, "..");
const SCAN_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".css", ".html"]);
const SELF = "no-em-dash.test.ts";

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) yield* walk(full);
    else if (SCAN_EXTENSIONS.has(full.slice(full.lastIndexOf(".")))) yield full;
  }
}

describe("no em/en dashes anywhere in source", () => {
  it("src is free of U+2014/U+2013 and their entity/escape forms", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC_ROOT)) {
      if (file.endsWith(SELF)) continue;
      const text = readFileSync(file, "utf8");
      for (const [label, pattern] of patterns) {
        if (pattern.test(text)) {
          offenders.push(`${relative(SRC_ROOT, file)} (${label})`);
        }
      }
    }
    expect(offenders, `em/en dashes found - use the plain ASCII hyphen (-) instead:\n${offenders.join("\n")}`).toEqual([]);
  });
});
