import { LEGAL_PARTY, type LegalDoc } from "./meta";

const P = LEGAL_PARTY;

export const acceptableUseDoc: LegalDoc = {
  slug: "acceptable-use",
  title: "Acceptable Use Policy",
  description: "The conduct rules for Fazer: what you may not do on fazer.pro, the Chrome extension, and Fazer's Telegram, Discord and X integrations.",
  summary: [
    "This policy is part of the Terms of Service. It protects users, the Service and the financial system: no illegal finance, no fraud, no abuse of payments or claims, no attacks on the interface or its infrastructure.",
    "Enforcement limits what our interface does - rate limits, suspensions, withheld claim signatures. Assets already broadcast or held under on-chain contracts remain governed by those contracts' rules.",
  ],
  sections: [
    {
      id: "illegal-finance",
      heading: "Illegal finance and sanctions",
      paragraphs: [
        "You may not use the Service for, or to facilitate, any of the following:",
      ],
      list: [
        "Money laundering, terrorist financing, fraud, tax evasion or any other financial crime.",
        "Evading or violating sanctions, including transactions involving persons or jurisdictions on the U.S. OFAC lists or comparable restricted-party lists, or using the Service from a comprehensively sanctioned jurisdiction.",
        "Moving funds on behalf of, or for the benefit of, persons who could not use the Service themselves.",
        "Structuring transactions to defeat limits, monitoring, reporting or verification.",
      ],
    },
    {
      id: "fraud",
      heading: "Fraud and deception",
      paragraphs: [
        "You may not:",
      ],
      list: [
        "Phish, impersonate Fazer or any person, or spoof handles, profiles or support channels.",
        "Use payment links or social-handle payments to run scams, fake giveaways, advance-fee schemes or confidence tricks.",
        "Send payments designed to deceive the recipient about the sender, amount or purpose.",
        "Misrepresent your identity or affiliation when claiming payments or linking accounts.",
      ],
    },
    {
      id: "payment-abuse",
      heading: "Abuse of payments, claims and refunds",
      paragraphs: [
        "You may not:",
      ],
      list: [
        "Abuse the claim system - for example by claiming payments intended for others, exploiting handle changes, or using hijacked accounts to claim.",
        "Abuse refunds - for example by self-dealing payment flows designed only to farm fee returns or referral mechanics.",
        "Circumvent claim protections such as claim passwords, account-age rules or per-day claim limits.",
        "Interfere with another user's pending payment, claim or refund.",
      ],
    },
    {
      id: "technical-abuse",
      heading: "Attacks and technical abuse",
      paragraphs: [
        "You may not:",
      ],
      list: [
        "Attack, probe, overload or disrupt the Service, its APIs or the smart contracts and protocols it interfaces with, except good-faith security research within the scope described in the Security & Key Management document.",
        "Scrape the Service at scale, or automate interaction with it through unauthorized bots, except integrations we expressly enable.",
        "Circumvent rate limits, verification steps, App Lock, Fetch Metadata/CSRF protections or other security controls.",
        "Reverse engineer, copy or resell the proprietary interface, or remove security controls from the extension.",
        "Introduce malware, or use the Service to distribute it.",
      ],
    },
    {
      id: "content-conduct",
      heading: "Unlawful content and conduct",
      paragraphs: [
        "You may not use the Service for illegal goods, services or content, to violate others' rights, or for harassment. You may not use messaging, payment-memo or profile features for spam, threats or abuse.",
      ],
    },
    {
      id: "enforcement",
      heading: "Enforcement",
      paragraphs: [
        "When we detect or reasonably suspect violations we may, without notice where warranted: rate-limit or refuse requests, restrict or suspend interface and API access, withhold claim signatures where legally required, disable extension or bot features, and report to platforms or authorities.",
        "Enforcement acts on the interface and our servers: it can suspend or end your access to the Service, through which all wallet actions are coordinated. It does not alter on-chain contracts or assets already settled under their rules, and recovering assets outside the interface is your responsibility.",
        "We cooperate with valid legal process, sanctions obligations and platform abuse reports as the law requires.",
      ],
    },
    {
      id: "reporting",
      heading: "Reporting abuse and appeals",
      paragraphs: [
        "Report abuse, scams, impersonation or suspicious payment links to " + P.contactEmail + " with the relevant handle, transaction hash or URL. To appeal an enforcement action, email the same address from the affected account with your reasons; we review good-faith appeals but are not obligated to restore access.",
      ],
    },
  ],
};
