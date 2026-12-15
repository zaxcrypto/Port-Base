import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LegalLayout } from "@/components/legal/legal-layout";
import {
  LEGAL_DRAFT_NOTICE,
  LEGAL_LAST_UPDATED,
  LEGAL_NAV,
  LEGAL_PARTY,
  type LegalDoc,
} from "./meta";
import { termsDoc } from "./terms";
import { privacyDoc } from "./privacy";
import { acceptableUseDoc } from "./acceptable-use";
import { riskDisclosureDoc } from "./risk-disclosure";
import { securityDoc } from "./security";

const SRC = join(__dirname, "..", "..");
const DOCS: LegalDoc[] = [termsDoc, privacyDoc, acceptableUseDoc, riskDisclosureDoc, securityDoc];

function read(path: string): string {
  return readFileSync(path, "utf8");
}

/** Walks a directory and returns every source file (no node_modules). */
function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === ".next") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.(ts|tsx|json|md|html|mjs)$/.test(entry)) yield full;
  }
}

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;

describe("legal suite structure", () => {
  it("every legal route exports a page and metadata, and the doc renders", () => {
    for (const doc of DOCS) {
      const page = read(join(SRC, "app", doc.slug, "page.tsx"));
      expect(page, `${doc.slug}/page.tsx must export metadata`).toContain("export const metadata");
      expect(page).toContain("export default function");
      expect(page).toContain("LegalLayout");

      const html = renderToStaticMarkup(createElement(LegalLayout, { doc }));
      expect(html).toContain(doc.title.replace(/&/g, "&amp;"));
      expect(html).toContain(`Last updated: ${LEGAL_LAST_UPDATED}`);
      // Draft notice + primary contact render on every page.
      expect(html).toContain(LEGAL_DRAFT_NOTICE);
      expect(html).toContain(LEGAL_PARTY.contactEmail);
      // Every numbered section anchors into the page, and the TOC lists it.
      for (const section of doc.sections) {
        expect(html).toContain(`id="${section.id}"`);
        expect(html).toContain(`href="#${section.id}"`);
      }
      // Sidebar lists all five policies; only the current one is marked.
      for (const entry of LEGAL_NAV) {
        expect(html).toContain(`href="${entry.href}"`);
      }
      const currentCount = (html.match(/aria-current="page"/g) ?? []).length;
      // Mobile menu + desktop nav both render the nav -> exactly two active markers.
      expect(currentCount).toBe(2);
      // Editorial rule: no svg, no img, no emoji in rendered legal pages (wordmark is an inline component).
      expect(html).not.toMatch(/<img/);
      expect(html).not.toMatch(EMOJI);
    }
  });

  it("renders no svg inside legal articles", () => {
    for (const doc of DOCS) {
      const html = renderToStaticMarkup(createElement(LegalLayout, { doc }));
      // The only svg allowed anywhere is the Fazer wordmark in the header.
      const svgCount = (html.match(/<svg/g) ?? []).length;
      expect(svgCount, `${doc.slug} renders at most the wordmark svg`).toBeLessThanOrEqual(1);
    }
  });
});

describe("legal content requirements", () => {
  function allText(doc: LegalDoc): string {
    const parts: string[] = [doc.title, doc.description, ...doc.summary];
    for (const s of doc.sections) {
      parts.push(s.heading, ...(s.paragraphs ?? []), ...(s.list ?? []));
      for (const sub of s.subsections ?? []) {
        parts.push(sub.heading, ...(sub.paragraphs ?? []), ...(sub.list ?? []));
      }
      for (const row of s.table?.rows ?? []) parts.push(...row);
    }
    return parts.join("\n");
  }

  it("no document contains em/en dashes, curly quotes, or the banned word", () => {
    for (const doc of DOCS) {
      const text = allText(doc);
      expect(text).not.toMatch(/[\u2013\u2014]/);
      expect(text).not.toMatch(/[\u2018\u2019\u201C\u201D]/);
      expect(text.toLowerCase()).not.toContain("escrow");
    }
  });

  it("terms carries the mandatory protective clauses and party facts", () => {
    const text = allText(termsDoc);
    expect(text).toContain("AS IS");
    expect(text).toContain("AS AVAILABLE");
    const lower = text.toLowerCase();
    expect(lower).toContain("coinbase cdp");
    expect(lower).toContain("infrastructure provider");
    for (const phrase of [
      "money transmitter",
      "bank",
      "broker-dealer",
      "custody",
      "adviser",
      "smart-contract",
      "oracle",
      "bridge",
      "passkey",
      "outages",
      "arbitration",
      "class action",
      "jury trial",
      "irreversible",
      // Party facts: India governing law, Chennai seat and courts, A&C Act 1996,
      // 30-day opt-out, early-stage no-entity wording, successor assignment.
      "laws of india",
      "chennai, tamil nadu",
      "arbitration and conciliation act, 1996",
      "30 days",
      "no incorporated entity",
      "successor entity",
      // Liability cap: greater of USD 100 or 12 months of fees.
      "us$100",
      "twelve months",
      "consumer-protection",
    ]) {
      expect(lower, `terms must mention "${phrase}"`).toContain(phrase);
    }
  });

  it("privacy covers the extension, the never-collected list, retention, rights and contact", () => {
    const text = allText(privacyDoc).toLowerCase();
    for (const phrase of [
      "chrome extension",
      "private keys",
      "seed phrases",
      "browsing history",
      "does not sell",
      "retention",
      "your rights",
      "hello@fazer.pro",
      "public blockchain",
      // Retention facts: 90-day operational/security logs, no key material ever held.
      "90 days",
      "unencrypted passkey credentials are never collected",
      "cannot be deleted",
      // Verified sub-processors.
      "vercel",
      "supabase",
      "upstash",
      "publicnode",
      "coinbase developer platform",
      "circle",
      "li.fi",
      "odos",
      "morpho",
      "resend",
      "web-push",
      "telegram",
      "discord",
    ]) {
      expect(text, `privacy must mention "${phrase}"`).toContain(phrase);
    }
  });

  it("the fallback contact appears only where it is genuinely helpful", () => {
    const fallback = "oxzaxcrypto@gmail.com";
    for (const doc of [termsDoc, acceptableUseDoc, riskDisclosureDoc]) {
      expect(allText(doc), `${doc.slug} must not scatter the fallback email`).not.toContain(fallback);
    }
    expect(allText(privacyDoc)).toContain(fallback);
    expect(allText(securityDoc)).toContain(fallback);
  });

  it("acceptable-use covers illegal finance and the enforcement boundary", () => {
    const text = allText(acceptableUseDoc).toLowerCase();
    for (const phrase of ["ofac", "sanctions", "money laundering", "terrorist financing", "on-chain", "phish"]) {
      expect(text, `aup must mention "${phrase}"`).toContain(phrase);
    }
  });

  it("risk disclosure covers the required risk classes and assumption of risk", () => {
    const text = allText(riskDisclosureDoc).toLowerCase();
    for (const phrase of ["smart contract", "liquidation", "oracle", "irreversible", "assume", "slippage", "stablecoin"]) {
      expect(text, `risk must mention "${phrase}"`).toContain(phrase);
    }
  });

  it("security covers verification, key management and disclosure contact", () => {
    const text = allText(securityDoc).toLowerCase();
    for (const phrase of ["passkey", "6-digit", "coinbase cdp", "infrastructure", "hello@fazer.pro", "vulnerability", "responsible"]) {
      expect(text, `security must mention "${phrase}"`).toContain(phrase);
    }
  });
});

describe("robots and sitemap", () => {
  it("robots.ts allows the public legal routes and blocks private ones", async () => {
    const { default: robots } = await import("@/app/robots");
    const rules = robots();
    const rule = Array.isArray(rules.rules) ? rules.rules[0] : rules.rules;
    const allow = Array.isArray(rule.allow) ? rule.allow : [rule.allow];
    for (const path of ["/", "/terms", "/privacy", "/acceptable-use", "/risk-disclosure", "/security"]) {
      expect(allow).toContain(path);
    }
    const disallow = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow];
    expect(disallow).toContain("/api/");
    expect(disallow).toContain("/panel");
    expect(String(rules.sitemap)).toContain("/sitemap.xml");
  });

  it("sitemap.ts lists the landing page and all five legal routes", async () => {
    const { default: sitemap } = await import("@/app/sitemap");
    const urls = sitemap().map((entry) => entry.url);
    for (const path of ["/terms", "/privacy", "/acceptable-use", "/risk-disclosure", "/security"]) {
      expect(urls.some((url) => url.endsWith(path)), `sitemap must include ${path}`).toBe(true);
    }
    // "/" is the base URL itself.
    expect(urls.some((url) => url.replace(/https?:\/\/[^/]+/, "") === "")).toBe(true);
  });
});

describe("legal link integrity and gating", () => {
  const LEGAL_PATHS = ["/terms", "/privacy", "/acceptable-use", "/risk-disclosure", "/security"] as const;

  it("every legal path referenced in web or extension source resolves to a page", () => {
    const roots = [SRC, join(SRC, "..", "..", "extension")];
    const referenced = new Set<string>();
    // Matches absolute fazer.pro URLs and root-relative paths to the five legal routes;
    // the negative lookahead excludes API paths like /security/app-lock.
    const pattern = /(?:https:\/\/fazer\.pro)?\/(terms|privacy|acceptable-use|risk-disclosure|security)(?![\w/-])/g;
    for (const root of roots) {
      if (!existsSync(root)) continue;
      for (const file of walk(root)) {
        if (file.endsWith("legal.test.ts")) continue;
        const src = read(file);
        for (const match of src.matchAll(pattern)) {
          referenced.add(`/${match[1]}`);
        }
      }
    }
    for (const clean of referenced) {
      expect(LEGAL_PATHS, `referenced legal path "${clean}" must be one of the five routes`).toContain(clean);
      expect(existsSync(join(SRC, "app", clean.slice(1), "page.tsx")), `${clean} must have a page.tsx`).toBe(true);
    }
    // Sanity: the suite actually found references (sign-in, footer, claim flow...).
    expect(referenced.size).toBeGreaterThanOrEqual(5);
  });

  it("legal paths stay exempt from the session, app-lock and boot gates", () => {
    const session = read(join(SRC, "components", "session.tsx"));
    for (const path of LEGAL_PATHS) {
      expect(session, `session.tsx must exempt ${path}`).toContain(`"${path}"`);
    }
    // The proxy matcher must still cover only /api (webhooks excluded: server-to-server callers
    // carry no Fetch Metadata headers), so legal pages are never gated.
    const proxy = read(join(SRC, "proxy.ts"));
    expect(proxy).toContain('"/api/((?!webhooks/).*)"');
  });
});
