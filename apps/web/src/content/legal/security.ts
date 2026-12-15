import { LEGAL_PARTY, type LegalDoc } from "./meta";

const P = LEGAL_PARTY;

export const securityDoc: LegalDoc = {
  slug: "security",
  title: "Security & Key Management",
  description: "How Fazer's security model works: who holds wallet keys, how actions are verified, how held payments are protected, and how to report vulnerabilities.",
  summary: [
    "You never handle a seed phrase or raw private key on Fazer: wallet keys live inside third-party wallet-infrastructure providers and signing happens there, coordinated by Fazer's backend. Sensitive actions require fresh authorization - a passkey assertion or a 6-digit Payment PIN bound to the exact action - not just a session cookie.",
    "This document describes the model in plain language, the boundaries of what it does and does not guarantee, how we protect data, and how to report vulnerabilities.",
  ],
  sections: [
    {
      id: "key-management",
      heading: "Who holds the keys",
      paragraphs: [
        "You never manage a seed phrase or raw private key with Fazer, and there is no seed-phrase or private-key export feature anywhere in the Service. On Base mainnet your wallet is a Coinbase CDP Smart Account: its keys are held inside Coinbase's infrastructure, which signs transactions when Fazer's backend requests it after authenticating you. On Arc testnet, wallets are Circle developer-controlled wallets on the same model; testnet assets have no monetary value. Fazer itself does not hold exportable private keys either - key material exists only inside the infrastructure providers.",
        "This means transacting always depends on Fazer's backend and the infrastructure providers being available and acting correctly: your control over the wallet runs through the Service's authentication and verification, not through keys only you possess. It also means Fazer generally cannot reverse, recover or freeze funds for you once a transaction is broadcast, including after a hack of your own credentials, a mistaken transaction, or a protocol failure. Recovery paths that exist (for example refunds of unclaimed payments) are contract features.",
        "Because signing depends on infrastructure providers (Coinbase CDP on mainnet, Circle on testnet), the availability and security of those providers affects your ability to transact, as described in the Risk Disclosure.",
      ],
    },
    {
      id: "verification",
      heading: "Action-bound verification",
      paragraphs: [
        "Sensitive actions - sending payments, changing security settings, executing extension flows - require step-up verification bound to the exact action: either a WebAuthn passkey assertion or a server-side verified 6-digit Payment PIN, each tied to the immutable details of the specific intent (recipient, amount, asset, chain and fee snapshot) rather than to your session generally.",
        "A session cookie alone does not authorize execution. The Payment PIN is stored only as a slow salted hash (scrypt); wrong guesses lock it progressively. App Lock adds a device-level gate (PIN or passkey) that re-engages on idle and blocks live balance reads until re-verified.",
        "Inside other sites - the pay overlay in the Chrome extension - verification happens in an isolated fazer.pro frame with clickjacking protection, so the host page cannot see or forge the confirmation.",
      ],
    },
    {
      id: "held-payments",
      heading: "Held payments mechanics",
      paragraphs: [
        "A payment to a social handle is deposited into an on-chain contract keyed to the recipient's numeric platform ID. It becomes claimable only after the claimant proves ownership of that account (platform OAuth or a prior verified account link) and the backend signs the claim; a signature releases funds only to the verified account owner or into the Fazer wallet of the user who linked that account.",
        "Optional claim passwords are stored only as scrypt hashes and add a second factor for claiming. If nobody claims within the window the sender chose (1 to 30 days), the payment becomes refundable to the sender - and refunds remain available even if the contract is paused.",
        "Cross-site request forgery is defended at the API layer: the session cookies are SameSite=None so they reach the extension's frames, and every API request started by another site is refused using Fetch Metadata. Mutations only exist behind /api.",
      ],
    },
    {
      id: "data",
      heading: "Data minimization",
      paragraphs: [
        "We store what the Service needs: your sign-in identity, public wallet addresses, settings, and payment and claim metadata. We never store private keys, seed phrases, biometric data or unencrypted passkey material. Verification secrets exist only as salted hashes. The Privacy Policy lists each category and its purpose.",
      ],
    },
    {
      id: "infrastructure",
      heading: "Infrastructure",
      paragraphs: [
        "The Service runs on Vercel with a Postgres database (Supabase) and communicates over TLS. Backend signing and wallet operations go through Coinbase CDP and Circle; emails through Resend. Access to production systems is restricted; secrets live in environment configuration and are never shipped to clients or the extension.",
      ],
    },
    {
      id: "monitoring",
      heading: "Monitoring and abuse prevention",
      paragraphs: [
        "The Service enforces per-route rate limits, claim limits (account-age rules and daily claim caps), payment limits with approval gates, and request-origin checks. Security-relevant events are logged for abuse investigation. These controls protect the interface and the backend through which every transaction is coordinated.",
      ],
    },
    {
      id: "best-practices",
      heading: "What you should do",
      paragraphs: [
        "Security is shared. We recommend: enable a passkey and keep a second factor where offered; turn on App Lock; use a strong unique password and 2FA on your Google, email and social accounts; keep devices updated and free of malware; always check the resolved recipient, amounts and chain shown at confirmation; treat every DM, link or \"support\" contact asking for your PIN, code or signature as hostile; and start with small amounts on new flows.",
      ],
    },
    {
      id: "limitations",
      heading: "Honest limits",
      paragraphs: [
        "No design removes all risk. The smart contracts, the CDP/Circle infrastructure, the identity providers, the extension supply chain and this codebase can all contain vulnerabilities. Verification flows stop many attack classes but not, for example, a fully compromised unlocked device. The Terms and Risk Disclosure govern the allocation of these risks.",
      ],
    },
    {
      id: "disclosure",
      heading: "Responsible vulnerability disclosure",
      paragraphs: [
        "If you find a security issue, report it to " + P.contactEmail + " with steps to reproduce, affected surfaces and severity; for urgent issues with no response within 7 days, write to " + P.fallbackEmail + ". In scope: the fazer.pro site and APIs, the Chrome extension, the payment and claim contracts' interface paths, and our bots. Out of scope: third-party platforms and protocols themselves (report those to their owners), social engineering of our staff or users, and issues requiring physical access.",
        "Act in good faith: do not access, modify or exfiltrate user data beyond the minimum needed to demonstrate the issue, do not disrupt the Service or other users, do not move funds that are not yours, and give us a reasonable time to fix before any public disclosure. For good-faith research reported this way, we will not pursue legal action or report you to authorities, and we will keep you informed of progress.",
      ],
    },
  ],
};
