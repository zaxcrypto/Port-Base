import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Custody-copy regression pin.
 *
 * Fazer's wallets are Coinbase CDP smart accounts on mainnet and Circle developer-controlled
 * wallets on testnet: keys live inside provider infrastructure and signing is coordinated by
 * the backend. Describing the product with the banned custody terms below is factually wrong
 * and legally dangerous, so copy-bearing surfaces must never reintroduce them.
 */

// Written indirectly so this test does not match itself when scanning.
const BANNED: RegExp = new RegExp(["self", "non"].map((p) => `${p}-custod`).join("|"), "i");

const WEB_ROOT = join(__dirname, "..");
const REPO_ROOT = join(WEB_ROOT, "..", "..", "..");

/** Directories whose user-facing copy and docs must stay free of the banned custody framing. */
const SCAN_ROOTS = [
  join(WEB_ROOT, "content"),
  join(WEB_ROOT, "app"),
  join(REPO_ROOT, "apps", "extension", "store"),
  join(REPO_ROOT, "docs"),
];

const SCAN_EXTENSIONS = new Set([".ts", ".tsx", ".md"]);

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "out" || entry.startsWith(".")) continue;
      yield* walk(full);
    } else {
      yield full;
    }
  }
}

function collectCopyFiles(): string[] {
  const files: string[] = [];
  for (const root of SCAN_ROOTS) {
    for (const file of walk(root)) {
      const ext = file.slice(file.lastIndexOf("."));
      if (!SCAN_EXTENSIONS.has(ext)) continue;
      if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
      files.push(file);
    }
  }
  return files;
}

describe("custody copy regression pin", () => {
  it("scans a meaningful set of copy-bearing files", () => {
    expect(collectCopyFiles().length).toBeGreaterThan(50);
  });

  it("no web or extension copy uses the banned custody terms", () => {
    const offenders: string[] = [];
    for (const file of collectCopyFiles()) {
      const text = readFileSync(file, "utf-8");
      if (BANNED.test(text)) offenders.push(relative(REPO_ROOT, file));
    }
    expect(offenders, `banned custody terms reintroduced in: ${offenders.join(", ")}`).toEqual([]);
  });

  it("the security legal document states the real key-management facts", () => {
    const security = readFileSync(join(WEB_ROOT, "content", "legal", "security.ts"), "utf-8").toLowerCase();
    for (const fact of ["coinbase cdp", "circle", "infrastructure provider", "never", "seed phrase"]) {
      expect(security, `security.ts must state "${fact}"`).toContain(fact);
    }
  });
});
