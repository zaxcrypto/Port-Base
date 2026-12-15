import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Dark Mode palette guard (docs/FAZER_DESIGN_SYSTEM.md):
 * Dark surfaces are neutral Obsidian/Charcoal; the accent is Fazer Teal (#33B7DD).
 * Violet/indigo belongs ONLY to the `purple` palette defs (globals.css), the
 * sign-in/setup onboarding pages, the sign-in brand artwork, and palette
 * previews, never to shared buttons, pills, toggles or interactive surfaces.
 */

const SRC = resolve(process.cwd(), "src");

// Scopes that intentionally own the violet aesthetic.
const VIOLET_ALLOWLIST = new Set([
  "src/app/sign-in/brand-panel.tsx", // onboarding artwork
  "src/app/setup/page.tsx", // purple onboarding canvas (data-palette="purple")
  "src/components/beta-access-gate.tsx", // pre-onboarding invite gate, same purple onboarding canvas as /setup
]);

const TAILWIND_VIOLET_CLASSES = /\b(?:bg|text|border|ring|from|to|via|stroke|fill|divide|outline|accent|caret|decoration|placeholder|hover:[a-z-]+|dark:[a-z-]+|focus:[a-z-]+|data-\[[a-z=]*\]:[a-z-]+)-(?:purple|indigo|violet|fuchsia)-\d/;

// Violet/dark-purple surfaces that leaked onto shared interactive elements.
const VIOLET_HEXES = [
  "#181226",
  "#201833",
  "#151120",
  "#1d172c",
  "#1c152a",
  "#251c37",
  "#0f0b18",
  "#120c1e",
  "#2a124a",
  "#150a26",
  "#7c3aed",
  "#8b5cf6",
  "#a855f7",
  "#6366f1",
  "#4f46e5",
];

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== "node_modules") out.push(...tsxFiles(path));
    } else if (entry.endsWith(".tsx") && !entry.endsWith(".test.tsx")) {
      out.push(path);
    }
  }
  return out;
}

const files = tsxFiles(SRC).filter((f) => !VIOLET_ALLOWLIST.has(f.replace(SRC, "src").replace(/\\/g, "/")));

describe("Dark Mode palette, zero violet tints on shared UI", () => {
  it("no purple/indigo/violet/fuchsia Tailwind classes outside the onboarding artwork", () => {
    const offenders = files.filter((f) => TAILWIND_VIOLET_CLASSES.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("no violet surface hexes on interactive components", () => {
    const offenders = files.filter((f) => {
      const src = readFileSync(f, "utf8");
      return VIOLET_HEXES.some((hex) => src.toLowerCase().includes(hex));
    });
    expect(offenders).toEqual([]);
  });

  it("shared dark buttons use the neutral charcoal surface (#12151c / #1a1e27)", () => {
    const pill = "bg-white text-neutral-900 border border-black/10";
    const offenders = files.filter((f) => {
      const src = readFileSync(f, "utf8");
      // A light-glass pill that goes dark must land on the neutral surface, not a violet one.
      return src.includes(pill) && /dark:bg-\[#(?!12151c|0b0c10)/.test(src) && /dark:bg-\[#1[0-9a-f]{2}2[0-9a-f]/i.test(src);
    });
    expect(offenders).toEqual([]);
  });

  it(".dark base tokens stay Fazer Teal + neutral Obsidian", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    const base = css.slice(css.indexOf("\n.dark {"), css.indexOf("/* Color Palettes */"));
    expect(base).toContain("--primary: #33b7dd");
    expect(base).toContain("--ring: #33b7dd");
    expect(base).toContain("--background: #0b0c10");
    expect(base).not.toMatch(/--(primary|ring|brand):\s*#(8b3dff|7c3aed|6366f1|4f46e5|8b5cf6)/i);
  });
});
