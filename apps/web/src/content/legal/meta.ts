/**
 * Shared metadata and the typed content model for the legal & policy suite.
 * Counsel edits the document files in this folder; layout and pages stay untouched.
 */

export const LEGAL_LAST_UPDATED = "December 9, 2026";
export const LEGAL_LAST_UPDATED_ISO = "2026-12-09";

/**
 * Party facts for the legal documents, kept in ONE place. Fazer is an early-stage
 * independent project with no incorporated entity yet: the operator wording, governing
 * law (India) and Chennai arbitration seat are honest early-stage defaults counsel
 * should confirm before formal commercial reliance. No registration or street address
 * is fabricated anywhere.
 */
export const LEGAL_PARTY = {
  name: "Fazer",
  site: "fazer.pro",
  contactEmail: "hello@fazer.pro",
  /** Fallback for time-sensitive security/privacy requests when the primary mailbox is unresponsive. */
  fallbackEmail: "oxzaxcrypto@gmail.com",
  operator: "an early-stage independent project operated by its founder(s) under the name \"Fazer\"",
  governingLaw: "the laws of India, without regard to conflict-of-law rules",
  courts: "the courts at Chennai, Tamil Nadu, India",
  arbitrationSeat: "Chennai, Tamil Nadu, India",
  arbitrationRules: "the Arbitration and Conciliation Act, 1996",
} as const;

/**
 * Plain-text draft notice rendered under "Last updated" on every legal page until
 * counsel sign-off. No icons, no badges - a single sentence.
 */
export const LEGAL_DRAFT_NOTICE =
  "Early-stage draft: these policies are published in good faith for an early-stage product and are subject to review by legal counsel before formal commercial reliance.";

export interface LegalSubsection {
  id: string;
  heading: string;
  paragraphs?: readonly string[];
  list?: readonly string[];
}

export interface LegalTable {
  head: readonly string[];
  rows: readonly (readonly string[])[];
}

export interface LegalSection {
  id: string;
  heading: string;
  paragraphs?: readonly string[];
  list?: readonly string[];
  table?: LegalTable;
  subsections?: readonly LegalSubsection[];
}

export interface LegalDoc {
  /** Route slug, e.g. "terms". */
  slug: string;
  /** Document title, e.g. "Terms of Service". */
  title: string;
  /** One-line description used for metadata. */
  description: string;
  /** Executive summary paragraphs, rendered under a "Summary" label with a left rule. */
  summary: readonly string[];
  sections: readonly LegalSection[];
}

export interface LegalNavEntry {
  href: string;
  label: string;
  group: "POLICIES" | "PRIVACY & SECURITY";
}

export const LEGAL_NAV: readonly LegalNavEntry[] = [
  { href: "/terms", label: "Terms of Service", group: "POLICIES" },
  { href: "/privacy", label: "Privacy Policy", group: "POLICIES" },
  { href: "/acceptable-use", label: "Acceptable Use Policy", group: "POLICIES" },
  { href: "/risk-disclosure", label: "Risk Disclosure", group: "POLICIES" },
  { href: "/security", label: "Security & Non-Custodial Model", group: "PRIVACY & SECURITY" },
] as const;
