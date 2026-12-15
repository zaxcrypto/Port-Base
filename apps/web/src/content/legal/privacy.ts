import { LEGAL_PARTY, type LegalDoc } from "./meta";

const P = LEGAL_PARTY;

export const privacyDoc: LegalDoc = {
  slug: "privacy",
  title: "Privacy Policy",
  description: "How Fazer - the fazer.pro web app and the Fazer Chrome extension - collects, uses, retains and protects your data.",
  summary: [
    "Fazer processes the minimum data needed to run its payments wallet service: your sign-in identity, your public wallet addresses, your settings, and the payment and claim metadata you create.",
    "The Fazer Chrome extension reads only what it needs to place a Pay button on supported social profiles and to open Fazer in a side panel. It never collects private keys, seed phrases, passkey credentials, browsing history or page content beyond the visible profile handle you choose to pay.",
    "Fazer does not sell your personal data and does not share it for advertising. Payments settle on public blockchains, where transaction data is public and permanent.",
  ],
  sections: [
    {
      id: "scope",
      heading: "Scope and roles",
      paragraphs: [
        "This policy covers the website at " + P.site + ", the Fazer Chrome extension, the Fazer Telegram Mini App and bots, and Fazer's integrations on X, Discord and other platforms (together, the \"Service\"). " + P.name + " is the controller of the personal data described here, reachable at " + P.contactEmail + ".",
        "Some processing is performed by infrastructure providers acting as processors or independent controllers under their own privacy policies - for example your sign-in provider, wallet-infrastructure providers and blockchain networks. Their policies apply to their processing.",
      ],
    },
    {
      id: "data-we-process",
      heading: "Data we process",
      paragraphs: [
        "Depending on how you use the Service, we process:",
      ],
      table: {
        head: ["Category", "Examples", "Purpose"],
        rows: [
          ["Account and identity", "Sign-in provider ID, email address, name, profile photo, linked social accounts (numeric platform IDs and handles)", "Create and secure your account, link your identities"],
          ["Wallet data", "Public wallet and smart-account addresses, balances read from public chains", "Operate your wallet, show balances"],
          ["Transaction metadata", "Payments you send or claim (amounts, handles, expiry windows), claim results, refund records", "Execute and track payments and refunds"],
          ["Verification state", "Whether a passkey or Payment PIN is enrolled, hashed PIN/password material, failed-attempt counters, step-up results", "Verify your authorization of sensitive actions"],
          ["Settings and preferences", "Limits, network mode (testnet or mainnet), App Lock settings, notification and privacy choices", "Apply your preferences"],
          ["Communications", "Support emails, notification and push-subscription endpoints", "Deliver notifications you enabled, answer support"],
          ["Security and abuse logs", "IP-derived and request metadata, rate-limit and abuse signals, error logs", "Protect the Service, enforce limits, investigate abuse"],
          ["Device and session data", "Session tokens, browser/device type needed to serve the interface", "Keep you signed in, serve the app"],
        ],
      },
    },
    {
      id: "extension",
      heading: "The Fazer Chrome extension",
      paragraphs: [
        "The extension places a Pay button or entry point on supported social-profile pages and opens Fazer pages in a side panel or popup. Its declared permissions and why each is needed:",
      ],
      table: {
        head: ["Permission", "Why the extension needs it"],
        rows: [
          ["Host access to fazer.pro and supported sites", "Frame Fazer pages in the side panel, detect supported profiles, relay sign-in and lock state between Fazer pages"],
          ["Content scripts on listed sites (X, Discord, GitHub, Farcaster, Gmail)", "Read the visible profile handle or recipient hint needed to prefill a payment and render the Pay entry point on that page"],
          ["storage", "Keep extension settings, cached session hints and App Lock state on your device"],
          ["idle", "Detect inactivity so App Lock can re-engage"],
          ["offscreen", "Keep secure flows (for example call or sync workers) alive where Chrome requires an offscreen document"],
          ["notifications", "Show notifications you enabled, such as payment or security alerts"],
        ],
      },
    },
    {
      id: "extension-not-collected",
      heading: "What the extension does not collect",
      paragraphs: [
        "The extension does not collect, transmit or persist, and the Service never receives:",
      ],
      list: [
        "Private keys or seed phrases. Keys for user wallets exist only inside the wallet-infrastructure providers (Coinbase CDP on mainnet, Circle on testnet); the Service has no private-key export and Fazer never sees raw key material.",
        "Unencrypted passkey or WebAuthn credentials, biometric data, or raw passwords - passkey public keys and salted password hashes only, where you enroll them.",
        "Your browsing history, or page content beyond the visible profile handle or recipient hint needed to prefill the payment you asked to make.",
        "Keystrokes or form contents on other sites (no keylogging).",
        "Precise location data.",
      ],
    },
    {
      id: "purposes",
      heading: "Purposes and legal bases",
      paragraphs: [
        "We use the data above only to provide and improve the Service: to create and secure accounts, verify authorizations, execute and record payments and claims, apply your settings, deliver notifications you enabled, prevent fraud and abuse, meet legal obligations, and communicate with you.",
        "Where a legal basis is required (for example under the GDPR), we rely on: performance of the contract (operating the Service for you), legitimate interests (security, anti-abuse, product improvement), compliance with legal obligations, and consent where a feature is opt-in (for example notifications).",
        "We do not sell personal data, do not share it for advertising, and do not use it for automated decisions with legal or similarly significant effect.",
      ],
    },
    {
      id: "sharing",
      heading: "Who receives the data",
      paragraphs: [
        "We share data only with processors needed to run the Service, each limited to its role and bound by its own terms:",
      ],
      table: {
        head: ["Provider", "Purpose", "Data involved"],
        rows: [
          ["Vercel", "Hosting, edge delivery, cron", "Requests to the site, logs"],
          ["Supabase Postgres", "Primary database", "Account, payment, claim and settings records"],
          ["Upstash QStash", "Scheduled jobs such as refund timers", "Payment/job payloads"],
          ["Base RPC providers", "Reading chain state and broadcasting transactions on Base, including public endpoints such as publicnode where configured", "Wallet addresses, transaction requests"],
          ["Coinbase Developer Platform (CDP)", "Mainnet smart accounts, sponsored signing, paymaster, webhooks", "Smart-account operations you authorize"],
          ["Circle", "Arc testnet wallet infrastructure", "Testnet wallet operations"],
          ["LI.FI/Jumper, 0x, Odos", "Swap quotes and routing on Base", "Swap parameters and wallet addresses"],
          ["Morpho", "On-chain lending/vault protocol you interact with directly", "On-chain positions (public chain data)"],
          ["Resend", "Transactional and sign-in email", "Email address, message content"],
          ["Telegram, Discord, X, Google, GitHub, Farcaster", "Sign-in and social-handle lookups when you initiate them", "Platform IDs, handles, OAuth profile basics"],
          ["Browser web-push services", "Delivering notifications you enabled", "Push subscription endpoints"],
        ],
      },
    },
    {
      id: "blockchain",
      heading: "Public blockchain data",
      paragraphs: [
        "Transactions you send, claim or sign settle on public blockchains. The sender, recipient addresses, amounts and contract calls recorded there are public, permanent and outside our control. We cannot delete or alter on-chain data; deleting your account does not and cannot remove it.",
      ],
    },
    {
      id: "retention",
      heading: "Retention",
      paragraphs: [
        "We keep account data for as long as your account exists, and for the period afterwards needed for legal, tax or dispute purposes. Operational and security logs - request logs, anti-abuse signals and App Lock events - are kept for up to 90 days. Push subscriptions are removed when you unsubscribe or sign out.",
        "Unencrypted passkey credentials are never collected or stored by Fazer - at no point does the Service have them to retain - and raw wallet key material never leaves the infrastructure providers, so Fazer has no keys to retain either. Public blockchain data cannot be deleted: deleting your account removes account data except records we must keep (for example for fraud prevention or legal compliance), but cannot remove on-chain records.",
      ],
    },
    {
      id: "security",
      heading: "Security",
      paragraphs: [
        "We apply industry-standard measures: TLS in transit, hashed storage of verification material (claim passwords and PINs are stored only as slow salted hashes), passkey-bound step-up authorization for sensitive actions, App Lock, scoped API access and abuse monitoring. Details are in the Security & Key Management document. No system is perfectly secure; keep your devices and accounts protected.",
      ],
    },
    {
      id: "transfers",
      heading: "International transfers",
      paragraphs: [
        "Our processors may operate in other countries, including the United States. Where required, we rely on the transfer mechanisms provided by those processors (for example standard contractual clauses) or on the public nature of blockchain data.",
      ],
    },
    {
      id: "your-rights",
      heading: "Your rights",
      paragraphs: [
        "Depending on your jurisdiction you may have rights to access, correct, delete, port or object to processing of your personal data, and to withdraw consent for optional features. Exercise them through the app's own controls (account, privacy and notification settings) or by emailing " + P.contactEmail + " - if you get no response within 7 days, write to " + P.fallbackEmail + ". We may need to verify your identity first. Some data cannot be changed or erased - for example public blockchain records and records kept for legal or security reasons.",
      ],
    },
    {
      id: "cookies",
      heading: "Cookies and local storage",
      paragraphs: [
        "The Service uses a session cookie (Better Auth) to keep you signed in, security cookies for App Lock and verification flows, and browser localStorage for per-user client caches (network mode, UI preferences, cached balances), each scoped to your account. The extension stores equivalent state in chrome.storage. We do not use advertising or cross-site tracking cookies.",
      ],
    },
    {
      id: "children",
      heading: "Children",
      paragraphs: [
        "The Service is not directed to children under 18 and we do not knowingly collect their data. If you believe a child has provided data, contact " + P.contactEmail + " and we will delete it.",
      ],
    },
    {
      id: "changes",
      heading: "Changes",
      paragraphs: [
        "We may update this policy; the \"Last updated\" date reflects the current version and material changes will be posted through the Service. Continued use after a change means you accept the updated policy.",
      ],
    },
    {
      id: "contact",
      heading: "Contact",
      paragraphs: [
        "Privacy questions and requests: " + P.contactEmail + ".",
      ],
    },
  ],
};
