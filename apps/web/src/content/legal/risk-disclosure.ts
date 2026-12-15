import { type LegalDoc } from "./meta";

export const riskDisclosureDoc: LegalDoc = {
  slug: "risk-disclosure",
  title: "Risk Disclosure",
  description: "The material risks of using Fazer and the digital assets, protocols and networks it interfaces with.",
  summary: [
    "Digital assets and decentralized protocols carry real risk of partial or total loss. This document lists the material risks of the Service and the assets and protocols you can reach through it; it is part of the Terms of Service.",
    "Nothing here is advice, and this list is not exhaustive. By using the Service you confirm you understand and accept these risks and that Fazer is not liable for protocol, smart-contract or security losses as described in the Terms.",
  ],
  sections: [
    {
      id: "smart-contract",
      heading: "Smart-contract and protocol risk",
      paragraphs: [
        "The Service interacts with smart contracts - payment contracts, smart accounts, lending markets, swap routes and tokenized assets. Contracts can contain bugs, be exploited, hacked or drained, and upgrades or admin keys can behave unexpectedly. Exploits can cause partial or total, permanent and irreversible loss of deposited or committed assets. Audits, where they exist, reduce but do not remove this risk.",
      ],
    },
    {
      id: "credential-loss",
      heading: "Credential-loss and account-compromise risk",
      paragraphs: [
        "Your wallet keys are held inside infrastructure providers and every action is coordinated through the Service under your credentials. If you lose access to your sign-in identity, devices, passkeys and recovery methods, you may lose access to your assets and Fazer may be unable to restore it. Because transactions are authorized through your credentials, compromise of your device, Google or social account, PIN or passkey can let an attacker act as you. Fazer cannot reverse unauthorized transactions once broadcast.",
      ],
    },
    {
      id: "pending-payments",
      heading: "Payment and claim risk",
      paragraphs: [
        "Payments sent to a social handle are held on-chain until claimed. You can send to the wrong handle or an impersonated account; you alone are responsible for checking the resolved identity. An unclaimed payment returns only after the expiry window the sender chose - between 1 and 30 days - and claiming relies on the recipient proving ownership of the right platform account. A lost claim password can block a claim until expiry. If a platform account is hijacked, a thief may claim payments sent to it.",
      ],
    },
    {
      id: "lending",
      heading: "Lending, borrowing and liquidation risk",
      paragraphs: [
        "Morpho markets and similar protocols involve supplying collateral and borrowing against it. Collateral prices are volatile; if your position's collateral falls relative to your debt past the market's liquidation threshold (LLTV), liquidators can seize collateral, often with a penalty, and you can lose most or all of it. Interest accrues and changes over time. Markets can suffer bad debt, oracle errors, liquidity squeezes, or governance/curator failure. Monitor positions actively; Fazer does not manage them for you.",
      ],
    },
    {
      id: "swap",
      heading: "Swap and routing risk",
      paragraphs: [
        "Swaps route through third-party aggregators and liquidity sources. Quotes are estimates: execution can differ through slippage, MEV extraction, price movement between quote and transaction, partial fills, failed routes, or aggregator/liquidity failures. Cross-chain routes add bridge risk: bridges can be exploited, delayed or fail mid-transfer, sometimes leaving funds in an intermediate state.",
      ],
    },
    {
      id: "tokenized-assets",
      heading: "Tokenized-asset and oracle risk",
      paragraphs: [
        "Tokenized assets such as the B20 tokens are blockchain tokens issued by third parties - they are not the underlying shares. They may track the reference asset poorly or inconsistently, carry issuer, transfer and trading restrictions, offer no shareholder rights (no voting, dividends or claims on the underlying issuer), and depend on oracles and market hours that can diverge from the reference market. Their issuers' solvency, compliance and continued operation are outside Fazer's control.",
      ],
    },
    {
      id: "stablecoins",
      heading: "Stablecoin risk",
      paragraphs: [
        "USDC and other stablecoins can lose their peg, and their issuers can freeze, blacklist or seize tokens at contract level under their own terms and legal obligations. A freeze or depeg can reduce or destroy value in your wallets, pending payments, collateral and vault positions.",
      ],
    },
    {
      id: "network",
      heading: "Network, gas and infrastructure risk",
      paragraphs: [
        "Networks congest, fees spike, RPC providers fail, and transactions can stall, fail or execute late. Sponsored-gas conveniences can be withdrawn. Sponsors, sequencers, relayers and other infrastructure can censor, reorder or fail. Testnet assets (for example on Arc) have no monetary value and testnets can be reset at any time.",
      ],
    },
    {
      id: "regulatory",
      heading: "Regulatory and tax uncertainty",
      paragraphs: [
        "Digital-asset law is unsettled and changing. New rules can restrict or end features, assets or access in your jurisdiction with little notice, and can impose reporting, registration or blocking obligations. You are solely responsible for the taxes and legality of your activity.",
      ],
    },
    {
      id: "irreversibility",
      heading: "Irreversibility and outages",
      paragraphs: [
        "Confirmed blockchain transactions cannot be reversed or recovered by anyone, including Fazer. Third-party outages - identity providers, platforms, RPCs, aggregators, CDP, Circle - can block sign-in, quotes, broadcasts or claims temporarily or permanently. The interface may be unavailable at exactly the moment you want to act.",
      ],
    },
    {
      id: "assumption",
      heading: "Assumption of risk; no guarantees",
      paragraphs: [
        "By using the Service you expressly assume all of the above risks and any others inherent in digital assets and decentralized protocols. The Service is provided \"AS IS\" and \"AS AVAILABLE\"; to the maximum extent permitted by law Fazer is not liable for losses from protocol or smart-contract failures, exploits, hacks, oracle or bridge errors, liquidations, depegs, third-party outages or your own errors, as further set out in the Terms of Service.",
      ],
    },
  ],
};
