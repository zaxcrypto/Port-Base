import { LEGAL_PARTY, type LegalDoc } from "./meta";

const P = LEGAL_PARTY;

export const termsDoc: LegalDoc = {
  slug: "terms",
  title: "Terms of Service",
  description: "The Terms of Service for using Fazer: the fazer.pro web app, the Fazer Chrome extension, and Fazer's Telegram, Discord and X integrations.",
  summary: [
    "Fazer is software for payments and wallet services where keys are held by third-party wallet infrastructure and every sensitive action requires your verification. Fazer is not a bank, broker-dealer, investment adviser, exchange or money transmitter, and nothing on Fazer is financial, legal or tax advice.",
    "You never handle a seed phrase or raw private key: wallet keys are held inside infrastructure providers (Coinbase CDP on mainnet, Circle on testnet) that sign when Fazer's backend requests it after authenticating you. Transactions are irreversible once broadcast, and Fazer cannot reverse, recover or freeze them. Payments sent to social handles wait to be claimed by the verified account owner and return to the sender after the window the sender chose.",
    "Using Fazer means accepting real risks: smart-contract bugs, hacks, protocol failures, liquidations, depegs, oracle errors and user mistakes. The Risk Disclosure describes them; the Acceptable Use Policy describes what you may not do.",
  ],
  sections: [
    {
      id: "acceptance",
      heading: "Acceptance of these terms",
      paragraphs: [
        "These Terms of Service (the \"Terms\") govern your access to and use of Fazer: the website at " + P.site + ", the Fazer Chrome extension, the Fazer Telegram Mini App and bots, and Fazer's integrations on X, Discord and other platforms (together, the \"Service\"). The Service is provided by " + P.operator + " (\"Fazer\", \"we\", \"us\").",
        "Fazer is an early-stage independent project: no incorporated entity is yet represented under these Terms, and the person or persons operating the Service are bound to you by them. The operator may assign these Terms to a successor entity or company that takes over the Service, on notice to you, and the successor will be bound to the same terms.",
        "By creating an account, signing in, installing the extension, connecting a wallet or otherwise using the Service, you agree to these Terms, the Acceptable Use Policy, the Risk Disclosure and the Privacy Policy, each of which is part of this agreement. If you do not agree, do not use the Service.",
        "If you use the Service on behalf of an organization, you represent that you have authority to bind that organization, and \"you\" includes it.",
      ],
    },
    {
      id: "the-service",
      heading: "The Service",
      paragraphs: [
        "Fazer provides a software interface to blockchain networks and third-party protocols. Through the Service you can manage wallets provisioned for you with third-party key-management infrastructure, send payments to people by their social handles or addresses, claim payments sent to your handles, swap tokens through third-party aggregators, interact with third-party protocols such as Morpho lending markets, and view tokenized assets issued by third parties.",
        "Fazer provides software only. Fazer is not a bank, credit union, broker-dealer, investment adviser, fiduciary, exchange or money transmitter. Transactions are signed and broadcast by third-party wallet-infrastructure providers at the coordination of Fazer's backend after authenticating you and enforcing the verification the Service requires. Fazer does not provide financial, investment, legal, accounting or tax advice, and nothing in the Service is a recommendation, offer or solicitation to buy, sell or hold any asset.",
        "Fazer does not issue digital assets. USDC is issued by Circle, tokenized stocks such as the B20 assets are issued by their own issuers, and lending markets are operated by Morpho and the third parties that create them. Those assets and protocols are governed by their own terms, which are separate from these Terms.",
      ],
    },
    {
      id: "eligibility",
      heading: "Eligibility",
      paragraphs: [
        "You may use the Service only if all of the following are true, and by using the Service you represent and warrant that they are:",
      ],
      list: [
        "You are at least 18 years old and have the legal capacity to enter a binding agreement.",
        "You are not located in, a resident of, or organized under the laws of any jurisdiction where using the Service is illegal, including jurisdictions comprehensively sanctioned by the United States, the European Union or the United Nations.",
        "You are not on, and are not owned or controlled by or acting on behalf of any person on, any sanctions list, including the U.S. OFAC Specially Designated Nationals list, or any similar restricted-party list.",
        "Your use of the Service complies with all laws that apply to you, including tax, securities, commodities, money-transmission and anti-money-laundering laws.",
      ],
    },
    {
      id: "accounts",
      heading: "Your account and credentials",
      paragraphs: [
        "You sign in with a supported identity provider, such as Google, Telegram or a linked social account. Fazer then provisions and opens wallets associated with your identity, whose keys are held by the wallet-infrastructure providers described in these Terms.",
        "You are solely responsible for your devices, your identity-provider accounts, your passkeys, your 6-digit Payment PIN, any account password you set, your App Lock settings, your email account, your Telegram account and every social account you use with the Service. Keep them secure, keep your devices free of malware, and keep recovery methods current.",
        "Anyone who gains access to your signed-in session, your unlocked device, your identity-provider account or your verification credentials may be able to act through the Service as you. Fazer cannot distinguish them from you. Actions confirmed with a valid passkey or PIN are treated as authorized by you. Notify us promptly at " + P.contactEmail + " if you suspect unauthorized access.",
        "Fazer's verification flows - passkey assertions and the Payment PIN bound to the exact action - reduce the risk of unauthorized transactions, but no security measure removes all risk. You bear the consequences of credentials you lose, share or fail to protect, to the fullest extent the law allows.",
      ],
    },
    {
      id: "key-management",
      heading: "Wallet keys and smart contracts",
      paragraphs: [
        "You never manage a seed phrase or raw private key with the Service. Your wallet keys are generated, held and used to sign inside third-party wallet-infrastructure providers - Coinbase CDP Smart Accounts on Base mainnet, Circle developer-controlled wallets on Arc testnet - at the coordination of Fazer's backend. Fazer itself does not hold exportable private keys. Access to your wallet and every sensitive action is gated by your sign-in and by server-enforced step-up verification (a passkey, your 6-digit Payment PIN or your account password).",
        "Because keys are held this way, transacting depends on the Service and those providers: you cannot sign outside them, and their failure, suspension or compromise can affect your assets. Blockchain transactions are irreversible once broadcast. Fazer cannot reverse, cancel, recover, freeze or refund a confirmed transaction, and cannot retrieve assets sent to a wrong address, to a compromised account, or lost through a protocol failure. Testnet assets have no monetary value and cannot be recovered as value.",
        "The wallet infrastructure is operated by third parties under their own terms - for example Coinbase CDP Smart Accounts and their signing and paymaster services, or Circle wallets on testnet. Those providers' keys, systems and policies are outside Fazer's control. Custody of wallet key material sits with those providers: Fazer itself never holds or takes possession of your keys, and its role is limited to coordinating signing after authenticating you.",
      ],
    },
    {
      id: "pending-payments",
      heading: "Payments to social handles",
      paragraphs: [
        "Fazer lets you send a payment to a person identified by a handle on a platform such as X, Discord, Telegram, GitHub or Farcaster. The payment is held on-chain until the verified owner of that account claims it, and is identifiable to that account's numeric platform ID, not merely its display name, wherever the platform exposes one.",
        "If the recipient does not claim within the window you select when sending - between 1 and 30 days - the payment becomes refundable to you. Expired and refundable payments remain recoverable on-chain under the contract's rules; the interface helps you collect them but cannot guarantee any protocol remains available forever.",
        "You are responsible for sending to the right handle and the right person. Check the resolved account details the interface shows before confirming. Handles can change, accounts can be sold or hijacked, and names can be imitated. Fazer is not responsible for a payment sent to a handle you mistyped or to an account controlled by an impersonator.",
        "Where a sender or recipient chooses an additional claim password, it is your shared responsibility to convey and protect it. A lost claim password may make a payment unclaimable until it expires.",
      ],
    },
    {
      id: "third-party",
      heading: "Third-party protocols, services and integrations",
      paragraphs: [
        "The Service surfaces third-party protocols and services, including token-swap aggregators and liquidity routes (for example LI.FI/Jumper, 0x and Odos), the Morpho lending protocol and its markets, tokenized asset issuers (for example the Coinbase B20 tokens), stablecoin issuers, RPC and infrastructure providers, Coinbase CDP, Circle, and social platforms such as X, Discord, Telegram, GitHub, Google and Farcaster.",
        "Fazer does not control, operate, audit, endorse or guarantee any third party, protocol, market, asset or integration. Their availability, security, pricing, terms and legality are their own. Quotes shown by the Service come from third parties and may be inaccurate, stale or fail at execution. A listing in the interface is not a recommendation.",
        "If a third party suspends your access, fails, is exploited, or changes its terms, Fazer is not responsible. Your dealings with them are between you and them.",
      ],
    },
    {
      id: "fees",
      heading: "Fees and network costs",
      paragraphs: [
        "The Service may charge fees shown to you before you confirm a transaction - for example a percentage on social payments or swap-related spreads - and third parties and networks charge their own costs, such as gas, paymaster charges, aggregator fees, bridge fees, protocol interest or liquidation penalties.",
        "You authorize the fees disclosed at confirmation. Except where a payment expires unclaimed and its rules return the fee, fees are non-refundable once a transaction is broadcast. Network conditions and third-party pricing can change between a quote and execution; the executed result governs.",
        "Fazer pays some network costs on supported flows as a convenience (for example sponsored gas on certain calls) and may stop or limit that subsidy at any time.",
      ],
    },
    {
      id: "taxes",
      heading: "Taxes",
      paragraphs: [
        "You are solely responsible for determining which taxes apply to your use of the Service and for reporting and paying them. Fazer does not provide tax advice, does not report your transactions to tax authorities except where legally required, and does not withhold taxes. Digital-asset transactions - including sending, swapping, earning yield, borrowing and claiming - can create taxable events in many jurisdictions.",
      ],
    },
    {
      id: "acceptable-use",
      heading: "Acceptable use",
      paragraphs: [
        "You may not use the Service for any unlawful, fraudulent, abusive or harmful purpose, including the conduct described in the Acceptable Use Policy, which is incorporated into these Terms. Violating it may lead to suspension or termination of interface access and, where legally required, reports to authorities.",
      ],
    },
    {
      id: "intellectual-property",
      heading: "Intellectual property",
      paragraphs: [
        "The Service, its interface, branding, design and documentation are owned by Fazer and its contributors and protected by intellectual-property laws. These Terms grant you a limited, non-exclusive, non-transferable, revocable license to use the Service for its intended purpose.",
        "Some components of the Service are released under open-source licenses; where they are, their license terms apply to those components. You may not copy, modify, distribute, sell or lease any part of the proprietary Service, scrape it at scale, or use Fazer's marks without permission.",
        "If you give Fazer feedback or suggestions, you grant Fazer a perpetual, irrevocable, royalty-free right to use them without obligation to you.",
      ],
    },
    {
      id: "termination",
      heading: "Suspension and termination",
      paragraphs: [
        "You may stop using the Service at any time. Fazer may suspend or terminate your access to the interface and APIs, in whole or in part, at any time, for conduct that violates these Terms or the Acceptable Use Policy, for legal or security reasons, or to protect the Service or others.",
        "Suspension and termination affect your access to the Service, through which all wallet actions are coordinated. Assets already settled on-chain remain governed by the relevant contracts' rules, and unclaimed held payments remain refundable or claimable under the payment contract's rules independent of the interface. Recovering assets outside the interface is your responsibility.",
        "Provisions that by their nature survive - including the key-management and wallet disclosures, warranty disclaimers, liability limits, indemnification, governing law and dispute resolution - survive termination.",
      ],
    },
    {
      id: "disclaimers",
      heading: "Disclaimer of warranties",
      paragraphs: [
        "TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, THE SERVICE IS PROVIDED \"AS IS\" AND \"AS AVAILABLE\", WITH ALL FAULTS AND WITHOUT WARRANTY OF ANY KIND. FAZER, ITS CONTRIBUTORS, AFFILIATES, OFFICERS AND SERVICE PROVIDERS EXPRESSLY DISCLAIM ALL WARRANTIES, WHETHER EXPRESS, IMPLIED, STATUTORY OR OTHERWISE, INCLUDING WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, NON-INFRINGEMENT, ACCURACY, AVAILABILITY AND QUIET ENJOYMENT, AND ANY WARRANTIES ARISING FROM COURSE OF DEALING OR USAGE OF TRADE.",
        "FAZER DOES NOT WARRANT THAT THE SERVICE, ANY INTEGRATION, PROTOCOL, MARKET, PRICE, QUOTE OR ASSET WILL BE AVAILABLE, SECURE, ACCURATE, UNINTERRUPTED, TIMELY OR ERROR-FREE, THAT DEFECTS WILL BE CORRECTED, OR THAT THE SERVICE IS FREE OF VULNERABILITIES, VIRUSES OR OTHER HARMFUL COMPONENTS. YOUR USE OF THE SERVICE AND OF ANY DIGITAL ASSET OR PROTOCOL REACHED THROUGH IT IS ENTIRELY AT YOUR OWN RISK, AS DESCRIBED IN THE RISK DISCLOSURE.",
      ],
    },
    {
      id: "liability",
      heading: "Limitation of liability",
      paragraphs: [
        "TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, FAZER, ITS CONTRIBUTORS, AFFILIATES, OFFICERS, EMPLOYEES, AGENTS AND SERVICE PROVIDERS WILL NOT BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY OR PUNITIVE DAMAGES, OR FOR ANY LOSS OF FUNDS, TOKENS, DIGITAL ASSETS, PROFITS, REVENUE, DATA, GOODWILL OR OTHER INTANGIBLE LOSSES, ARISING FROM OR RELATED TO: (A) YOUR USE OF OR INABILITY TO USE THE SERVICE; (B) SMART-CONTRACT VULNERABILITIES, EXPLOITS, HACKS OR PROTOCOL FAILURES; (C) ORACLE, PRICING OR BRIDGE ERRORS OR FAILURES; (D) LIQUIDATIONS, DEPEGGING EVENTS OR MARKET LOSSES; (E) UNAUTHORIZED ACCESS TO YOUR DEVICE, SESSION, PASSKEY, PIN, PASSWORD OR ACCOUNTS; (F) NETWORK CONGESTION, RPC FAILURES OR THIRD-PARTY OUTAGES OR ACTIONS; (G) PAYMENTS SENT TO WRONG OR IMPERSONATED ACCOUNTS; OR (H) YOUR OWN ERRORS, INCLUDING LOST CREDENTIALS OR MISTYPED ADDRESSES.",
        "TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, THE AGGREGATE LIABILITY OF FAZER AND ITS CONTRIBUTORS, AFFILIATES, OFFICERS AND SERVICE PROVIDERS FOR ALL CLAIMS ARISING FROM OR RELATED TO THE SERVICE IS LIMITED TO THE GREATER OF (A) THE FEES YOU PAID TO FAZER FOR THE SERVICE IN THE TWELVE MONTHS BEFORE THE EVENT GIVING RISE TO THE CLAIM, OR (B) ONE HUNDRED U.S. DOLLARS (US$100).",
        "SOME JURISDICTIONS DO NOT ALLOW THE EXCLUSION OF CERTAIN WARRANTIES OR THE LIMITATION OF LIABILITY FOR CERTAIN DAMAGES, SO SOME OF THE ABOVE MAY NOT APPLY TO YOU. IN THOSE JURISDICTIONS, FAZER'S LIABILITY IS LIMITED TO THE MINIMUM EXTENT PERMITTED BY LAW.",
      ],
    },
    {
      id: "indemnification",
      heading: "Indemnification",
      paragraphs: [
        "To the maximum extent permitted by applicable law, you agree to indemnify, defend and hold harmless Fazer, its contributors, affiliates, officers, employees, agents and service providers from and against any claims, liabilities, damages, losses and expenses (including reasonable legal fees) arising from or related to your use of the Service, your violation of these Terms or of any law or third-party right, your interaction with third-party protocols or assets, or any transaction you send, sign, claim or authorize.",
      ],
    },
    {
      id: "governing-law",
      heading: "Governing law",
      paragraphs: [
        "These Terms and any dispute arising from or related to them or the Service are governed by " + P.governingLaw + ". Subject to the arbitration clause below, " + P.courts + " have jurisdiction over disputes that may be brought in court (for example the small-claims and injunctive-relief exceptions below). Nothing in these Terms limits rights you cannot waive under applicable law, including applicable consumer-protection rights.",
      ],
    },
    {
      id: "disputes",
      heading: "Dispute resolution; arbitration; class-action waiver",
      paragraphs: [
        "You and Fazer agree to resolve disputes informally first: contact " + P.contactEmail + " with a description of the dispute and the outcome you want, and allow at least 60 days for resolution.",
        "If the dispute is not resolved informally, you and Fazer agree that any claim arising from or related to these Terms or the Service will be resolved by final and binding individual arbitration, seated in " + P.arbitrationSeat + " and conducted under " + P.arbitrationRules + ", before a single arbitrator, in English. The arbitrator may award the same individualized relief a court could. Judgment on the award may be entered in any court with jurisdiction.",
        "YOU AND FAZER EACH WAIVE THE RIGHT TO A JURY TRIAL AND THE RIGHT TO PARTICIPATE IN A CLASS ACTION, CLASS ARBITRATION OR OTHER REPRESENTATIVE PROCEEDING. Claims may be brought only in your or Fazer's individual capacity. Either party may instead bring an individual claim in a small-claims court of competent jurisdiction, and either party may seek urgent injunctive relief in court for misuse of intellectual property or security of the Service.",
        "You may opt out of this arbitration agreement by emailing " + P.contactEmail + " within 30 days of first accepting these Terms, stating that you opt out of arbitration and identifying your account. Opting out does not affect the rest of these Terms, and prior versions' dispute terms still govern disputes arising before you opted out.",
      ],
    },
    {
      id: "changes",
      heading: "Changes to these Terms",
      paragraphs: [
        "Fazer may update these Terms from time to time. The \"Last updated\" date shows the current version; material changes will be posted through the Service or by other reasonable notice. By continuing to use the Service after a change takes effect you accept the updated Terms. If you do not agree, stop using the Service.",
      ],
    },
    {
      id: "general",
      heading: "General",
      paragraphs: [
        "These Terms, together with the Acceptable Use Policy, Risk Disclosure and Privacy Policy, are the entire agreement between you and Fazer about the Service. If any provision is held unenforceable, it is modified to the minimum extent necessary or severed, and the rest remain in effect. Fazer's failure to enforce a provision is not a waiver. You may not assign these Terms without Fazer's consent; the operator may assign them to a successor entity or company that takes over the Service, on notice to you, or in connection with a merger, acquisition or sale of assets. Headings are for convenience only. Nothing in these Terms creates a partnership, agency, joint venture or fiduciary relationship.",
      ],
    },
    {
      id: "contact",
      heading: "Contact",
      paragraphs: [
        "Questions about these Terms or the Service: " + P.contactEmail + ".",
      ],
    },
  ],
};
